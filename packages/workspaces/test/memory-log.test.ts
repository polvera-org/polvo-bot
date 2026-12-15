// readMemoryLog and memoryLogDate (#679): the last lines of an agent's daily memory log,
// `log/YYYY-MM-DD.md`, newest day filled from the days before, read as the run user. The run-user
// case uses a stand-in for setpriv that drops nothing and logs each call (as memory-index.test.ts).
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";

import {
  MEMORY_LOG_CUT_MARK,
  MEMORY_LOG_LINE_CHARS,
  MEMORY_LOG_MAX_FILES,
  MEMORY_LOG_TAIL_LINES,
  createWorkspaces,
  memoryLogDate,
} from "../src/index.js";
import { makeFixture, type Fixture } from "./helpers.js";

const lines = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `- 10:${String(i).padStart(2, "0")} ${tag} ${i}`);

describe("memoryLogDate", () => {
  test("a daily file's day; anything else null", () => {
    expect(memoryLogDate("log/2026-12-15.md")).toBe("2026-12-15");
    expect(memoryLogDate("log/2024-02-29.md")).toBe("2024-02-29");
    for (const p of [
      "log/2026-02-30.md",
      "log/2026-13-01.md",
      "log/2026-12-15.txt",
      "log/2026-12-15.md.bak",
      "log/26-12-15.md",
      "log/notes.md",
      "log/sub/2026-12-15.md",
      "2026-12-15.md",
      "x/log/2026-12-15.md",
    ])
      expect(memoryLogDate(p), p).toBeNull();
  });
});

describe("readMemoryLog", () => {
  let f: Fixture;
  let dir: string;
  beforeAll(async () => {
    f = makeFixture();
    ({ dir } = await f.ws.ensureMemory({ root: path.join(f.data, "memory", "space1"), agentSlug: "ada", gid: null }));
  });
  afterAll(() => f.cleanup());
  beforeEach(() => rmSync(path.join(dir, "log"), { recursive: true, force: true }));

  const day = (date: string, body: string | string[]) => {
    mkdirSync(path.join(dir, "log"), { recursive: true });
    writeFileSync(path.join(dir, "log", `${date}.md`), Array.isArray(body) ? `${body.join("\n")}\n` : body);
  };
  const read = (maxLines?: number) => f.ws.readMemoryLog({ dir, runAs: null, ...(maxLines ? { maxLines } : {}) });

  test("the caps", () => {
    expect(MEMORY_LOG_TAIL_LINES).toBe(15);
    expect(MEMORY_LOG_MAX_FILES).toBe(7);
    expect(MEMORY_LOG_LINE_CHARS).toBe(500);
  });

  test("no log/ folder, an empty one, or only blank files: nothing", async () => {
    expect(await read()).toEqual([]);
    mkdirSync(path.join(dir, "log"));
    expect(await read()).toEqual([]);
    day("2026-12-15", "\n  \n\n");
    expect(await read()).toEqual([]);
  });

  test("the last 15 non-blank lines of the newest day, oldest first, each with its day", async () => {
    day("2026-12-15", ["# 2026-12-15", "", ...lines("today", 20), "", ""]);
    day("2026-12-14", lines("yesterday", 5));
    const got = await read();
    expect(got).toHaveLength(15);
    expect(got.every((l) => l.date === "2026-12-15")).toBe(true);
    expect(got.map((l) => l.text)).toEqual(lines("today", 20).slice(5));
  });

  test("fills from the days before when the newest has fewer, oldest first, stopping at 15", async () => {
    day("2026-12-15", lines("today", 4));
    day("2026-12-12", lines("friday", 10));
    day("2026-12-10", lines("wednesday", 3));
    day("2026-12-01", lines("long ago", 3));
    const got = await read();
    expect(got.map((l) => `${l.date} | ${l.text}`)).toEqual([
      ...lines("wednesday", 3).slice(2).map((t) => `2026-12-10 | ${t}`),
      ...lines("friday", 10).map((t) => `2026-12-12 | ${t}`),
      ...lines("today", 4).map((t) => `2026-12-15 | ${t}`),
    ]);
    expect(got).toHaveLength(15);
    // Fewer lines than that in the whole log: all of them.
    expect((await read(100)).length).toBe(20);
  });

  test("ignores files that are not a real day's log", async () => {
    day("2026-12-10", ["- 09:00 real"]);
    mkdirSync(path.join(dir, "log", "2026-12-20.md"));
    writeFileSync(path.join(dir, "log", "2026-02-30.md"), "- invalid date\n");
    writeFileSync(path.join(dir, "log", "notes.md"), "- not a day\n");
    writeFileSync(path.join(dir, "log", "2026-12-21.txt"), "- wrong extension\n");
    writeFileSync(path.join(dir, "log", ".2026-12-22.md"), "- hidden\n");
    mkdirSync(path.join(dir, "log", "old"));
    writeFileSync(path.join(dir, "log", "old", "2026-12-23.md"), "- nested\n");
    writeFileSync(path.join(dir, "2026-12-24.md"), "- outside log/\n");
    try {
      expect(await read()).toEqual([{ date: "2026-12-10", text: "- 09:00 real" }]);
    } finally {
      rmSync(path.join(dir, "2026-12-24.md"));
    }
  });

  test("refuses links: a daily file that is one, and a log/ folder that is one", async () => {
    const host = path.join(f.tmp, "host-log");
    mkdirSync(host, { recursive: true });
    writeFileSync(path.join(host, "2026-12-15.md"), "- host secret\n");
    day("2026-12-10", ["- 09:00 mine"]);
    symlinkSync(path.join(host, "2026-12-15.md"), path.join(dir, "log", "2026-12-15.md"));
    expect(await read()).toEqual([{ date: "2026-12-10", text: "- 09:00 mine" }]);

    rmSync(path.join(dir, "log"), { recursive: true });
    symlinkSync(host, path.join(dir, "log"));
    expect(await read()).toEqual([]);
  });

  test("reads at most 7 files", async () => {
    for (let d = 1; d <= 9; d++) day(`2026-12-0${d}`, [`- 10:00 day ${d}`]);
    const got = await read();
    expect(got.map((l) => l.date)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
  });

  test("cuts a long line and marks it; drops the part line a read from the end begins in", async () => {
    const long = `- 10:00 ${"é".repeat(800)}`;
    day("2026-12-15", [long, "- 10:01 short"]);
    const got = await read();
    expect(got[0]!.text).toBe(`${long.slice(0, MEMORY_LOG_LINE_CHARS)}${MEMORY_LOG_CUT_MARK}`);
    expect(got[1]!.text).toBe("- 10:01 short");

    // A file bigger than one read: only whole lines from its end.
    const body = Array.from({ length: 2000 }, (_, i) => `- 10:00 entry ${String(i).padStart(4, "0")} ${"x".repeat(40)}`);
    day("2026-12-16", body);
    const big = await read();
    expect(big.map((l) => l.text)).toEqual(body.slice(-15));
  });

  test("skips a binary file and keeps carriage returns out", async () => {
    day("2026-12-14", "- 09:00 crlf\r\n- 09:01 two\r\n");
    day("2026-12-15", Buffer.from([0x2d, 0x20, 0x00, 0x0a]).toString("latin1"));
    expect((await read()).map((l) => l.text)).toEqual(["- 09:00 crlf", "- 09:01 two"]);
  });

  test("the folder is confined to the data directory", async () => {
    await expect(f.ws.readMemoryLog({ dir: f.tmp, runAs: null })).rejects.toMatchObject({ code: "confinement" });
  });
});

describe("readMemoryLog as the run user", () => {
  let f: Fixture;
  let dir: string;
  let log: string;
  beforeAll(async () => {
    const pre = makeFixture();
    const fake = path.join(pre.tmp, "setpriv");
    log = path.join(pre.tmp, "setpriv.log");
    writeFileSync(fake, `#!/bin/sh\necho "$*" >> '${log}'\nwhile [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`);
    chmodSync(fake, 0o755);
    const python = path.join(pre.tmp, "python3");
    writeFileSync(python, '#!/bin/sh\nshift 4\nexec "$@"\n');
    chmodSync(python, 0o755);
    writeFileSync(log, "");
    const launcher = createLocalLauncher({ bins: { setpriv: fake, python } });
    f = { ...pre, ws: createWorkspaces({ dataDir: pre.data, launcher }) };
    ({ dir } = await f.ws.ensureMemory({ root: path.join(f.data, "memory", "space1"), agentSlug: "ada", gid: null }));
  });
  afterAll(() => f.cleanup());
  const runAs = { uid: 61001, gid: 61001 };

  // The walk as the run user is GNU find's (-printf): Linux only.
  test.skipIf(process.platform !== "linux")("walks and reads through the launcher as that user", async () => {
    mkdirSync(path.join(dir, "log"));
    writeFileSync(path.join(dir, "log", "2026-12-15.md"), "- 14:32 opened a pull request\n");
    const got = await f.ws.readMemoryLog({ dir, runAs });
    expect(got).toEqual([{ date: "2026-12-15", text: "- 14:32 opened a pull request" }]);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("61001");
    expect(calls).toContain(`/usr/bin/tail -c ${32 * 1024 + 1} -- ${path.join(dir, "log", "2026-12-15.md")}`);
  });
});
