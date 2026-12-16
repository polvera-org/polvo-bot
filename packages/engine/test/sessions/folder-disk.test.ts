// The Folders tab's live disk reads (docs/plans/folders-tab.plan.mdx, "Live disk"): the source
// switch, the tree with git marks and the rollup, files (working copy, deleted from HEAD), masked
// secrets, the short status cache, and the refusals. A path folder is a real temp git repo.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import { createWorkspace } from "@polvo/db";

import { FOLDER_RAW_MAX_BYTES } from "../../src/sessions/actions/folder-files.js";
import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
    cwd,
    stdio: "pipe",
  })
    .toString()
    .trim();

const SECRET = "planted-secret-value-7f3a9c1e";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n", "latin1");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

describe.skipIf(!reachable)("folder disk", () => {
  let db: TestDb;
  let t: TestEngine;
  let o: TestEngine;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()], secrets: [SECRET] });
    o = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
  });
  afterAll(async () => {
    await t?.dispose();
    await o?.dispose();
    await db?.cleanup();
  });

  const put = (src: string, files: Record<string, string | Buffer>) => {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
      writeFileSync(path.join(src, name), body);
    }
  };
  const commit = (src: string, files: Record<string, string | Buffer>) => {
    put(src, files);
    git(src, "add", "-A");
    git(src, "commit", "-q", "-m", "more");
  };
  const at = (ws: { sourcePath: string | null }) => ({ sourcePath: ws.sourcePath });

  it("source disk with a git summary", async () => {
    const ws = await t.workspace();
    put(ws.sourcePath!, { "new.txt": "n" });
    const s = await t.engine.sessions.folderSource(t.space, ws.id, at(ws));
    expect(s).toMatchObject({ workspaceId: ws.id, source: "disk", reason: null });
    expect(s.git).toMatchObject({ branch: "main", untracked: 1, changed: 0, partial: false });
    expect(JSON.stringify(s)).not.toContain(ws.sourcePath!);
  });

  it("a clone folder is the copy, with its reason", async () => {
    const row = await createWorkspace(t.space, {
      name: "cl",
      sourceKind: "clone",
      cloneUrl: "https://example.invalid/x.git",
      baseBranch: "main",
    });
    const s = await t.engine.sessions.folderSource(t.space, row.id);
    expect(s).toMatchObject({ source: "copy", git: null, reason: "This folder comes from a git address." });
    await expect(t.engine.sessions.diskTree(t.space, row.id, "")).rejects.toMatchObject({
      code: "conflict",
      detail: { reason: "not_on_disk" },
    });
    await expect(t.engine.sessions.diskFile(t.space, row.id, "a")).rejects.toMatchObject({
      detail: { reason: "not_on_disk" },
    });
  });

  it("a path moved away is the copy with a reason and no path", async () => {
    const ws = await t.workspace();
    const away = `${ws.sourcePath!}-away`;
    renameSync(ws.sourcePath!, away);
    try {
      const s = await t.engine.sessions.folderSource(t.space, ws.id, at(ws));
      expect(s).toMatchObject({ source: "copy", reason: "polvo can't open this folder on disk right now." });
      expect(JSON.stringify(s)).not.toContain(ws.sourcePath!);
      await expect(t.engine.sessions.diskTree(t.space, ws.id, "", at(ws))).rejects.toMatchObject({
        detail: { reason: "not_on_disk" },
      });
    } finally {
      renameSync(away, ws.sourcePath!);
    }
  });

  it("tree: statuses by path, rollup, ignored, deleted files listed with onDisk false", async () => {
    const ws = await t.workspace();
    const src = ws.sourcePath!;
    commit(src, { "src/a.txt": "a", "src/b.txt": "b", "src/deep/c.txt": "c", ".gitignore": "out.log\n", "gone.txt": "g" });
    put(src, { "src/a.txt": "changed", "src/new.txt": "n", "out.log": "x" });
    rmSync(path.join(src, "gone.txt"));
    const root = await t.engine.sessions.diskTree(t.space, ws.id, "", { ...at(ws), refresh: true });
    const by = Object.fromEntries(root.entries.map((e) => [e.name, e]));
    expect(by["src"]).toMatchObject({ kind: "folder", changesInside: 2, status: null, onDisk: true });
    expect(by["gone.txt"]).toMatchObject({ status: "deleted", onDisk: false, kind: "file" });
    expect(by["out.log"]).toMatchObject({ status: "ignored" });
    expect(by[".git"]).toBeUndefined();
    expect(root.git).toMatchObject({ branch: "main" });
    const sub = await t.engine.sessions.diskTree(t.space, ws.id, "src", at(ws));
    const s = Object.fromEntries(sub.entries.map((e) => [e.name, e.status]));
    expect(s).toMatchObject({ "a.txt": "modified", "new.txt": "untracked", "b.txt": null });
    expect(JSON.stringify([root, sub])).not.toContain(src);
  });

  it("file: working copy, deleted from HEAD, planted secret masked, hidden", async () => {
    const ws = await t.workspace();
    const src = ws.sourcePath!;
    commit(src, { "keep.txt": "old\n", "del.txt": "was here\n", "a.png": PNG });
    put(src, {
      "keep.txt": `new ${SECRET}\n`,
      ".env": `K=${SECRET}\n`,
      "doc.pdf": PDF,
      "page.html": `<p>${SECRET}</p>\n<script>1</script>\n`,
      "big.pdf": Buffer.concat([PDF, Buffer.alloc(FOLDER_RAW_MAX_BYTES)]),
    });
    rmSync(path.join(src, "del.txt"));
    const f = (p: string) => t.engine.sessions.diskFile(t.space, ws.id, p, { ...at(ws), refresh: true });
    const keep = await f("keep.txt");
    expect(keep).toMatchObject({ status: "modified", fromHead: false, content: { kind: "text" } });
    expect(JSON.stringify(keep)).not.toContain(SECRET);
    expect(await f("del.txt")).toMatchObject({
      status: "deleted",
      fromHead: true,
      content: { kind: "text", text: "was here\n" },
    });
    expect((await f(".env")).content).toEqual({ kind: "hidden" });
    expect((await f("a.png")).content).toEqual({ kind: "image", mime: "image/png" });
    const img = await t.engine.sessions.diskRaw(t.space, ws.id, "a.png", at(ws));
    expect(img).toMatchObject({ mime: "image/png", bytes: PNG.length });
    expect(await t.engine.sessions.diskRaw(t.space, ws.id, "keep.txt", at(ws))).toBeNull();
    expect((await f("doc.pdf")).content).toEqual({ kind: "pdf" });
    const pdf = await t.engine.sessions.diskRaw(t.space, ws.id, "doc.pdf", at(ws));
    expect(pdf).toMatchObject({ kind: "pdf", mime: "application/pdf", bytes: PDF.length });
    expect(pdf!.data.equals(PDF)).toBe(true);
    expect((await f("big.pdf")).content).toMatchObject({ kind: "too_large" });
    expect(await t.engine.sessions.diskRaw(t.space, ws.id, "big.pdf", at(ws))).toBeNull();
    const html = await t.engine.sessions.diskRaw(t.space, ws.id, "page.html", at(ws));
    expect(html).toMatchObject({ kind: "html", mime: "text/html; charset=utf-8" });
    expect((await f("page.html")).content).toEqual({ kind: "text", text: html!.data.toString("utf8") });
    expect(html!.data.toString("utf8")).not.toContain(SECRET);
    expect(html!.data.toString("utf8")).toContain("<script>1</script>");
    expect(await t.engine.sessions.diskRaw(t.space, ws.id, ".env", at(ws))).toBeNull();
    await expect(f("nope.txt")).rejects.toMatchObject({ code: "not_found" });
    await expect(f("../x")).rejects.toMatchObject({ code: "invalid", detail: { reason: "not_allowed" } });
    await expect(f(".git/config")).rejects.toMatchObject({ code: "invalid" });
  });

  it("status is cached for 3 s; refresh runs it again", async () => {
    const ws = await t.workspace();
    const src = ws.sourcePath!;
    const first = await t.engine.sessions.folderSource(t.space, ws.id, { ...at(ws), refresh: true });
    expect(first.git!.untracked).toBe(0);
    put(src, { "late.txt": "x" });
    expect((await t.engine.sessions.folderSource(t.space, ws.id, at(ws))).git!.untracked).toBe(0);
    // Right after a status a refresh is not run again; a little later it is.
    expect((await t.engine.sessions.folderSource(t.space, ws.id, { ...at(ws), refresh: true })).git!.untracked).toBe(0);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await t.engine.sessions.folderSource(t.space, ws.id, { ...at(ws), refresh: true })).git!.untracked).toBe(1);
  });

  it("many refreshes at once share one status", async () => {
    const ws = await t.workspace();
    const all = await Promise.all(
      Array.from({ length: 20 }, () => t.engine.sessions.folderSource(t.space, ws.id, { ...at(ws), refresh: true })),
    );
    expect(new Set(all.map((s) => s.checkedAt)).size).toBe(1);
  });

  it("changesInside counts every change below each folder of the level", async () => {
    const ws = await t.workspace();
    const src = ws.sourcePath!;
    put(src, { "a/x.txt": "1", "a/b/y.txt": "2", "a/b/c/z.txt": "3", "d/w.txt": "4", "top.txt": "5" });
    const root = await t.engine.sessions.diskTree(t.space, ws.id, "", { ...at(ws), refresh: true });
    const by = Object.fromEntries(root.entries.map((e) => [e.name, e.changesInside]));
    expect(by).toMatchObject({ a: 3, d: 1, "top.txt": 0 });
    const a = await t.engine.sessions.diskTree(t.space, ws.id, "a", at(ws));
    expect(Object.fromEntries(a.entries.map((e) => [e.name, e.changesInside]))).toMatchObject({ b: 2, "x.txt": 0 });
  });

  it("another space gets not_found on every call", async () => {
    const mine = await t.workspace();
    for (const call of [
      () => o.engine.sessions.folderSource(o.space, mine.id, at(mine)),
      () => o.engine.sessions.diskTree(o.space, mine.id, "", at(mine)),
      () => o.engine.sessions.diskFile(o.space, mine.id, "README.md", at(mine)),
      () => o.engine.sessions.diskRaw(o.space, mine.id, "README.md", at(mine)),
    ])
      await expect(call()).rejects.toMatchObject({ code: "not_found" });
  });
});
