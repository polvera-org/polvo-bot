// GET /api/workspaces/:id/source, /disk/tree, /disk/file, /disk/raw (docs/plans/folders-tab.plan.mdx,
// "Live disk"): read-only, space-scoped; secrets, links and special files are never read; no host
// path in any body.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { addMember, createWorkspace, setWorkspaceArchived, setWorkspaceStatus } from "@polvo/db";
import {
  folderDiskFileSchema,
  folderDiskTreeSchema,
  folderSourceSchema,
  spaceSchema,
  workspaceSchema,
} from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const TOKEN = ["planted", "token", "value", "52d7a"].join("-");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n", "latin1");
const PAGE = "<!doctype html><p id=x>hi</p><script>document.getElementById('x').textContent = 'ran'</script>\n";

describe.skipIf(!reachable)("folder disk", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let source: string;
  let origin: string;
  let id: string;
  let userId: string;
  const call = (url: string, o: { space?: string; cookie?: string } = {}) =>
    w.call("GET", url, { cookie: "cookie" in o ? o.cookie! : cookie, space: o.space ?? space });
  const q = (p: string) => encodeURIComponent(p);
  const folder = async (src: string, name: string) =>
    workspaceSchema.parse(
      (await w.call("POST", "/api/workspaces", { cookie, space, body: { name, source: { kind: "path", path: src } } })).json(),
    );
  const noPaths = (body: string) => {
    for (const bad of [w.dataDir, source, origin, os.homedir()]) expect(body).not.toContain(bad);
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
    source = w.gitRepo();
    origin = `${source}-origin.git`;
    mkdirSync(path.join(source, "docs"), { recursive: true });
    mkdirSync(path.join(source, "sub"), { recursive: true });
    writeFileSync(path.join(source, "docs", "guide.md"), "# Guide\n");
    writeFileSync(path.join(source, "docs", "gone.md"), "was here\n");
    writeFileSync(path.join(source, "sub", "x.txt"), "x");
    writeFileSync(path.join(source, "pic.png"), PNG);
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "files");
    // A bare origin the branch tracks, then one local commit ahead of it.
    git(source, "clone", "-q", "--bare", source, origin);
    git(source, "remote", "add", "origin", origin);
    git(source, "fetch", "-q", "origin");
    git(source, "branch", "--set-upstream-to=origin/main", "main");
    writeFileSync(path.join(source, "ahead.txt"), "a");
    git(source, "add", "ahead.txt");
    git(source, "commit", "-q", "-m", "ahead");
    // Uncommitted work and planted traps.
    writeFileSync(path.join(source, "docs", "guide.md"), "# Guide, edited\n");
    rmSync(path.join(source, "docs", "gone.md"));
    writeFileSync(path.join(source, "fresh.txt"), "new");
    writeFileSync(path.join(source, ".env"), `API_KEY=${TOKEN}\n`);
    writeFileSync(path.join(source, "evil.png"), "<html><script>alert(1)</script></html>");
    writeFileSync(path.join(source, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
    writeFileSync(path.join(source, "doc.pdf"), PDF);
    writeFileSync(path.join(source, "page.htm"), PAGE);
    writeFileSync(path.join(source, ".env.html"), `<p>${TOKEN}</p>`);
    symlinkSync("/etc", path.join(source, "etc-link"));
    symlinkSync("/etc/passwd", path.join(source, "passwd-link"));
    execFileSync("mkfifo", [path.join(source, "pipe")]);
    id = (await folder(source, "Disk")).id;
  });
  afterAll(async () => {
    await w?.close();
  });

  const URLS = (i: string) => [
    `/api/workspaces/${i}/source`,
    `/api/workspaces/${i}/disk/tree`,
    `/api/workspaces/${i}/disk/file?path=pic.png`,
    `/api/workspaces/${i}/disk/raw?path=pic.png`,
  ];

  it("signed out is 401", async () => {
    for (const u of URLS(id)) expect((await call(u, { cookie: "" })).statusCode).toBe(401);
  });

  it("another space gets 404 on every route, also over ?space=", async () => {
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Elsewhere" } });
    const other = spaceSchema.parse(created.json()).id;
    for (const u of URLS(id)) expect((await call(u, { space: other })).statusCode).toBe(404);
    expect((await w.call("GET", `/api/workspaces/${id}/disk/raw?path=pic.png&space=${other}`, { cookie })).statusCode).toBe(404);
  });

  it("/source is disk with the branch, upstream and one commit ahead", async () => {
    const r = await call(`/api/workspaces/${id}/source`);
    expect(r.statusCode).toBe(200);
    const s = folderSourceSchema.parse(r.json());
    expect(s).toMatchObject({ source: "disk", reason: null });
    expect(s.git).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 1, behind: 0 });
    expect(s.git!.changed).toBeGreaterThanOrEqual(2);
    expect(s.git!.untracked).toBeGreaterThanOrEqual(1);
    noPaths(r.body);
    expect((await call(`/api/workspaces/${id}/source?refresh=1`)).statusCode).toBe(200);
    expect((await call(`/api/workspaces/${id}/source?refresh=yes`)).statusCode).toBe(400);
    expect((await call(`/api/workspaces/${id}/disk/tree?refresh=yes`)).statusCode).toBe(400);
  });

  it("a clone folder is the copy and disk calls are 409 not_on_disk", async () => {
    const row = await createWorkspace(await w.spaceRef(space), {
      name: "Cloned",
      sourceKind: "clone",
      cloneUrl: "https://example.invalid/x.git",
      baseBranch: "main",
    });
    const s = folderSourceSchema.parse((await call(`/api/workspaces/${row.id}/source`)).json());
    expect(s).toMatchObject({ source: "copy", git: null, reason: "This folder comes from a git address." });
    for (const k of ["tree", "file?path=a.txt", "raw?path=a.png"]) {
      const r = await call(`/api/workspaces/${row.id}/disk/${k}`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: { details: { reason: "not_on_disk" } } });
    }
  });

  it.each([
    ["dot-dot", "../x"],
    ["encoded dot-dot", "%2e%2e/x"],
    ["absolute", "/etc/passwd"],
    ["backslash", "a\\b"],
    ["leading dash", "-x"],
    ["empty segment", "a//b"],
    ["dot segment", "./a"],
    ["NUL", "a\0b"],
    ["too long", "a".repeat(4097)],
    [".git", ".git"],
    [".git deep", "docs/.git/config"],
  ])("refuses %s with 400", async (_n, p) => {
    const enc = p.startsWith("%") ? p : q(p);
    for (const k of ["tree", "file", "raw"]) {
      const r = await call(`/api/workspaces/${id}/disk/${k}?path=${enc}`);
      expect(r.statusCode).toBe(400);
    }
  });

  it("lists the root with marks; .git and secrets' values are absent; links and FIFOs are typed", async () => {
    const r = await call(`/api/workspaces/${id}/disk/tree`);
    expect(r.statusCode).toBe(200);
    const t = folderDiskTreeSchema.parse(r.json());
    const by = Object.fromEntries(t.entries.map((e) => [e.name, e]));
    expect(by[".git"]).toBeUndefined();
    expect(by["docs"]).toMatchObject({ kind: "folder", changesInside: 2 });
    expect(by["fresh.txt"]).toMatchObject({ status: "untracked" });
    expect(by["etc-link"]).toMatchObject({ kind: "link" });
    expect(by["passwd-link"]).toMatchObject({ kind: "link" });
    expect(by["pipe"]).toMatchObject({ kind: "other" });
    expect(by[".env"]).toMatchObject({ sensitive: true });
    expect(t.git).toMatchObject({ ahead: 1 });
    expect(r.body).not.toContain(TOKEN);
    noPaths(r.body);
    const docs = folderDiskTreeSchema.parse((await call(`/api/workspaces/${id}/disk/tree?path=docs`)).json());
    expect(Object.fromEntries(docs.entries.map((e) => [e.name, [e.status, e.onDisk]]))).toEqual({
      "guide.md": ["modified", true],
      "gone.md": ["deleted", false],
    });
    expect((await call(`/api/workspaces/${id}/disk/tree?path=docs/guide.md`)).statusCode).toBe(409);
    expect((await call(`/api/workspaces/${id}/disk/tree?path=nope`)).statusCode).toBe(404);
    // A symlinked subfolder is never listed into.
    expect((await call(`/api/workspaces/${id}/disk/tree?path=etc-link`)).statusCode).toBe(400);
    expect((await call(`/api/workspaces/${id}/disk/tree?path=${q("etc-link/passwd")}`)).statusCode).toBe(400);
  });

  it("files: working copy, HEAD for a deleted one, links and FIFOs never read, .env hidden", async () => {
    const f = async (p: string) => {
      const r = await call(`/api/workspaces/${id}/disk/file?path=${q(p)}`);
      expect(r.statusCode).toBe(200);
      noPaths(r.body);
      expect(r.body).not.toContain(TOKEN);
      return folderDiskFileSchema.parse(r.json());
    };
    expect(await f("docs/guide.md")).toMatchObject({
      status: "modified",
      fromHead: false,
      content: { kind: "text", text: "# Guide, edited\n" },
    });
    expect(await f("docs/gone.md")).toMatchObject({
      status: "deleted",
      fromHead: true,
      content: { kind: "text", text: "was here\n" },
    });
    expect((await f(".env")).content).toEqual({ kind: "hidden" });
    expect((await f("passwd-link")).content).toEqual({ kind: "link" });
    // A FIFO answers (it is never opened, so nothing hangs).
    expect((await f("pipe")).content.kind).toBe("binary");
    expect((await f("pic.png")).content).toEqual({ kind: "image", mime: "image/png" });
    expect((await f("evil.png")).content.kind).toBe("text");
    expect((await f("logo.svg")).content.kind).toBe("text");
    expect((await call(`/api/workspaces/${id}/disk/file?path=docs`)).statusCode).toBe(409);
    expect((await call(`/api/workspaces/${id}/disk/file?path=nope.txt`)).statusCode).toBe(404);
    expect((await call(`/api/workspaces/${id}/disk/file?path=${q("etc-link/passwd")}`)).statusCode).toBe(400);
    expect((await call(`/api/workspaces/${id}/disk/file?path=`)).statusCode).toBe(400);
  });

  it("/disk/raw serves a png with its safety headers and 404s everything else", async () => {
    const r = await call(`/api/workspaces/${id}/disk/raw?path=pic.png`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toContain("sandbox");
    expect(r.rawPayload.equals(PNG)).toBe(true);
    const again = await w.call("GET", `/api/workspaces/${id}/disk/raw?path=pic.png`, {
      cookie,
      space,
      headers: { "if-none-match": String(r.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    expect((await w.call("GET", `/api/workspaces/${id}/disk/raw?path=pic.png&space=${space}`, { cookie })).statusCode).toBe(200);
    for (const p of ["evil.png", "logo.svg", "docs/guide.md", ".env", "passwd-link", "pipe", "docs", "nope.png", ""])
      expect((await call(`/api/workspaces/${id}/disk/raw?path=${q(p)}`)).statusCode).toBe(404);
  });

  it("/disk/raw serves an .htm page under the sandbox policy and a PDF under the viewer policy", async () => {
    const html = await call(`/api/workspaces/${id}/disk/raw?path=page.htm`);
    expect(html.statusCode).toBe(200);
    expect(html.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(String(html.headers["content-security-policy"])).toMatch(/^sandbox allow-scripts; default-src 'none';/);
    expect(html.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(html.body).toBe(PAGE);
    const pdf = await w.call("GET", `/api/workspaces/${id}/disk/raw?path=doc.pdf&space=${space}`, { cookie });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(String(pdf.headers["content-security-policy"])).not.toContain("sandbox");
    expect(pdf.rawPayload.equals(PDF)).toBe(true);
    // A page under a sensitive name is never served, as its text is never shown.
    expect((await call(`/api/workspaces/${id}/disk/raw?path=.env.html`)).statusCode).toBe(404);
  });

  it("archived is 404; a folder moved away is the copy, then 409 not_on_disk, with no path", async () => {
    const ref = await w.spaceRef(space);
    const gone = await folder(w.gitRepo(), "Archived");
    await setWorkspaceArchived(ref, gone.id, true);
    for (const u of URLS(gone.id)) expect((await call(u)).statusCode).toBe(404);

    const repo = w.gitRepo();
    const moving = await folder(repo, "Moving");
    expect(folderSourceSchema.parse((await call(`/api/workspaces/${moving.id}/source`)).json()).source).toBe("disk");
    renameSync(repo, `${repo}-away`);
    const s = await call(`/api/workspaces/${moving.id}/source?refresh=1`);
    expect(folderSourceSchema.parse(s.json())).toMatchObject({
      source: "copy",
      reason: "polvo can't open this folder on disk right now.",
    });
    noPaths(s.body);
    expect(s.body).not.toContain(repo);
    for (const k of ["tree", "file?path=README.md"]) {
      const r = await call(`/api/workspaces/${moving.id}/disk/${k}`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: { details: { reason: "not_on_disk" } } });
      expect(r.body).not.toContain(repo);
    }
    expect((await call(`/api/workspaces/${moving.id}/disk/raw?path=a.png`)).statusCode).toBe(409);
  });

  it("a member cannot add a folder from this computer; the owner can", async () => {
    const dir = path.join(os.tmpdir(), `member-dir-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      const r = await w.call("POST", "/api/workspaces", {
        cookie,
        space,
        body: { name: "Member path", source: { kind: "path", path: dir } },
      });
      expect(r.statusCode).toBe(403);
      const listed = (await w.call("GET", "/api/workspaces", { cookie, space })).json<{ items: { name: string }[] }>();
      expect(listed.items.map((x) => x.name)).not.toContain("Member path");
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
    const ok = await w.call("POST", "/api/workspaces", {
      cookie,
      space,
      body: { name: "Owner path", source: { kind: "path", path: dir } },
    });
    expect(ok.statusCode).toBe(201);
  });

  it("a folder that is not ready is never read from disk", async () => {
    const dir = path.join(os.tmpdir(), `plain-dir-${Date.now()}`);
    mkdirSync(path.join(dir, "private"), { recursive: true });
    writeFileSync(path.join(dir, "private", "notes.txt"), "plain notes\n");
    const row = await createWorkspace(await w.spaceRef(space), {
      name: "Not ready",
      sourceKind: "path",
      sourcePath: dir,
      baseBranch: "main",
    });
    await setWorkspaceStatus(await w.spaceRef(space), row.id, "error");
    for (const k of ["tree?path=private", "file?path=private/notes.txt", "raw?path=private/notes.txt"]) {
      const r = await call(`/api/workspaces/${row.id}/disk/${k}`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: { details: { reason: "not_on_disk" } } });
      expect(r.body).not.toContain("plain notes");
    }
    expect(folderSourceSchema.parse((await call(`/api/workspaces/${row.id}/source`)).json()).source).toBe("copy");
  });

  it("the git folder is refused in every spelling", async () => {
    for (const p of [".git/config", ".GIT/config", ".Git/HEAD", "docs/.GIT/x", ".git./config"]) {
      expect((await call(`/api/workspaces/${id}/disk/file?path=${q(p)}`)).statusCode, p).toBe(400);
      expect((await call(`/api/workspaces/${id}/disk/tree?path=${q(p.slice(0, p.lastIndexOf("/")))}`)).statusCode, p).toBe(400);
    }
  });
});
