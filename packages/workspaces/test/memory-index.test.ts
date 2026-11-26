// readMemoryIndex (agent memory design 2.5, 2.7): the head of an agent's MEMORY.md, capped by lines
// and bytes, cut on a line, read as the run user. The run-user cases use a stand-in for setpriv
// that drops nothing and logs each call: it runs what follows `--` as the test's own user (and a
// stand-in for the python that refuses user namespaces, which only runs on Linux).
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { MEMORY_INDEX_MAX_BYTES, MEMORY_INDEX_MAX_LINES, createWorkspaces } from "../src/index.js";
import { makeFixture, type Fixture } from "./helpers.js";

const KB = 1024;
const line = (i: number) => `- note ${String(i).padStart(4, "0")}\n`;
const lines = (n: number) => Array.from({ length: n }, (_, i) => line(i)).join("");

describe("readMemoryIndex", () => {
  let f: Fixture;
  let dir: string;
  let n = 0;
  beforeAll(async () => {
    f = makeFixture();
    ({ dir } = await f.ws.ensureMemory({
      root: path.join(f.data, "memory", "space1"),
      agentSlug: "ada",
      gid: null,
    }));
  });
  afterAll(() => f.cleanup());

  /** A fresh file name per test, so the cases never see each other's file. */
  function put(body: string | Buffer): string {
    const file = `INDEX-${++n}.md`;
    writeFileSync(path.join(dir, file), body);
    return file;
  }
  const read = (file: string, caps: { maxLines?: number; maxBytes?: number } = {}) =>
    f.ws.readMemoryIndex({ dir, runAs: null, file, ...caps });

  test("the MEMORY.md caps are 500 lines and 70 KB", () => {
    expect(MEMORY_INDEX_MAX_LINES).toBe(500);
    expect(MEMORY_INDEX_MAX_BYTES).toBe(70 * KB);
  });

  test("reads MEMORY.md by default; a small file whole", async () => {
    writeFileSync(path.join(dir, "MEMORY.md"), "# Memory\n- the owner prefers tabs\n");
    expect(await f.ws.readMemoryIndex({ dir, runAs: null })).toEqual({
      text: "# Memory\n- the owner prefers tabs\n",
      truncated: false,
      totalLines: 2,
      totalBytes: 34,
    });
  });

  test("cap by lines: the first 500, and the file's line count", async () => {
    const body = lines(600);
    const r = await read(put(body));
    expect(r).toMatchObject({ truncated: true, totalLines: 600, totalBytes: body.length });
    expect(r?.text).toBe(lines(500));
  });

  test("cap by bytes: whole lines within 70 KB", async () => {
    const long = `${"x".repeat(999)}\n`; // 1000 bytes a line, 100 lines
    const body = long.repeat(100);
    const r = await read(put(body));
    expect(r?.truncated).toBe(true);
    expect(r?.text).toBe(long.repeat(71)); // 71,000 bytes <= 71,680
    expect(r?.totalLines).toBe(100);
    expect(r?.totalBytes).toBe(100_000);
  });

  test("exactly at a cap is not truncated", async () => {
    const atLines = await read(put(lines(500)));
    expect(atLines).toMatchObject({ truncated: false, totalLines: 500 });
    // Same without the last newline.
    const noNl = lines(500).slice(0, -1);
    expect(await read(put(noNl))).toMatchObject({ text: noNl, truncated: false, totalLines: 500 });

    const atBytes = `${"y".repeat(70 * KB - 1)}\n`;
    const r = await read(put(atBytes));
    expect(r).toMatchObject({ truncated: false, totalLines: 1, totalBytes: 70 * KB });
    expect(r?.text.length).toBe(70 * KB);
    // One byte over: the only line does not fit, so it is cut at the cap.
    const over = await read(put(`${"y".repeat(70 * KB)}\n`));
    expect(over).toMatchObject({ truncated: true, totalBytes: 70 * KB + 1 });
    expect(over?.text.length).toBe(70 * KB);
  });

  test("a line longer than the cap is cut without splitting a UTF-8 character", async () => {
    // "é" is two bytes: a cap of 7 falls inside the fourth one.
    const r = await read(put("éééééé\n"), { maxBytes: 7 });
    expect(r).toMatchObject({ text: "ééé", truncated: true, totalLines: 1, totalBytes: 13 });
    // A three-byte character, cap after its first byte.
    const euro = await read(put("a€€\n"), { maxBytes: 2 });
    expect(euro?.text).toBe("a");
    // Lines with multibyte text are cut at the newline, so the text stays valid.
    const multi = await read(put("ação\nção\nlá\n"), { maxBytes: 14 }); // 7 + 6 bytes fit, not 4 more
    expect(multi?.text).toBe("ação\nção\n");
    expect(multi?.text).not.toContain("�");
  });

  test("other caps for another index (200 lines or 20 KB)", async () => {
    const r = await read(put(lines(300)), { maxLines: 200, maxBytes: 20 * KB });
    expect(r).toMatchObject({ text: lines(200), truncated: true, totalLines: 300 });
  });

  test("a file too big to count reports its size, and is read only in part", async () => {
    const big = `${"z".repeat(99)}\n`.repeat(10_000); // 1,000,000 bytes
    const r = await read(put(big));
    expect(r).toMatchObject({ truncated: true, totalLines: null, totalBytes: 1_000_000 });
    expect(Buffer.byteLength(r?.text ?? "")).toBeLessThanOrEqual(70 * KB);
    expect(r?.text.endsWith("\n")).toBe(true);
  });

  test("missing, empty, whitespace only, a link, a directory: null", async () => {
    expect(await read("NOPE.md")).toBeNull();
    expect(await read(put(""))).toBeNull();
    expect(await read(put("  \n\n\t \n"))).toBeNull();

    const host = path.join(f.tmp, "host-secret.md");
    writeFileSync(host, "host secret\n");
    symlinkSync(host, path.join(dir, "LINK.md"));
    expect(await read("LINK.md")).toBeNull();
    // A link to a file inside the folder is refused too.
    symlinkSync(path.join(dir, "MEMORY.md"), path.join(dir, "INNER.md"));
    expect(await read("INNER.md")).toBeNull();

    mkdirSync(path.join(dir, "DIR.md"));
    expect(await read("DIR.md")).toBeNull();
  });

  test("the file name is a plain name; caps are positive integers; the dir is confined", async () => {
    for (const file of ["../x.md", "a/b.md", "..", ""]) {
      await expect(read(file)).rejects.toMatchObject({ code: "config" });
    }
    await expect(read("MEMORY.md", { maxLines: 0 })).rejects.toMatchObject({ code: "config" });
    await expect(read("MEMORY.md", { maxBytes: 1.5 })).rejects.toMatchObject({ code: "config" });
    await expect(f.ws.readMemoryIndex({ dir: f.tmp, runAs: null })).rejects.toMatchObject({
      code: "confinement",
    });
  });
});

describe("readMemoryIndex as the run user", () => {
  let f: Fixture;
  let dir: string;
  let log: string;
  beforeAll(async () => {
    const pre = makeFixture();
    const fake = path.join(pre.tmp, "setpriv");
    log = path.join(pre.tmp, "setpriv.log");
    writeFileSync(
      fake,
      `#!/bin/sh\necho "$*" >> '${log}'\nwhile [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`,
    );
    chmodSync(fake, 0o755);
    // python3 -I -S -c <filter> bin args: run `bin args`.
    const python = path.join(pre.tmp, "python3");
    writeFileSync(python, '#!/bin/sh\nshift 4\nexec "$@"\n');
    chmodSync(python, 0o755);
    writeFileSync(log, "");
    const launcher = createLocalLauncher({ bins: { setpriv: fake, python } });
    f = { ...pre, ws: createWorkspaces({ dataDir: pre.data, launcher }) };
    ({ dir } = await f.ws.ensureMemory({
      root: path.join(f.data, "memory", "space1"),
      agentSlug: "ada",
      gid: null,
    }));
  });
  afterAll(() => f.cleanup());
  const runAs = { uid: 61001, gid: 61001 };

  test.skipIf(process.platform === "win32")(
    "reads through the launcher as that user, capped",
    async () => {
      writeFileSync(path.join(dir, "MEMORY.md"), lines(600));
      const r = await f.ws.readMemoryIndex({ dir, runAs });
      expect(r).toMatchObject({ text: lines(500), truncated: true, totalLines: 600 });
      const calls = readFileSync(log, "utf8");
      expect(calls).toContain("61001");
      expect(calls).toContain(`/usr/bin/head -c ${256 * KB} -- ${path.join(dir, "MEMORY.md")}`);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a link or a directory is refused before any read",
    async () => {
      writeFileSync(log, "");
      const host = path.join(f.tmp, "host-secret.md");
      writeFileSync(host, "host secret\n");
      symlinkSync(host, path.join(dir, "LINK.md"));
      mkdirSync(path.join(dir, "DIR.md"));
      expect(await f.ws.readMemoryIndex({ dir, runAs, file: "LINK.md" })).toBeNull();
      expect(await f.ws.readMemoryIndex({ dir, runAs, file: "DIR.md" })).toBeNull();
      expect(await f.ws.readMemoryIndex({ dir, runAs, file: "NOPE.md" })).toBeNull();
      expect(readFileSync(log, "utf8")).toBe("");
    },
  );

  // root reads a 000 file anyway.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a file the run user cannot read: null",
    async () => {
      // The stand-in keeps the test's user, so make the file unreadable to it.
      const file = path.join(dir, "LOCKED.md");
      writeFileSync(file, "secret\n");
      chmodSync(file, 0o000);
      try {
        expect(await f.ws.readMemoryIndex({ dir, runAs, file: "LOCKED.md" })).toBeNull();
      } finally {
        chmodSync(file, 0o600);
      }
    },
  );
});
