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
  // A fixed clock: the days these tests write are never in the future.
  const NOW = new Date("2026-12-31T12:00:00Z");
  const read = (maxLines?: number) => f.ws.readMemoryLog({ dir, runAs: null, now: NOW, ...(maxLines ? { maxLines } : {}) });

  test("the caps", () => {
    expect(MEMORY_LOG_TAIL_LINES).toBe(15);
    // At least one file per line: 15 one-line days fill the tail.
    expect(MEMORY_LOG_MAX_FILES).toBe(15);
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

  test("reads at most 15 files, so 15 one-line days fill the tail", async () => {
    const date = (d: number) => `2026-12-${String(d).padStart(2, "0")}`;
    for (let d = 1; d <= 20; d++) day(date(d), [`- 10:00 day ${d}`]);
    const got = await read(100);
    expect(got.map((l) => l.date)).toEqual(Array.from({ length: 15 }, (_, i) => date(i + 6)));
    expect(await read()).toHaveLength(15);
  });

  test("skips a day later than tomorrow: a typo would stay the newest forever", async () => {
    day("2026-12-30", ["- 09:00 yesterday"]);
    day("2027-01-01", ["- 09:00 tomorrow, by another clock"]);
    day("2062-12-31", ["- 09:00 typo"]);
    day("2027-01-02", ["- 09:00 the day after tomorrow"]);
    expect((await read()).map((l) => l.text)).toEqual(["- 09:00 yesterday", "- 09:00 tomorrow, by another clock"]);
  });

  test("with a mask, masks each file's text whole before it is split and cut", async () => {
    const pem = ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "BKcwggSjAgEAAoIBAQC7", "-----END PRIVATE KEY-----"];
    day("2026-12-15", ["- 09:00 before", ...pem, "- 09:05 after"]);
    const seen: string[] = [];
    // Stands in for the engine's redactor: a key is matched only with its BEGIN and END lines.
    const mask = (text: string) => {
      seen.push(text);
      return text.replace(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/g, "[redacted]");
    };
    const got = await f.ws.readMemoryLog({ dir, runAs: null, now: NOW, mask });
    expect(got.map((l) => l.text)).toEqual(["- 09:00 before", "[redacted]", "- 09:05 after"]);
    expect(seen).toHaveLength(1);
  });

  test("with a mask, a secret across the line cut is masked before the cut", async () => {
    const token = `sk-${"a1".repeat(100)}`;
    day("2026-12-15", [`- 09:00 ${"x".repeat(MEMORY_LOG_LINE_CHARS - 20)} ${token}`]);
    const mask = (text: string) => text.replace(/sk-[A-Za-z0-9]{20,}/g, "[redacted]");
    const [line] = await f.ws.readMemoryLog({ dir, runAs: null, now: NOW, mask });
    expect(line!.text).toBe(`- 09:00 ${"x".repeat(MEMORY_LOG_LINE_CHARS - 20)} [redacted]`);
    expect(line!.text).not.toContain("a1a1");
  });

  test("a mask sees only whole lines: the part line a read from the end begins in is dropped first", async () => {
    const body = Array.from({ length: 2000 }, (_, i) => `- 10:00 entry ${String(i).padStart(4, "0")} ${"x".repeat(40)}`);
    day("2026-12-15", body);
    const seen: string[] = [];
    await f.ws.readMemoryLog({ dir, runAs: null, now: NOW, mask: (t) => (seen.push(t), t) });
    expect(seen).toHaveLength(1);
    expect(body).toContain(seen[0]!.split("\n")[0]);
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
    // A NUL past the first 8 KB, at the file's end: still binary.
    day("2026-12-15", `${lines("text", 1000).join("\n")}\n\0`);
    expect((await read()).map((l) => l.text)).toEqual(["- 09:00 crlf", "- 09:01 two"]);
  });

  test("says when the walk of log/ stopped early, and reads what it found", async () => {
    const calls: unknown[] = [];
    const quiet = () => undefined;
    const logger = { debug: quiet, info: quiet, error: quiet, warn: (o: unknown) => void calls.push(o), child: () => logger };
    const warns = makeFixture({ ws: { log: logger } });
    try {
      const { dir: d } = await warns.ws.ensureMemory({ root: path.join(warns.data, "memory", "space1"), agentSlug: "ada", gid: null });
      mkdirSync(path.join(d, "log"));
      writeFileSync(path.join(d, "log", "2026-12-15.md"), "- 09:00 fine\n");
      mkdirSync(path.join(d, "log", "locked"));
      chmodSync(path.join(d, "log", "locked"), 0o000);
      try {
        expect(await warns.ws.readMemoryLog({ dir: d, runAs: null, now: NOW })).toEqual([{ date: "2026-12-15", text: "- 09:00 fine" }]);
      } finally {
        chmodSync(path.join(d, "log", "locked"), 0o755);
      }
      // As root every folder is readable: nothing stopped the walk.
      if (process.getuid?.() !== 0) expect(calls).toEqual([expect.objectContaining({ unreadable: true, capped: false })]);
    } finally {
      warns.cleanup();
    }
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
    // Only log/ is walked, not the whole memory folder.
    expect(calls).toContain(`/usr/bin/find -P ${path.join(dir, "log")} -xdev`);
    expect(calls).toContain(`/usr/bin/tail -c ${32 * 1024 + 1} -- ${path.join(dir, "log", "2026-12-15.md")}`);
  });
});
