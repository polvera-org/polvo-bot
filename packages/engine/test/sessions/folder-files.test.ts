// The Folders tab's reads (docs/plans/folders-tab.plan.mdx): tree, file and image of a folder's
// base branch in polvo's copy; secrets masked; another space's folder is not found.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import { setWorkspaceArchived, setWorkspaceStatus, updateWorkspace } from "@polvo/db";

import { FOLDER_RAW_MAX_BYTES, FOLDER_TEXT_MAX_BYTES } from "../../src/sessions/actions/folder-files.js";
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
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64),
]);

describe.skipIf(!reachable)("folder files", () => {
  let db: TestDb;
  let t: TestEngine;
  let o: TestEngine;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({
      space: await db.space(),
      harnesses: [createFakeHarness()],
      secrets: [SECRET],
    });
    o = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
  });
  afterAll(async () => {
    await t?.dispose();
    await o?.dispose();
    await db?.cleanup();
  });

  const plant = (src: string, files: Record<string, string | Buffer>) => {
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(src, name)), { recursive: true });
      writeFileSync(path.join(src, name), body);
    }
    git(src, "add", "-A");
    git(src, "commit", "-q", "-m", "more");
    return git(src, "rev-parse", "HEAD");
  };

  it("lists the root and a subfolder; ref matches the mirror's branch", async () => {
    const ws = await t.workspace();
    const head = plant(ws.sourcePath!, { "src/a.txt": "a", "src/b/c.txt": "c" });
    const root = await t.engine.sessions.folderTree(t.space, ws.id, "");
    expect(root.workspaceId).toBe(ws.id);
    expect(root.ref).toMatchObject({ branch: "main", sha: head, stale: null });
    expect(root.ref.fetchedAt).not.toBeNull();
    expect(root.entries.map((e: { kind: string; name: string }) => `${e.kind}:${e.name}`)).toEqual(["folder:src", "file:README.md"]);
    const sub = await t.engine.sessions.folderTree(t.space, ws.id, "src");
    expect(sub.entries.map((e: { path: string }) => e.path)).toEqual(["src/b", "src/a.txt"]);
    expect(JSON.stringify([root, sub])).not.toContain(ws.sourcePath!);
    await expect(t.engine.sessions.folderTree(t.space, ws.id, "../x")).rejects.toMatchObject({
      code: "invalid",
      detail: { reason: "not_allowed" },
    });
    await expect(t.engine.sessions.folderTree(t.space, ws.id, "README.md")).rejects.toMatchObject({
      code: "conflict",
      detail: { reason: "not_a_folder" },
    });
    await expect(t.engine.sessions.folderTree(t.space, ws.id, "nope")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("masks a planted space secret in text; hidden and empty files", async () => {
    const ws = await t.workspace();
    plant(ws.sourcePath!, { "README.md": `token ${SECRET} end\n`, ".env": `K=${SECRET}\n`, "empty.txt": "" });
    await t.engine.sessions.folderTree(t.space, ws.id, "");
    const f = await t.engine.sessions.folderFile(t.space, ws.id, "README.md");
    expect(f.content.kind).toBe("text");
    expect(JSON.stringify(f)).not.toContain(SECRET);
    const env = await t.engine.sessions.folderFile(t.space, ws.id, ".env");
    expect(env.content).toEqual({ kind: "hidden" });
    expect(JSON.stringify(env)).not.toContain(SECRET);
    const empty = await t.engine.sessions.folderFile(t.space, ws.id, "empty.txt");
    expect(empty).toMatchObject({ bytes: 0, content: { kind: "text", text: "" } });
    await expect(t.engine.sessions.folderFile(t.space, ws.id, "missing.txt")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("a png is an image; a 12 MB png is binary; a NUL file is binary; a big text is too_large", async () => {
    const ws = await t.workspace();
    plant(ws.sourcePath!, {
      "a.png": PNG,
      "big.png": Buffer.concat([PNG, Buffer.alloc(12 * 1024 * 1024)]),
      "x.bin": Buffer.from([1, 0, 2]),
      "big.txt": "x".repeat(2 * 1024 * 1024),
      "fake.png": "<html><script>1</script></html>",
    });
    await t.engine.sessions.folderTree(t.space, ws.id, "");
    const f = (p: string) => t.engine.sessions.folderFile(t.space, ws.id, p);
    expect((await f("a.png")).content).toEqual({ kind: "image", mime: "image/png" });
    expect((await f("big.png")).content).toEqual({ kind: "binary" });
    expect((await f("x.bin")).content).toEqual({ kind: "binary" });
    expect((await f("big.txt")).content).toMatchObject({ kind: "too_large" });
    expect((await f("fake.png")).content.kind).toBe("text");
    const img = await t.engine.sessions.folderRaw(t.space, ws.id, "a.png");
    expect(img).toMatchObject({ kind: "image", mime: "image/png", bytes: PNG.length });
    expect(img!.data.equals(PNG)).toBe(true);
    expect(await t.engine.sessions.folderRaw(t.space, ws.id, "big.png")).toBeNull();
    expect(await t.engine.sessions.folderRaw(t.space, ws.id, "fake.png")).toBeNull();
    expect(await t.engine.sessions.folderRaw(t.space, ws.id, "README.md")).toBeNull();
  });

  it("a pdf is a pdf served raw; one over the cap is too_large; a .pdf name alone is not one", async () => {
    const ws = await t.workspace();
    plant(ws.sourcePath!, {
      "doc.pdf": PDF,
      "big.pdf": Buffer.concat([PDF, Buffer.alloc(FOLDER_RAW_MAX_BYTES)]),
      "fake.pdf": "<html><script>1</script></html>",
    });
    await t.engine.sessions.folderTree(t.space, ws.id, "");
    const f = (p: string) => t.engine.sessions.folderFile(t.space, ws.id, p);
    expect((await f("doc.pdf")).content).toEqual({ kind: "pdf" });
    expect((await f("big.pdf")).content).toMatchObject({ kind: "too_large" });
    expect((await f("fake.pdf")).content.kind).toBe("text");
    const raw = await t.engine.sessions.folderRaw(t.space, ws.id, "doc.pdf");
    expect(raw).toMatchObject({ kind: "pdf", mime: "application/pdf", bytes: PDF.length });
    expect(raw!.data.equals(PDF)).toBe(true);
    expect(await t.engine.sessions.folderRaw(t.space, ws.id, "big.pdf")).toBeNull();
    expect(await t.engine.sessions.folderRaw(t.space, ws.id, "fake.pdf")).toBeNull();
  });

  it("an .html file is served raw as its redacted text; a NUL, a hidden path, an SVG or a big one is not", async () => {
    const ws = await t.workspace();
    const page = `<!doctype html><p id="x">${SECRET}</p><script>document.title = "ran";</script>\n`;
    plant(ws.sourcePath!, {
      "site/index.html": page,
      "Upper.HTM": "<p>hi</p>",
      "nul.html": Buffer.from([0x3c, 0x70, 0x3e, 0, 0x3c]),
      "pic.svg": "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>",
      "big.html": "x".repeat(FOLDER_TEXT_MAX_BYTES + 1),
      ".env.html": `K=${SECRET}`,
    });
    await t.engine.sessions.folderTree(t.space, ws.id, "");
    const raw = (p: string) => t.engine.sessions.folderRaw(t.space, ws.id, p);
    const html = await raw("site/index.html");
    expect(html).toMatchObject({ kind: "html", mime: "text/html; charset=utf-8" });
    const text = html!.data.toString("utf8");
    expect(text).toContain('<script>document.title = "ran";</script>');
    expect(text).not.toContain(SECRET);
    expect(html!.bytes).toBe(html!.data.length);
    expect((await t.engine.sessions.folderFile(t.space, ws.id, "site/index.html")).content).toEqual({ kind: "text", text });
    expect(await raw("Upper.HTM")).toMatchObject({ kind: "html" });
    for (const p of ["nul.html", "pic.svg", "big.html", ".env.html", "README.md"]) expect(await raw(p)).toBeNull();
  });

  it("a failed fetch answers from the copy with stale set, no path in it", async () => {
    const ws = await t.workspace();
    const away = `${ws.sourcePath!}-away`;
    renameSync(ws.sourcePath!, away);
    try {
      const r = await t.engine.sessions.folderTree(t.space, ws.id, "");
      expect(r.entries.length).toBeGreaterThan(0);
      expect(r.ref.stale).toEqual(expect.any(String));
      expect(JSON.stringify(r)).not.toContain(ws.sourcePath!);
    } finally {
      renameSync(away, ws.sourcePath!);
    }
  });

  it("a folder with no base branch answers the fixed not-a-git-folder words, not a crash", async () => {
    const ws = await t.workspace();
    await updateWorkspace(t.space, ws.id, { baseBranch: null });
    await expect(t.engine.sessions.folderTree(t.space, ws.id, "")).rejects.toMatchObject({
      code: "workspace_unavailable",
      message: "That folder is not a git repository.",
      detail: { reason: "not_git" },
    });
  });

  it("refuses archived, cloning, and a folder of another space", async () => {
    const cloning = await t.workspace();
    await setWorkspaceStatus(t.space, cloning.id, "cloning");
    for (const call of [
      () => t.engine.sessions.folderTree(t.space, cloning.id, ""),
      () => t.engine.sessions.folderFile(t.space, cloning.id, "README.md"),
      () => t.engine.sessions.folderRaw(t.space, cloning.id, "README.md"),
    ])
      await expect(call()).rejects.toMatchObject({
        code: "workspace_unavailable",
        detail: { reason: "not_ready" },
      });

    const gone = await t.workspace();
    await setWorkspaceArchived(t.space, gone.id, true);
    await expect(t.engine.sessions.folderTree(t.space, gone.id, "")).rejects.toMatchObject({
      code: "not_found",
    });

    // Another space's engine and space cannot reach this space's folder id.
    const mine = await t.workspace();
    await expect(o.engine.sessions.folderTree(o.space, mine.id, "")).rejects.toMatchObject({ code: "not_found" });
    await expect(o.engine.sessions.folderFile(o.space, mine.id, "README.md")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(o.engine.sessions.folderRaw(o.space, mine.id, "a.png")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
