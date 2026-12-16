// File access to an agent's memory folder and the space's shared folder, for a voice call's
// talker and the Folders tab (memory-files.ts): list, read, search, save, delete, with every path
// rule in one place. The cases run as the host (no run user, development) and, where the walk,
// reads and writes change, through the launcher as a run user with a stand-in for setpriv that
// drops nothing (as memory-index.test.ts).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  MEMORY_FILE_MAX_BYTES,
  MEMORY_FILES_MAX_ENTRIES,
  MEMORY_LIST_MAX_ENTRIES,
  MEMORY_SEARCH_LINE_CHARS,
  MEMORY_SEARCH_MAX_HITS,
  MEMORY_WRITE_MAX_BYTES,
  createWorkspaces,
  type MemoryFilesInput,
} from "../src/index.js";
import { parseWalk } from "../src/memory-files.js";
import { makeFixture, type Fixture } from "./helpers.js";

/** An agent folder and a shared folder with a few files, links and secrets in them. */
async function folders(f: Fixture) {
  const root = path.join(f.data, "memory", "space1");
  const { dir, knowledgeDir } = await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null });
  const other = (await f.ws.ensureMemory({ root, agentSlug: "bram", gid: null })).dir;
  writeFileSync(path.join(dir, "MEMORY.md"), "# Memory\n- the owner drinks tea\n- see notes/trip.md\n");
  mkdirSync(path.join(dir, "notes"));
  writeFileSync(path.join(dir, "notes", "trip.md"), "Porto in May.\nThe train leaves at 9:10.\n");
  writeFileSync(path.join(dir, ".env"), "TOKEN=hidden\n");
  writeFileSync(path.join(dir, "notes", ".draft.md"), "a draft about Porto\n");
  mkdirSync(path.join(dir, ".git-like"));
  writeFileSync(path.join(dir, ".git-like", "x.md"), "Porto inside a dot folder\n");
  writeFileSync(path.join(dir, "deploy.pem"), "-----BEGIN KEY----- Porto\n");
  writeFileSync(path.join(dir, "credentials.json"), '{"Porto": "x"}\n');
  writeFileSync(path.join(dir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  writeFileSync(path.join(other, "secret-plan.md"), "Bram's own notes: Porto\n");
  const host = path.join(f.tmp, "host-secret.md");
  writeFileSync(host, "a host file about Porto\n");
  symlinkSync(host, path.join(dir, "link.md"));
  symlinkSync(other, path.join(dir, "bram"));
  symlinkSync(path.join(dir, "notes"), path.join(dir, "notes-link"));
  writeFileSync(path.join(knowledgeDir, "INDEX.md"), "# Shared\n- prices.md: what things cost\n");
  writeFileSync(path.join(knowledgeDir, "prices.md"), "Coffee is 2 euros in Porto.\n");
  return { dir, knowledgeDir, other, root };
}

describe("memory files, as the host", () => {
  let f: Fixture;
  let o: MemoryFilesInput;
  let dir: string;
  beforeAll(async () => {
    f = makeFixture();
    const made = await folders(f);
    dir = made.dir;
    o = {
      roots: [
        { name: "memory", dir: made.dir },
        { name: "shared", dir: made.knowledgeDir },
      ],
      runAs: null,
    };
  });
  afterAll(() => f.cleanup());

  test("an empty path lists the roots", async () => {
    const r = await f.ws.listMemoryFiles(o, "");
    expect(r).toMatchObject({ ok: true, path: "", total: 2 });
    expect(r.ok && r.entries.map((e) => [e.path, e.kind])).toEqual([
      ["memory", "folder"],
      ["shared", "folder"],
    ]);
    expect(await f.ws.listMemoryFiles(o, "/")).toMatchObject({ ok: true, total: 2 });
  });

  test("a folder lists folders first, then files; no dotfile, secret, link or other agent", async () => {
    const r = await f.ws.listMemoryFiles(o, "memory");
    if (!r.ok) throw new Error(r.reason);
    expect(r.entries.map((e) => e.path)).toEqual(["memory/notes", "memory/MEMORY.md", "memory/image.png"]);
    expect(r.entries[1]).toMatchObject({ kind: "file", bytes: 52 });
    expect(r.entries[0]).toMatchObject({ kind: "folder", bytes: null });
    expect(r.truncated).toBe(false);
    const notes = await f.ws.listMemoryFiles(o, "memory/notes/");
    expect(notes.ok && notes.entries.map((e) => e.path)).toEqual(["memory/notes/trip.md"]);
    expect(await f.ws.listMemoryFiles(o, "./shared")).toMatchObject({ ok: true, total: 2 });
  });

  test("reads a text file whole, with its size", async () => {
    expect(await f.ws.readMemoryFile(o, "memory/notes/trip.md")).toEqual({
      ok: true,
      path: "memory/notes/trip.md",
      text: "Porto in May.\nThe train leaves at 9:10.\n",
      raw: Buffer.from("Porto in May.\nThe train leaves at 9:10.\n"),
      truncated: false,
      bytes: 40,
      version: createHash("sha256").update("Porto in May.\nThe train leaves at 9:10.\n").digest("hex"),
      readOnly: null,
    });
    expect(await f.ws.readMemoryFile(o, "shared/INDEX.md")).toMatchObject({ ok: true, text: expect.stringContaining("# Shared") });
  });

  test("refuses `..`, absolute paths, backslashes, NUL, unknown roots and empty names", async () => {
    for (const p of [
      "memory/../bram/secret-plan.md",
      "../memory/MEMORY.md",
      "memory/notes/../../bram/secret-plan.md",
      path.join(dir, "MEMORY.md"),
      "/etc/passwd",
      "memory\\MEMORY.md",
      "memory/MEMORY.md\0",
      "bram/secret-plan.md",
      "_shared/INDEX.md",
      "memory//MEMORY.md",
      "memory/./MEMORY.md",
    ]) {
      expect(await f.ws.readMemoryFile(o, p), p).toMatchObject({ ok: false, reason: "not_allowed" });
    }
    expect(await f.ws.listMemoryFiles(o, "memory/..")).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await f.ws.searchMemoryFiles(o, "Porto", "../")).toMatchObject({ ok: false, reason: "not_allowed" });
  });

  test("refuses dotfiles, dot-folders and secret files, even by their exact name", async () => {
    for (const p of ["memory/.env", "memory/notes/.draft.md", "memory/.git-like/x.md", "memory/deploy.pem", "memory/credentials.json"])
      expect(await f.ws.readMemoryFile(o, p), p).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await f.ws.listMemoryFiles(o, "memory/.git-like")).toMatchObject({ ok: false, reason: "not_allowed" });
  });

  test("never follows a link: to a host file, to another agent's folder, to a folder inside", async () => {
    expect(await f.ws.readMemoryFile(o, "memory/link.md")).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await f.ws.listMemoryFiles(o, "memory/bram")).toMatchObject({ ok: false, reason: "not_allowed" });
    // Through a linked folder: the walk never entered it, so there is nothing there.
    expect(await f.ws.readMemoryFile(o, "memory/bram/secret-plan.md")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await f.ws.readMemoryFile(o, "memory/notes-link/trip.md")).toMatchObject({ ok: false, reason: "not_found" });
  });

  test("a root that is a link is refused outright, and a root outside the data folder too", async () => {
    const linked = path.join(f.data, "memory", "space1", "linked");
    symlinkSync(dir, linked);
    await expect(f.ws.listMemoryFiles({ roots: [{ name: "memory", dir: linked }], runAs: null }, "memory")).rejects.toMatchObject({
      code: "confinement",
    });
    await expect(f.ws.readMemoryFile({ roots: [{ name: "memory", dir: f.tmp }], runAs: null }, "memory/host-secret.md")).rejects.toMatchObject({
      code: "confinement",
    });
  });

  test("not a regular file: a folder, a FIFO, a missing file; a file is not a folder", async () => {
    expect(await f.ws.readMemoryFile(o, "memory/notes")).toMatchObject({ ok: false, reason: "not_a_file" });
    expect(await f.ws.readMemoryFile(o, "memory")).toMatchObject({ ok: false, reason: "not_a_file" });
    expect(await f.ws.readMemoryFile(o, "memory/nope.md")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await f.ws.listMemoryFiles(o, "memory/MEMORY.md")).toMatchObject({ ok: false, reason: "not_a_folder" });
    if (process.platform !== "win32") {
      spawnSync("mkfifo", [path.join(dir, "pipe.md")]);
      expect(await f.ws.readMemoryFile(o, "memory/pipe.md")).toMatchObject({ ok: false, reason: "not_allowed" });
    }
  });

  test("a binary file is not read", async () => {
    expect(await f.ws.readMemoryFile(o, "memory/image.png")).toMatchObject({ ok: false, reason: "binary" });
  });

  test("a big file is read up to 256 KB, cut back to a whole character, and says it goes on", async () => {
    const big = `${"é".repeat(MEMORY_FILE_MAX_BYTES)}\n`; // two bytes a character: twice the cap
    writeFileSync(path.join(dir, "big.md"), big);
    const r = await f.ws.readMemoryFile(o, "memory/big.md");
    if (!r.ok) throw new Error(r.reason);
    expect(r.truncated).toBe(true);
    expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(MEMORY_FILE_MAX_BYTES);
    expect(r.text).not.toContain("�");
    expect(r.bytes).toBe(Buffer.byteLength(big));
  });

  test("a folder lists at most 200 entries and counts the rest", async () => {
    const many = path.join(dir, "many");
    mkdirSync(many);
    for (let i = 0; i < MEMORY_LIST_MAX_ENTRIES + 5; i++) writeFileSync(path.join(many, `n${String(i).padStart(3, "0")}.md`), "x\n");
    const r = await f.ws.listMemoryFiles(o, "memory/many");
    expect(r).toMatchObject({ ok: true, total: MEMORY_LIST_MAX_ENTRIES + 5, truncated: true });
    expect(r.ok && r.entries).toHaveLength(MEMORY_LIST_MAX_ENTRIES);
  });

  test("search: any case, plain text, path and line; never a dotfile, secret, link, binary or other agent", async () => {
    const r = await f.ws.searchMemoryFiles(o, "porto");
    if (!r.ok) throw new Error(r.reason);
    expect(r.hits).toEqual([
      { path: "memory/notes/trip.md", line: 1, text: "Porto in May." },
      { path: "shared/prices.md", line: 1, text: "Coffee is 2 euros in Porto." },
    ]);
    expect(r.truncated).toBe(false);
    // In one folder only.
    const shared = await f.ws.searchMemoryFiles(o, "PORTO", "shared");
    expect(shared.ok && shared.hits.map((h) => h.path)).toEqual(["shared/prices.md"]);
    // Plain text, not a pattern.
    expect(await f.ws.searchMemoryFiles(o, "9.10")).toMatchObject({ ok: true, hits: [] });
    expect(await f.ws.searchMemoryFiles(o, "")).toEqual({ ok: true, hits: [], truncated: false });
    expect(await f.ws.searchMemoryFiles(o, "x", "memory/MEMORY.md")).toMatchObject({ ok: false, reason: "not_a_folder" });
  });

  test("search caps its hits and cuts long lines", async () => {
    const lots = path.join(dir, "lots");
    mkdirSync(lots);
    for (let i = 0; i < 10; i++)
      writeFileSync(path.join(lots, `f${i}.md`), `${"needle ".repeat(100)}\n`.repeat(20));
    const r = await f.ws.searchMemoryFiles(o, "needle", "memory/lots");
    if (!r.ok) throw new Error(r.reason);
    expect(r.hits).toHaveLength(MEMORY_SEARCH_MAX_HITS);
    expect(r.truncated).toBe(true);
    for (const h of r.hits) expect(h.text.length).toBeLessThanOrEqual(MEMORY_SEARCH_LINE_CHARS);
    const few = await f.ws.searchMemoryFiles(o, "needle", "memory/lots", 3);
    expect(few.ok && few.hits).toHaveLength(3);
  });

  test("search with a mask: the hit's file is masked whole, then the line is taken and cut", async () => {
    const masked = path.join(dir, "masked");
    mkdirSync(masked);
    writeFileSync(path.join(masked, "block.md"), `before\n<<open\nbody one\nbody two\nclose>>\nafter body\n`);
    writeFileSync(path.join(masked, "long.md"), `${"z".repeat(290)} TOKEN-0123456789abcdef\n`);
    // A stand-in for the engine's redactor: a span over lines becomes one mark, its line breaks kept.
    const mask = (t: string) =>
      t
        .replace(/<<open[\s\S]*?close>>/g, (m) => `[masked]${"\n".repeat(m.split("\n").length - 1)}`)
        .replace(/TOKEN-[0-9a-f]+/g, "[masked]");
    const r = await f.ws.searchMemoryFiles(o, "body", "memory/masked", undefined, { mask });
    // Lines 3 and 4 match only inside the masked span: left out, and counted as more.
    expect(r).toEqual({
      ok: true,
      truncated: true,
      hits: [{ path: "memory/masked/block.md", line: 6, text: "after body" }],
    });
    const long = await f.ws.searchMemoryFiles(o, "zzz", "memory/masked", undefined, { mask });
    expect(long.ok && long.hits[0]!.text).toMatch(/^z{290} \[masked/);
    expect(JSON.stringify(long)).not.toContain("TOKEN");
  });

  test("search with a mask: text found only inside a masked secret gives no hit", async () => {
    const hid = path.join(dir, "hid");
    mkdirSync(hid);
    // Obviously fake key material, made here.
    const fake = `FAKEKEY-${"ab12".repeat(6)}`;
    writeFileSync(path.join(hid, "notes.md"), `plain line\napi key ${fake} for the demo\n${fake}\n`);
    const mask = (t: string) => t.replace(/FAKEKEY-[0-9a-z]+/g, "[masked]");
    // A prefix of the secret: neither line that holds it answers, and nothing says which.
    const inside = await f.ws.searchMemoryFiles(o, "fakekey-ab12ab", "memory/hid", undefined, { mask });
    expect(inside).toEqual({ ok: true, hits: [], truncated: true });
    // Ordinary text on a line that also holds the secret: the hit stays, masked.
    const beside = await f.ws.searchMemoryFiles(o, "API KEY", "memory/hid", undefined, { mask });
    expect(beside).toEqual({
      ok: true,
      truncated: false,
      hits: [{ path: "memory/hid/notes.md", line: 2, text: "api key [masked] for the demo" }],
    });
  });

  test("a root that does not exist yet: not found, and left out of the roots", async () => {
    const none: MemoryFilesInput = { roots: [{ name: "memory", dir: path.join(f.data, "memory", "space1", "nobody") }], runAs: null };
    expect(await f.ws.listMemoryFiles(none, "memory")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await f.ws.listMemoryFiles(none, "")).toMatchObject({ ok: true, entries: [] });
  });
});

const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/**
 * A save in a folder removes the new files killed saves left there (an exact name, a regular file,
 * older than 10 minutes), and nothing else (review N3).
 */
async function staleEditsCase(f: Fixture, runAs: MemoryFilesInput["runAs"], name: string) {
  const root = path.join(f.data, "memory", "space1", name);
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "a.md"), "a\n");
  const hourAgo = new Date(Date.now() - 60 * 60_000);
  const old = (n: string, dir = false) => {
    if (dir) mkdirSync(path.join(root, n));
    else writeFileSync(path.join(root, n), "x");
    utimesSync(path.join(root, n), hourAgo, hourAgo);
  };
  old(".polvo-edit-Ab3dE6gH9jK1");
  writeFileSync(path.join(root, ".polvo-edit-fresh0000000"), "x");
  old(".polvo-edit-short");
  old(".polvo-edit-0123456789ab.bak");
  old(".polvo-edit-dir000000000", true);
  const o: MemoryFilesInput = { roots: [{ name: "memory", dir: root }], runAs };
  expect(await f.ws.writeMemoryFile(o, "memory/a.md", "b\n", hash("a\n"))).toMatchObject({ ok: true });
  expect(readdirSync(root).filter((n) => n.startsWith(".")).sort()).toEqual([
    ".polvo-edit-0123456789ab.bak",
    ".polvo-edit-dir000000000",
    ".polvo-edit-fresh0000000",
    ".polvo-edit-short",
  ]);
}

/**
 * A root with a folder nobody may read beside `box/`, and `outer/` holding one: the first leaves
 * `box` deletable, the second keeps `outer` (has_hidden, not too_many: review S3).
 */
async function unreadableCase(f: Fixture, runAs: MemoryFilesInput["runAs"], name: string) {
  const root = path.join(f.data, "memory", "space1", name);
  mkdirSync(path.join(root, "box"), { recursive: true });
  writeFileSync(path.join(root, "box", "a.md"), "a\n");
  mkdirSync(path.join(root, "locked"));
  mkdirSync(path.join(root, "outer", "inner"), { recursive: true });
  writeFileSync(path.join(root, "outer", "b.md"), "b\n");
  chmodSync(path.join(root, "locked"), 0o000);
  chmodSync(path.join(root, "outer", "inner"), 0o000);
  const o: MemoryFilesInput = { roots: [{ name: "memory", dir: root }], runAs };
  try {
    expect(await f.ws.listMemoryFiles(o, "memory")).toMatchObject({ ok: true, truncated: true });
    expect(await f.ws.deleteMemoryPath(o, "memory/outer")).toMatchObject({ ok: false, reason: "has_hidden" });
    expect(existsSync(path.join(root, "outer", "b.md"))).toBe(true);
    expect(await f.ws.deleteMemoryPath(o, "memory/box")).toMatchObject({ ok: true, kind: "folder" });
    expect(existsSync(path.join(root, "box"))).toBe(false);
  } finally {
    chmodSync(path.join(root, "locked"), 0o755);
    chmodSync(path.join(root, "outer", "inner"), 0o755);
  }
}

// A mount point inside a root (another file system) is listed by `find -xdev` but never entered:
// the walk marks it neither file nor folder, so it is not shown, written or deleted (review S1).
describe("memory files, the run user's walk output", () => {
  const rec = (y: string, rel: string, dev: number) => `${y}\0${rel}\0${12}\0${1700000000.5}\0${dev}\0`;

  test("an entry on another device than the root is type o; the rest keep their type", () => {
    const out = rec("d", "notes", 64769) + rec("f", "notes/a.md", 64769) + rec("d", "mnt", 2049) + rec("f", "b.md", 2049);
    const { seen, capped } = parseWalk(out, 64769);
    expect(capped).toBe(false);
    expect(seen.map((s) => [s.rel, s.type])).toEqual([
      ["notes", "d"],
      ["notes/a.md", "f"],
      ["mnt", "o"],
      ["b.md", "o"],
    ]);
    expect(seen[1]).toMatchObject({ bytes: 12, modifiedAt: new Date(1700000000500) });
  });

  test("a record cut short or without a device is left out", () => {
    const out = rec("f", "a.md", 7) + ["f", "b.md", "12", "1", ""].join("\0") + "\0" + "f\0c.md\0";
    expect(parseWalk(out, 7).seen.map((s) => s.rel)).toEqual(["a.md"]);
  });

  test("stops at the entry cap", () => {
    const out = Array.from({ length: MEMORY_FILES_MAX_ENTRIES + 1 }, (_, i) => rec("f", `${i}.md`, 7)).join("");
    const { seen, capped } = parseWalk(out, 7);
    expect(capped).toBe(true);
    expect(seen).toHaveLength(MEMORY_FILES_MAX_ENTRIES);
  });
});

describe("memory files, saves and deletes as the host", () => {
  let f: Fixture;
  let o: MemoryFilesInput;
  let dir: string;
  let shared: string;
  let host: string;
  beforeAll(async () => {
    f = makeFixture();
    const made = await folders(f);
    dir = made.dir;
    shared = made.knowledgeDir;
    host = path.join(f.tmp, "host-secret.md");
    o = {
      roots: [
        { name: "memory", dir: made.dir },
        { name: "shared", dir: made.knowledgeDir },
      ],
      runAs: null,
    };
  });
  afterAll(() => f.cleanup());

  test("saves over a text file at its version, keeps its mode, answers the new version", async () => {
    const file = path.join(dir, "notes", "trip.md");
    // Wider than a usual umask (022) lets a new file be: kept all the same.
    chmodSync(file, 0o666);
    const read = await f.ws.readMemoryFile(o, "memory/notes/trip.md");
    if (!read.ok || !read.version) throw new Error("not read");
    const r = await f.ws.writeMemoryFile(o, "memory/notes/trip.md", "Porto in June. ✓\n", read.version);
    expect(r).toEqual({ ok: true, path: "memory/notes/trip.md", bytes: 19, version: hash("Porto in June. ✓\n") });
    expect(readFileSync(file, "utf8")).toBe("Porto in June. ✓\n");
    expect(statSync(file).mode & 0o777).toBe(0o666);
    // No temp file left beside it.
    expect(readdirSync(path.join(dir, "notes")).filter((n) => n.startsWith(".polvo-"))).toEqual([]);
  });

  test("a file changed since the edit started is a conflict, and nothing is written", async () => {
    const file = path.join(shared, "prices.md");
    const before = readFileSync(file);
    const stale = hash("an older text\n");
    expect(await f.ws.writeMemoryFile(o, "shared/prices.md", "mine\n", stale)).toMatchObject({ ok: false, reason: "conflict" });
    expect(readFileSync(file)).toEqual(before);
  });

  test("never makes a file, never writes a root, a folder, a link, a secret, a binary", async () => {
    const v = hash("x");
    expect(await f.ws.writeMemoryFile(o, "memory/new.md", "x", v)).toMatchObject({ ok: false, reason: "not_found" });
    expect(existsSync(path.join(dir, "new.md"))).toBe(false);
    expect(await f.ws.writeMemoryFile(o, "memory", "x", v)).toMatchObject({ ok: false, reason: "is_root" });
    expect(await f.ws.writeMemoryFile(o, "", "x", v)).toMatchObject({ ok: false, reason: "not_a_file" });
    expect(await f.ws.writeMemoryFile(o, "memory/notes", "x", v)).toMatchObject({ ok: false, reason: "not_a_file" });
    expect(await f.ws.writeMemoryFile(o, "memory/link.md", "x", hash("a host file about Porto\n"))).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(readFileSync(host, "utf8")).toBe("a host file about Porto\n");
    for (const p of ["memory/.env", "memory/deploy.pem", "memory/../bram/secret-plan.md", "memory/bram/secret-plan.md"])
      expect((await f.ws.writeMemoryFile(o, p, "x", v)).ok, p).toBe(false);
    expect(readFileSync(path.join(dir, ".env"), "utf8")).toBe("TOKEN=hidden\n");
    const png = readFileSync(path.join(dir, "image.png"));
    expect(await f.ws.writeMemoryFile(o, "memory/image.png", "x", hash(png))).toMatchObject({ ok: false, reason: "binary" });
  });

  test("too large: new text past the cap, or a file larger than a read shows", async () => {
    const r = await f.ws.readMemoryFile(o, "memory/MEMORY.md");
    if (!r.ok || !r.version) throw new Error("not read");
    expect(await f.ws.writeMemoryFile(o, "memory/MEMORY.md", "é".repeat(MEMORY_WRITE_MAX_BYTES / 2 + 1), r.version)).toMatchObject({
      ok: false,
      reason: "too_large",
    });
    const big = "y".repeat(MEMORY_FILE_MAX_BYTES + 5);
    writeFileSync(path.join(dir, "big.md"), big);
    expect(await f.ws.readMemoryFile(o, "memory/big.md")).toMatchObject({ ok: true, version: null });
    expect(await f.ws.writeMemoryFile(o, "memory/big.md", "small", hash(big))).toMatchObject({ ok: false, reason: "too_large" });
  });

  test("new text with a NUL is refused as binary, and nothing is written", async () => {
    const file = path.join(shared, "INDEX.md");
    const before = readFileSync(file);
    expect(await f.ws.writeMemoryFile(o, "shared/INDEX.md", "a\u0000b", hash(before))).toMatchObject({ ok: false, reason: "binary" });
    expect(readFileSync(file)).toEqual(before);
  });

  test("a file that is not valid UTF-8 has no version, and a save over it is refused", async () => {
    // Latin-1 é: decoding swaps it for U+FFFD, so the text shown is not the bytes on disk.
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const file = path.join(dir, "latin1.md");
    writeFileSync(file, bytes);
    expect(await f.ws.readMemoryFile(o, "memory/latin1.md")).toMatchObject({ ok: true, version: null, readOnly: "encoding" });
    expect(await f.ws.writeMemoryFile(o, "memory/latin1.md", "café\n", hash(bytes))).toMatchObject({ ok: false, reason: "encoding" });
    expect(readFileSync(file)).toEqual(bytes);
  });

  test("a file with CRLF line endings has no version, and a save over it is refused", async () => {
    const file = path.join(dir, "windows.md");
    writeFileSync(file, "one\r\ntwo\r\n");
    expect(await f.ws.readMemoryFile(o, "memory/windows.md")).toMatchObject({
      ok: true,
      text: "one\r\ntwo\r\n",
      version: null,
      readOnly: "line_endings",
    });
    expect(await f.ws.writeMemoryFile(o, "memory/windows.md", "one\ntwo\n", hash("one\r\ntwo\r\n"))).toMatchObject({
      ok: false,
      reason: "line_endings",
    });
    expect(readFileSync(file, "utf8")).toBe("one\r\ntwo\r\n");
  });

  test("deletes a file, and a folder with everything in it", async () => {
    mkdirSync(path.join(shared, "old", "deep"), { recursive: true });
    writeFileSync(path.join(shared, "old", "deep", "a.md"), "a");
    writeFileSync(path.join(shared, "old", "b.md"), "b");
    writeFileSync(path.join(shared, "gone.md"), "g");
    expect(await f.ws.deleteMemoryPath(o, "shared/gone.md")).toEqual({ ok: true, path: "shared/gone.md", kind: "file" });
    expect(existsSync(path.join(shared, "gone.md"))).toBe(false);
    expect(await f.ws.deleteMemoryPath(o, "shared/old/")).toEqual({ ok: true, path: "shared/old", kind: "folder" });
    expect(existsSync(path.join(shared, "old"))).toBe(false);
    expect(await f.ws.deleteMemoryPath(o, "shared/old")).toMatchObject({ ok: false, reason: "not_found" });
  });

  test("a folder holding what the owner is not shown is not deleted: dot-names, secrets, links, FIFOs", async () => {
    const make: Record<string, (at: string) => void> = {
      dotfile: (at) => writeFileSync(path.join(at, ".env"), "TOKEN=x\n"),
      "dot folder": (at) => {
        mkdirSync(path.join(at, "deep", ".git"), { recursive: true });
        writeFileSync(path.join(at, "deep", ".git", "config"), "[core]\n");
      },
      secret: (at) => writeFileSync(path.join(at, "deploy.pem"), "-----BEGIN KEY-----\n"),
      link: (at) => symlinkSync(host, path.join(at, "out.md")),
      fifo: (at) => void spawnSync("mkfifo", [path.join(at, "pipe")]),
    };
    for (const [name, put] of Object.entries(make)) {
      const at = path.join(dir, `hold-${name.replace(" ", "-")}`);
      mkdirSync(at);
      writeFileSync(path.join(at, "plain.md"), "plain\n");
      put(at);
      const r = await f.ws.deleteMemoryPath(o, `memory/hold-${name.replace(" ", "-")}`);
      expect(r, name).toMatchObject({ ok: false, reason: "has_hidden" });
      expect(existsSync(path.join(at, "plain.md")), name).toBe(true);
    }
    expect(readFileSync(host, "utf8")).toBe("a host file about Porto\n");
  });

  test("a folder in a root with more entries than a walk visits is not deleted", async () => {
    const many = path.join(f.data, "memory", "space1", "many");
    mkdirSync(path.join(many, "box"), { recursive: true });
    for (let i = 0; i <= MEMORY_FILES_MAX_ENTRIES; i++) writeFileSync(path.join(many, "box", `${i}.md`), "");
    const big: MemoryFilesInput = { roots: [{ name: "memory", dir: many }], runAs: null };
    expect(await f.ws.deleteMemoryPath(big, "memory/box")).toMatchObject({ ok: false, reason: "too_many" });
    expect(existsSync(path.join(many, "box", "0.md"))).toBe(true);
  });

  test("a save removes the new files killed saves left beside it, and nothing else", async () => {
    await staleEditsCase(f, null, "stale-host");
  });

  // root reads a 000 folder anyway.
  test.skipIf(process.getuid?.() === 0)("a folder that cannot be read keeps only the folder holding it", async () => {
    await unreadableCase(f, null, "unreadable-host");
  });

  test("never deletes a root, a link, a dot-name, a secret or another agent's file", async () => {
    for (const p of ["memory", "shared/", "", "/"])
      expect(await f.ws.deleteMemoryPath(o, p), p).toMatchObject({ ok: false, reason: "is_root" });
    expect(existsSync(dir)).toBe(true);
    expect(await f.ws.deleteMemoryPath(o, "memory/link.md")).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await f.ws.deleteMemoryPath(o, "memory/bram")).toMatchObject({ ok: false, reason: "not_allowed" });
    for (const p of ["memory/.env", "memory/.git-like", "memory/deploy.pem", "memory/../bram/secret-plan.md", "bram/secret-plan.md"])
      expect(await f.ws.deleteMemoryPath(o, p), p).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await f.ws.deleteMemoryPath(o, "memory/bram/secret-plan.md")).toMatchObject({ ok: false, reason: "not_found" });
    expect(existsSync(host)).toBe(true);
    expect(existsSync(path.join(dir, ".env"))).toBe(true);
    expect(existsSync(path.join(dir, "deploy.pem"))).toBe(true);
  });
});

describe("memory files, as the run user", () => {
  let f: Fixture;
  let o: MemoryFilesInput;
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
    const python = path.join(pre.tmp, "python3");
    writeFileSync(python, '#!/bin/sh\nshift 4\nexec "$@"\n');
    chmodSync(python, 0o755);
    writeFileSync(log, "");
    const launcher = createLocalLauncher({ bins: { setpriv: fake, python } });
    f = { ...pre, ws: createWorkspaces({ dataDir: pre.data, launcher }) };
    const made = await folders(f);
    o = {
      roots: [
        { name: "memory", dir: made.dir },
        { name: "shared", dir: made.knowledgeDir },
      ],
      runAs: { uid: 61001, gid: 61001 },
    };
  });
  afterAll(() => f.cleanup());

  // GNU find and grep: the run-user path is Linux only, as on a deployed host.
  test.skipIf(process.platform !== "linux")("walks, reads and searches through the launcher as that user", async () => {
    const listed = await f.ws.listMemoryFiles(o, "memory");
    expect(listed.ok && listed.entries.map((e) => e.path)).toEqual(["memory/notes", "memory/MEMORY.md", "memory/image.png"]);
    expect(await f.ws.readMemoryFile(o, "memory/notes/trip.md")).toMatchObject({ ok: true, text: "Porto in May.\nThe train leaves at 9:10.\n" });
    const found = await f.ws.searchMemoryFiles(o, "porto");
    expect(found.ok && found.hits.map((h) => `${h.path}:${h.line}`)).toEqual(["memory/notes/trip.md:1", "shared/prices.md:1"]);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("61001");
    expect(calls).toMatch(/\/usr\/bin\/find -P \S+ -xdev/);
    // Each entry's device, to tell a mount point inside the root.
    expect(calls).toContain("%D");
    expect(calls).toContain("/usr/bin/head -c");
    expect(calls).toContain("/usr/bin/grep -r");
  });

  test.skipIf(process.platform !== "linux")("saves and deletes through the launcher as that user", async () => {
    const index = path.join(f.data, "memory", "space1", "_shared", "INDEX.md");
    chmodSync(index, 0o604);
    const read = await f.ws.readMemoryFile(o, "shared/INDEX.md");
    if (!read.ok || !read.version) throw new Error("not read");
    expect(await f.ws.writeMemoryFile(o, "shared/INDEX.md", "# Shared, edited\n", read.version)).toMatchObject({ ok: true });
    expect(readFileSync(index, "utf8")).toBe("# Shared, edited\n");
    expect(statSync(index).mode & 0o777).toBe(0o604);
    expect(readdirSync(path.dirname(index)).filter((n) => n.startsWith(".polvo-"))).toEqual([]);
    expect(await f.ws.writeMemoryFile(o, "shared/INDEX.md", "again", read.version)).toMatchObject({ ok: false, reason: "conflict" });
    // notes/ holds .draft.md: refused, found by the run user's find.
    expect(await f.ws.deleteMemoryPath(o, "memory/notes")).toMatchObject({ ok: false, reason: "has_hidden" });
    expect(existsSync(path.join(f.data, "memory", "space1", "ada", "notes", "trip.md"))).toBe(true);
    const clean = path.join(f.data, "memory", "space1", "ada", "clean");
    mkdirSync(path.join(clean, "sub"), { recursive: true });
    writeFileSync(path.join(clean, "sub", "a.md"), "a\n");
    expect(await f.ws.deleteMemoryPath(o, "memory/clean")).toMatchObject({ ok: true, kind: "folder" });
    expect(existsSync(clean)).toBe(false);
    const calls = readFileSync(log, "utf8");
    // The new file is made 0600 by mktemp, filled, then given the old mode, then moved over.
    const steps = ["/bin/mktemp -- ", "/usr/bin/tee -- ", "/bin/chmod 604 -- ", "/bin/mv -f -T -- "].map((c) => calls.indexOf(c));
    expect(steps.every((at) => at >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(calls).toMatch(/\/bin\/mktemp -- \S+\/\.polvo-edit-XXXXXXXXXXXX/);
    expect(calls).toMatch(/\/bin\/mv -f -T -- \S+\/\.polvo-edit-[A-Za-z0-9]{12} /);
    expect(calls).toContain("/bin/rm -rf --one-file-system --");
    expect(calls).toMatch(/\/usr\/bin\/find -P \S+\/notes -xdev -mindepth 1 \( -name \.\* -o/);
  });

  test.skipIf(process.platform !== "linux")("the same refusals: links, dotfiles, secrets, binary, other agents", async () => {
    for (const p of ["memory/link.md", "memory/.env", "memory/deploy.pem", "memory/credentials.json", "memory/../bram/secret-plan.md"])
      expect(await f.ws.readMemoryFile(o, p), p).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(await f.ws.readMemoryFile(o, "memory/bram/secret-plan.md")).toMatchObject({ ok: false, reason: "not_found" });
    expect(await f.ws.readMemoryFile(o, "memory/image.png")).toMatchObject({ ok: false, reason: "binary" });
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    writeFileSync(path.join(f.data, "memory", "space1", "ada", "latin1.md"), latin1);
    expect(await f.ws.readMemoryFile(o, "memory/latin1.md")).toMatchObject({ ok: true, version: null, readOnly: "encoding" });
    expect(await f.ws.writeMemoryFile(o, "memory/latin1.md", "café\n", hash(latin1))).toMatchObject({ ok: false, reason: "encoding" });
    writeFileSync(path.join(f.data, "memory", "space1", "ada", "windows.md"), "a\r\n");
    expect(await f.ws.readMemoryFile(o, "memory/windows.md")).toMatchObject({ ok: true, version: null, readOnly: "line_endings" });
  });

  // GNU grep matches --exclude-dir=.* against every suffix of a path it is given: a root under a
  // dot-folder (a data directory at ~/.polvo) must still be searched (talker files review S3).
  test.skipIf(process.platform !== "linux")("search finds files in a root under a dot-named folder", async () => {
    const dotted = path.join(f.data, ".polvo", "memory", "space1", "ada");
    mkdirSync(path.join(dotted, "sub"), { recursive: true });
    mkdirSync(path.join(dotted, ".hid"));
    writeFileSync(path.join(dotted, "a.md"), "Porto in May\n");
    writeFileSync(path.join(dotted, "sub", "b.md"), "the porto train\n");
    writeFileSync(path.join(dotted, ".hid", "c.md"), "porto, hidden\n");
    const under: MemoryFilesInput = { roots: [{ name: "memory", dir: dotted }], runAs: o.runAs };
    const all = await f.ws.searchMemoryFiles(under, "porto");
    expect(all).toEqual({
      ok: true,
      truncated: false,
      hits: [
        { path: "memory/a.md", line: 1, text: "Porto in May" },
        { path: "memory/sub/b.md", line: 1, text: "the porto train" },
      ],
    });
    const sub = await f.ws.searchMemoryFiles(under, "porto", "memory/sub");
    expect(sub.ok && sub.hits.map((h) => h.path)).toEqual(["memory/sub/b.md"]);
  });

  // grep's records are a name, a NUL, then the line: a newline in a name must not start a forged
  // record, and a hit names only a file the walk listed (talker files review, nits).
  test.skipIf(process.platform !== "linux")("a file name with a newline cannot fake a hit's path", async () => {
    const own = path.join(f.data, "memory", "space1", "nl");
    mkdirSync(own, { recursive: true });
    writeFileSync(path.join(own, "zz\nforged.md"), "porto by the river\n");
    const r = await f.ws.searchMemoryFiles({ roots: [{ name: "memory", dir: own }], runAs: o.runAs }, "porto");
    expect(r).toEqual({ ok: true, truncated: false, hits: [{ path: "memory/zz\nforged.md", line: 1, text: "porto by the river" }] });
  });

  test.skipIf(process.platform !== "linux")("a save removes the new files killed saves left beside it, and nothing else", async () => {
    await staleEditsCase(f, o.runAs, "stale-run");
    expect(readFileSync(log, "utf8")).toMatch(/\/usr\/bin\/find -P \S+\/stale-run -mindepth 1 -maxdepth 1 -type f -regextype/);
  });

  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
    "a folder that cannot be read keeps only the folder holding it",
    async () => {
      await unreadableCase(f, o.runAs, "unreadable-run");
    },
  );

  // root reads a 000 file anyway.
  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("a file the run user cannot read: unreadable", async () => {
    const file = path.join(f.data, "memory", "space1", "ada", "locked.md");
    writeFileSync(file, "secret\n");
    chmodSync(file, 0o000);
    try {
      expect(await f.ws.readMemoryFile(o, "memory/locked.md")).toMatchObject({ ok: false, reason: "unreadable" });
    } finally {
      chmodSync(file, 0o600);
    }
  });
});
