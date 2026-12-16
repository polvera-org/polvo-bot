// The space's own files root: shared knowledge and live agents' memory, by handle: read, save
// over a text file, delete a file or a folder.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import { deleteAgent } from "@polvo/db";

import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SECRET = "sk-spacefiles-test-0123456789abcdef";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe.skipIf(!reachable)("space files root", () => {
  let db: TestDb;
  let t: TestEngine;
  let liveSlug: string;
  let goneSlug: string;
  let otherSlug: string;
  let memoryRoot: string;

  const put = (dir: string, rel: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  const refused = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e as { code: string },
    );
    return err?.code;
  };

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()], secrets: [SECRET] });
    const live = await t.agent({ name: "Ada" });
    const gone = await t.agent({ name: "Gone Agent" });
    liveSlug = live.slug;
    goneSlug = gone.slug;
    otherSlug = "other-space-agent";
    memoryRoot = path.dirname(t.knowledgeDir());
    put(t.memoryDir(live), "MEMORY.md", `# Mem\nkey ${SECRET}\n`);
    put(t.memoryDir(live), "notes/a.md", "hello");
    put(t.memoryDir(live), ".env", "TOKEN=abc");
    put(t.memoryDir(live), ".hidden/x.md", "no");
    put(t.memoryDir(live), "big.md", "x".repeat(300 * 1024));
    put(t.memoryDir(live), "blob.bin", Buffer.from([0, 1, 2, 3, 0, 0]));
    put(t.memoryDir(gone), "MEMORY.md", "old");
    put(t.knowledgeDir(), "INDEX.md", "# shared");
    put(memoryRoot, ".git/config", "[core]");
    // A link to the data dir inside memory, and one at the top level.
    symlinkSync(t.dataDir, path.join(t.memoryDir(live), "escape"));
    symlinkSync(t.dataDir, path.join(memoryRoot, "linked-root"));
    mkdirSync(path.join(t.dataDir, "agent-home"), { recursive: true });
    put(path.join(t.dataDir, "agent-home"), "secret.txt", "harness token");
    await deleteAgent(t.space, gone.id);
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("lists shared and live agents only; a deleted agent's folder is not a root", async () => {
    const roots = await t.engine.spaceFiles.roots(t.space);
    expect(roots.map((r) => r.kind)).toEqual(["shared", "agent"]);
    expect(roots[0]).toEqual({ handle: "shared", kind: "shared", label: "Shared knowledge", avatarSeed: null });
    expect(roots[1]).toMatchObject({ handle: liveSlug, label: "Ada" });
    expect(roots[1]!.avatarSeed).toBeTruthy();
    // Its files stay on disk.
    expect(existsSync(path.join(memoryRoot, goneSlug, "MEMORY.md"))).toBe(true);
    const again = await t.engine.spaceFiles.roots(t.space);
    expect(again).toEqual(roots);
    expect(JSON.stringify(roots)).not.toMatch(UUID);
    expect(JSON.stringify(roots)).not.toContain(goneSlug);
    expect(JSON.stringify(roots)).not.toContain("Gone Agent");
    // A link at the top level is not a root, nor is .git.
    expect(JSON.stringify(roots)).not.toContain("linked-root");
  });

  it("lists shared even when its folder does not exist", async () => {
    const lonely = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
    try {
      const roots = await lonely.engine.spaceFiles.roots(lonely.space);
      expect(roots.map((r) => r.handle)).toEqual(["shared"]);
      const tree = await lonely.engine.spaceFiles.tree(lonely.space, "shared");
      expect(tree).toMatchObject({ entries: [], total: 0, truncated: false });
    } finally {
      await lonely.dispose();
    }
  });

  it("lists and reads inside a root, no uuid anywhere", async () => {
    const tree = await t.engine.spaceFiles.tree(t.space, liveSlug);
    const names = tree.entries.map((e) => e.name);
    expect(names).toContain("MEMORY.md");
    expect(names).toContain("notes");
    expect(tree.entries.every((e) => e.sensitive === false)).toBe(true);
    expect(tree.entries.find((e) => e.name === "notes")!.path).toBe(`${liveSlug}/notes`);
    const sub = await t.engine.spaceFiles.tree(t.space, `${liveSlug}/notes`);
    expect(sub.entries.map((e) => e.path)).toEqual([`${liveSlug}/notes/a.md`]);
    const shared = await t.engine.spaceFiles.file(t.space, "shared/INDEX.md");
    expect(shared.content).toEqual({ kind: "text", text: "# shared" });
    for (const r of [tree, sub, shared]) {
      expect(JSON.stringify(r)).not.toMatch(UUID);
      expect(JSON.stringify(r)).not.toContain(t.dataDir);
    }
  });

  it("a deleted agent's folder cannot be read, written or deleted through its old name", async () => {
    expect(await refused(t.engine.spaceFiles.file(t.space, `${goneSlug}/MEMORY.md`))).toBe("not_found");
    expect(await refused(t.engine.spaceFiles.remove(t.space, `${goneSlug}/MEMORY.md`))).toBe("not_found");
    expect(await refused(t.engine.spaceFiles.write(t.space, `${goneSlug}/MEMORY.md`, "x", sha("old")))).toBe("not_found");
    expect(readFileSync(path.join(memoryRoot, goneSlug, "MEMORY.md"), "utf8")).toBe("old");
  });

  it("masks a secret in text, and a redacted file is not editable", async () => {
    const f = await t.engine.spaceFiles.file(t.space, `${liveSlug}/MEMORY.md`);
    expect(f.content.kind).toBe("text");
    expect(JSON.stringify(f)).not.toContain(SECRET);
    expect(f).toMatchObject({ editable: false, version: null, readOnlyReason: "redacted" });
    // Even with the right version a save is refused: it would write the marks over the secret.
    const v = sha(`# Mem\nkey ${SECRET}\n`);
    const err = await t.engine.spaceFiles.write(t.space, `${liveSlug}/MEMORY.md`, "# Mem\n", v).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid", detail: { reason: "redacted" } });
    expect(readFileSync(path.join(t.memoryDir({ slug: liveSlug }), "MEMORY.md"), "utf8")).toContain(SECRET);
  });

  it("answers too_large with the limit and binary as binary, neither editable", async () => {
    const big = await t.engine.spaceFiles.file(t.space, `${liveSlug}/big.md`);
    expect(big).toMatchObject({
      content: { kind: "too_large", limit: 256 * 1024 },
      editable: false,
      version: null,
      readOnlyReason: "too_large",
    });
    const bin = await t.engine.spaceFiles.file(t.space, `${liveSlug}/blob.bin`);
    expect(bin).toMatchObject({ content: { kind: "binary" }, editable: false, version: null, readOnlyReason: "binary" });
    expect(await refused(t.engine.spaceFiles.write(t.space, `${liveSlug}/big.md`, "x", sha("x".repeat(300 * 1024))))).toBe("invalid");
  });

  it("a plain text file is editable at its version; a save answers the new one", async () => {
    put(t.memoryDir({ slug: liveSlug }), "notes/edit.md", "first\n");
    const f = await t.engine.spaceFiles.file(t.space, `${liveSlug}/notes/edit.md`);
    expect(f).toMatchObject({ editable: true, version: sha("first\n") });
    expect(f).not.toHaveProperty("readOnlyReason");
    const saved = await t.engine.spaceFiles.write(t.space, `${liveSlug}/notes/edit.md`, "second\n", f.version!);
    expect(saved).toMatchObject({ content: { kind: "text", text: "second\n" }, editable: true, version: sha("second\n"), bytes: 7 });
    expect(readFileSync(path.join(t.memoryDir({ slug: liveSlug }), "notes/edit.md"), "utf8")).toBe("second\n");
  });

  it("a file that is not valid UTF-8 is not editable, and a save over it is refused", async () => {
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    put(t.knowledgeDir(), "latin1.md", bytes);
    const f = await t.engine.spaceFiles.file(t.space, "shared/latin1.md");
    expect(f).toMatchObject({ content: { kind: "text" }, editable: false, version: null, readOnlyReason: "encoding" });
    const v = createHash("sha256").update(bytes).digest("hex");
    const err = await t.engine.spaceFiles.write(t.space, "shared/latin1.md", "café\n", v).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid", detail: { reason: "encoding" } });
    expect(readFileSync(path.join(t.knowledgeDir(), "latin1.md"))).toEqual(bytes);
  });

  it("new text with a NUL is refused as binary", async () => {
    put(t.knowledgeDir(), "nul.md", "plain\n");
    const err = await t.engine.spaceFiles.write(t.space, "shared/nul.md", "a\u0000b", sha("plain\n")).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid", detail: { reason: "binary" } });
    expect(readFileSync(path.join(t.knowledgeDir(), "nul.md"), "utf8")).toBe("plain\n");
  });

  it("a file with CRLF line endings is not editable, and a save over it is refused", async () => {
    put(t.knowledgeDir(), "windows.md", "one\r\ntwo\r\n");
    const f = await t.engine.spaceFiles.file(t.space, "shared/windows.md");
    expect(f).toMatchObject({
      content: { kind: "text", text: "one\r\ntwo\r\n" },
      editable: false,
      version: null,
      readOnlyReason: "line_endings",
    });
    const err = await t.engine.spaceFiles.write(t.space, "shared/windows.md", "one\ntwo\n", sha("one\r\ntwo\r\n")).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "invalid", detail: { reason: "line_endings" } });
    expect(readFileSync(path.join(t.knowledgeDir(), "windows.md"), "utf8")).toBe("one\r\ntwo\r\n");
  });

  it("a save from a stale version is a conflict, and nothing is overwritten", async () => {
    put(t.knowledgeDir(), "race.md", "mine\n");
    const f = await t.engine.spaceFiles.file(t.space, "shared/race.md");
    put(t.knowledgeDir(), "race.md", "an agent wrote this\n");
    const err = await t.engine.spaceFiles.write(t.space, "shared/race.md", "owner's\n", f.version!).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "conflict", detail: { reason: "conflict" } });
    expect(readFileSync(path.join(t.knowledgeDir(), "race.md"), "utf8")).toBe("an agent wrote this\n");
  });

  it("never makes a file, and never saves over a root, a folder, a link or a dotfile", async () => {
    const v = sha("x");
    expect(await refused(t.engine.spaceFiles.write(t.space, "shared/new.md", "x", v))).toBe("not_found");
    expect(existsSync(path.join(t.knowledgeDir(), "new.md"))).toBe(false);
    expect(await refused(t.engine.spaceFiles.write(t.space, "shared", "x", v))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.write(t.space, `${liveSlug}/notes`, "x", v))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.write(t.space, `${liveSlug}/escape`, "x", v))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.write(t.space, `${liveSlug}/.env`, "x", sha("TOKEN=abc")))).toBe("invalid");
    expect(readFileSync(path.join(t.memoryDir({ slug: liveSlug }), ".env"), "utf8")).toBe("TOKEN=abc");
  });

  it("deletes a file and a folder inside a root, never a root, a link or a dotfile", async () => {
    put(t.knowledgeDir(), "old/deep/a.md", "a");
    put(t.knowledgeDir(), "gone.md", "g");
    expect(await t.engine.spaceFiles.remove(t.space, "shared/gone.md")).toEqual({ path: "shared/gone.md", kind: "file" });
    expect(await t.engine.spaceFiles.remove(t.space, "shared/old")).toEqual({ path: "shared/old", kind: "folder" });
    expect(existsSync(path.join(t.knowledgeDir(), "old"))).toBe(false);
    expect(await refused(t.engine.spaceFiles.remove(t.space, "shared/old"))).toBe("not_found");
    const root = await t.engine.spaceFiles.remove(t.space, "shared").catch((e: unknown) => e);
    expect(root).toMatchObject({ code: "invalid", detail: { reason: "is_root" } });
    expect(await refused(t.engine.spaceFiles.remove(t.space, liveSlug))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.remove(t.space, `${liveSlug}/escape`))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.remove(t.space, `${liveSlug}/.env`))).toBe("invalid");
    expect(existsSync(t.dataDir)).toBe(true);
    expect(existsSync(path.join(t.memoryDir({ slug: liveSlug }), ".env"))).toBe(true);
  });

  it("a delete answers the path as given, even when it looks like a secret", async () => {
    // A name the redactor would mask: the answer still names what went.
    put(t.knowledgeDir(), `${SECRET}.md`, "x");
    expect(await t.engine.spaceFiles.remove(t.space, `shared/${SECRET}.md`)).toEqual({ path: `shared/${SECRET}.md`, kind: "file" });
    expect(existsSync(path.join(t.knowledgeDir(), `${SECRET}.md`))).toBe(false);
  });

  it("refuses to delete a folder holding a dotfile or a link, and leaves it whole", async () => {
    put(t.knowledgeDir(), "kept/a.md", "a");
    put(t.knowledgeDir(), "kept/.secret", "s");
    put(t.knowledgeDir(), "linked/a.md", "a");
    symlinkSync(t.dataDir, path.join(t.knowledgeDir(), "linked", "out"));
    for (const p of ["shared/kept", "shared/linked"]) {
      const err = await t.engine.spaceFiles.remove(t.space, p).catch((e: unknown) => e);
      expect(err, p).toMatchObject({ code: "invalid", detail: { reason: "has_hidden" } });
    }
    expect(existsSync(path.join(t.knowledgeDir(), "kept", ".secret"))).toBe(true);
    expect(existsSync(path.join(t.knowledgeDir(), "linked", "a.md"))).toBe(true);
  });

  it.each([
    ["..", "../agent-home"],
    ["dotdot after handle", "shared/../agent-home/secret.txt"],
    ["traversal as handle", "../agent-home/secret.txt"],
    ["the git folder", ".git/config"],
    ["a git path under a root", "shared/.git/config"],
    ["a dotfile", "LIVE/.env"],
    ["a dot folder", "LIVE/.hidden/x.md"],
    ["absolute", "/etc/passwd"],
    ["backslash", "shared\\x"],
    ["a harness home name", "agent-home/secret.txt"],
    ["runs", "runs"],
    ["db", "db"],
    ["pages", "pages"],
    ["empty", ""],
  ])("refuses %s", async (_n, p) => {
    const q = p.replace("LIVE", liveSlug);
    const tree = await refused(t.engine.spaceFiles.tree(t.space, q));
    const file = await refused(t.engine.spaceFiles.file(t.space, q));
    expect(["invalid", "not_found"]).toContain(tree);
    expect(["invalid", "not_found"]).toContain(file);
  });

  it("does not list or follow a link inside memory", async () => {
    const tree = await t.engine.spaceFiles.tree(t.space, liveSlug);
    expect(tree.entries.map((e) => e.name)).not.toContain("escape");
    expect(await refused(t.engine.spaceFiles.file(t.space, `${liveSlug}/escape/agent-home/secret.txt`))).toBeDefined();
    expect(await refused(t.engine.spaceFiles.tree(t.space, `${liveSlug}/escape`))).toBeDefined();
    expect(await refused(t.engine.spaceFiles.tree(t.space, "linked-root"))).toBe("not_found");
  });

  it("does not list dotfiles, .env or .git", async () => {
    const tree = await t.engine.spaceFiles.tree(t.space, liveSlug);
    const names = tree.entries.map((e) => e.name);
    expect(names).not.toContain(".env");
    expect(names).not.toContain(".hidden");
    expect(await refused(t.engine.spaceFiles.file(t.space, `${liveSlug}/.env`))).toBeDefined();
  });

  it("answers not_found for an agent slug that is not in this space, and for an unknown handle", async () => {
    expect(await refused(t.engine.spaceFiles.tree(t.space, otherSlug))).toBe("not_found");
    expect(await refused(t.engine.spaceFiles.file(t.space, `${otherSlug}/MEMORY.md`))).toBe("not_found");
    // The gone agent's slug is no handle any more, and the old former-<hex> handles are not paths.
    expect(await refused(t.engine.spaceFiles.tree(t.space, goneSlug))).toBe("not_found");
    expect(await refused(t.engine.spaceFiles.tree(t.space, "former-000000000000"))).toBe("not_found");
  });

  it("refuses a root as a file and a file as a folder", async () => {
    expect(await refused(t.engine.spaceFiles.file(t.space, "shared"))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.tree(t.space, "shared/INDEX.md"))).toBe("invalid");
  });

  describe("an agent's MEMORY.md past what loads into a conversation", () => {
    const lines = (n: number, width = 10) =>
      Array.from({ length: n }, (_, i) => `${String(i + 1).padStart(width - 1, "0")}\n`).join("");
    let dir: string;
    let slug: string;
    beforeAll(async () => {
      const a = await t.agent({ name: "Cut Agent" });
      slug = a.slug;
      dir = t.memoryDir(a);
    });

    it("says it is cut by lines, with the lines that load and the whole file's", async () => {
      put(dir, "MEMORY.md", lines(620));
      const f = await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`);
      expect(f.memoryCut).toEqual({
        maxLines: 500,
        maxBytes: 70 * 1024,
        by: "lines",
        loadedLines: 500,
        totalLines: 620,
        totalBytes: 6200,
      });
      // Still a plain editable file.
      expect(f.editable).toBe(true);
    });

    it("says it is cut by bytes when long lines reach 70 KB first", async () => {
      // 100 lines of 1000 bytes: 71 whole lines fit in 70 KB (71,680 bytes).
      put(dir, "MEMORY.md", lines(100, 1000));
      const f = await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`);
      expect(f.memoryCut).toMatchObject({ by: "bytes", loadedLines: 71, totalLines: 100, totalBytes: 100_000 });
    });

    it("still says so for a file too large to show, with its size", async () => {
      put(dir, "MEMORY.md", lines(30_000));
      const f = await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`);
      expect(f.content.kind).toBe("too_large");
      expect(f.memoryCut).toMatchObject({ by: "lines", loadedLines: 500, totalLines: null, totalBytes: 300_000 });
    });

    it("counts no whole line for one line longer than 70 KB", async () => {
      put(dir, "MEMORY.md", "x".repeat(80 * 1024));
      const f = await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`);
      expect(f.memoryCut).toMatchObject({ by: "bytes", loadedLines: 0, totalLines: 1, totalBytes: 80 * 1024 });
    });

    it("works from the bytes on disk, not the text decoded from them", async () => {
      // 100 lines of 400 bytes that are not UTF-8: 40 KB on disk, loads whole. Decoded and encoded
      // again, each byte would be three (U+FFFD), past 70 KB.
      const bad = Buffer.concat(Array.from({ length: 100 }, () => Buffer.concat([Buffer.alloc(399, 0xff), Buffer.from("\n")])));
      put(dir, "MEMORY.md", bad);
      expect(await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`)).not.toHaveProperty("memoryCut");
      // Past the cap on disk: the cut is counted in those bytes.
      put(dir, "MEMORY.md", Buffer.concat([bad, bad]));
      const f = await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`);
      expect(f.memoryCut).toMatchObject({ by: "bytes", loadedLines: 179, totalLines: 200, totalBytes: 80_000 });
    });

    it("has none for a file that loads whole, exactly at the cap", async () => {
      put(dir, "MEMORY.md", lines(500));
      const f = await t.engine.spaceFiles.file(t.space, `${slug}/MEMORY.md`);
      expect(f).not.toHaveProperty("memoryCut");
    });

    it("has none for a shared or a nested MEMORY.md, or another long file", async () => {
      put(t.knowledgeDir(), "MEMORY.md", lines(620));
      put(dir, "notes/MEMORY.md", lines(620));
      put(dir, "long.md", lines(620));
      for (const p of ["shared/MEMORY.md", `${slug}/notes/MEMORY.md`, `${slug}/long.md`]) {
        expect(await t.engine.spaceFiles.file(t.space, p)).not.toHaveProperty("memoryCut");
      }
    });
  });
});
