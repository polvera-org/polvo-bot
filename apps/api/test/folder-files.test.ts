// GET /api/workspaces/:id/tree, /file, /raw (docs/plans/folders-tab.plan.mdx): read-only and
// space-scoped; secrets, links and big or binary files are never sent; no host path in a body.
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { setWorkspaceArchived, setWorkspaceStatus } from "@polvo/db";
import { folderFileSchema, folderTreeSchema, spaceSchema, workspaceSchema } from "@polvo/shared";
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
const TOKEN = ["planted", "token", "value", "91c3e"].join("-");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n", "latin1");
const PAGE = "<!doctype html><title>t</title><p id=x>hi</p><script>document.getElementById('x').textContent = 'ran'</script>\n";

describe.skipIf(!reachable)("folder files", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let source: string;
  let id: string;
  const call = (url: string, o: { space?: string; cookie?: string } = {}) =>
    w.call("GET", url, { cookie: "cookie" in o ? o.cookie! : cookie, space: o.space ?? space });
  const q = (p: string) => encodeURIComponent(p);
  const folder = async (src: string, name: string) =>
    workspaceSchema.parse(
      (await w.call("POST", "/api/workspaces", { cookie, space, body: { name, source: { kind: "path", path: src } } })).json(),
    );

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    source = w.gitRepo();
    mkdirSync(path.join(source, "docs"), { recursive: true });
    mkdirSync(path.join(source, "config"), { recursive: true });
    mkdirSync(path.join(source, "site"), { recursive: true });
    writeFileSync(path.join(source, "docs", "guide.md"), "# Guide\n");
    writeFileSync(path.join(source, ".env"), `API_KEY=${TOKEN}\n`);
    writeFileSync(path.join(source, "config", "credentials.json"), `{"k":"${TOKEN}"}`);
    writeFileSync(path.join(source, "big.txt"), "x".repeat(2 * 1024 * 1024));
    writeFileSync(path.join(source, "blob.bin"), Buffer.from([1, 0, 2, 3]));
    writeFileSync(path.join(source, "pic.png"), PNG);
    writeFileSync(path.join(source, "doc.pdf"), PDF);
    writeFileSync(path.join(source, "fake.pdf"), "<html><script>alert(1)</script></html>");
    writeFileSync(path.join(source, "site", "page.html"), PAGE);
    writeFileSync(path.join(source, "nul.html"), Buffer.from([0x3c, 0x70, 0x3e, 0, 0x3c]));
    writeFileSync(path.join(source, "evil.png"), "<html><script>alert(1)</script></html>");
    writeFileSync(path.join(source, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
    symlinkSync("/etc/passwd", path.join(source, "passwd-link"));
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "files");
    id = (await folder(source, "Files")).id;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("signed out is 401", async () => {
    for (const k of ["tree", "file", "raw"])
      expect((await call(`/api/workspaces/${id}/${k}?path=pic.png`, { cookie: "" })).statusCode).toBe(401);
  });

  it("another space's member gets 404 for this folder, on all three routes", async () => {
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Elsewhere" } });
    const other = spaceSchema.parse(created.json()).id;
    for (const k of ["tree", "file", "raw"]) {
      const r = await call(`/api/workspaces/${id}/${k}?path=pic.png`, { space: other });
      expect(r.statusCode).toBe(404);
    }
    // A picture over `?space=` is no way round it.
    expect((await w.call("GET", `/api/workspaces/${id}/raw?path=pic.png&space=${other}`, { cookie })).statusCode).toBe(404);
    // A stranger who is in no space at all.
    const stranger = await w.setup({ email: "stranger@test.invalid" }).catch(() => null);
    if (stranger) expect((await call(`/api/workspaces/${id}/tree`, { cookie: stranger.cookie })).statusCode).toBe(403);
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
  ])("refuses %s with 400 not_allowed", async (_n, p) => {
    for (const k of ["tree", "file"]) {
      const raw = p.startsWith("%") ? p : q(p);
      const r = await call(`/api/workspaces/${id}/${k}?path=${raw}`);
      expect(r.statusCode).toBe(400);
    }
    const r = await call(`/api/workspaces/${id}/tree?path=${p.startsWith("%") ? p : q(p)}`);
    if (p.length <= 4096) expect(r.json()).toMatchObject({ error: { details: { reason: "not_allowed" } } });
  });

  it("lists the root and a subfolder", async () => {
    const root = await call(`/api/workspaces/${id}/tree`);
    expect(root.statusCode).toBe(200);
    const t = folderTreeSchema.parse(root.json());
    expect(t.entries[0]).toMatchObject({ name: "config", kind: "folder" });
    expect(t.entries.find((e) => e.name === "passwd-link")).toMatchObject({ kind: "link" });
    expect(t.entries.find((e) => e.name === ".env")).toMatchObject({ sensitive: true });
    expect(t.ref.branch).toBe("main");
    const sub = folderTreeSchema.parse((await call(`/api/workspaces/${id}/tree?path=docs`)).json());
    expect(sub.entries.map((e) => e.path)).toEqual(["docs/guide.md"]);
    expect((await call(`/api/workspaces/${id}/tree?path=docs/guide.md`)).statusCode).toBe(409);
    expect((await call(`/api/workspaces/${id}/tree?path=nope`)).statusCode).toBe(404);
  });

  it("reads text, and never sends a sensitive, linked, large or binary file's body", async () => {
    const f = async (p: string) => {
      const r = await call(`/api/workspaces/${id}/file?path=${q(p)}`);
      expect(r.statusCode).toBe(200);
      return { r, dto: folderFileSchema.parse(r.json()) };
    };
    expect((await f("docs/guide.md")).dto.content).toEqual({ kind: "text", text: "# Guide\n" });
    for (const p of [".env", "config/credentials.json"]) {
      const { r, dto } = await f(p);
      expect(dto.content).toEqual({ kind: "hidden" });
      expect(r.body).not.toContain(TOKEN);
    }
    expect((await f("passwd-link")).dto.content).toEqual({ kind: "link" });
    expect((await f("big.txt")).dto.content).toMatchObject({ kind: "too_large" });
    expect((await f("blob.bin")).dto.content).toEqual({ kind: "binary" });
    expect((await f("pic.png")).dto.content).toEqual({ kind: "image", mime: "image/png" });
    expect((await f("evil.png")).dto.content.kind).toBe("text");
    expect((await f("logo.svg")).dto.content.kind).toBe("text");
    expect((await call(`/api/workspaces/${id}/file?path=docs`)).statusCode).toBe(409);
    expect((await call(`/api/workspaces/${id}/file?path=nope.txt`)).statusCode).toBe(404);
    expect((await call(`/api/workspaces/${id}/file?path=`)).statusCode).toBe(400);
  });

  it("serves a png on /raw with its safety headers, and 404 for everything else", async () => {
    const r = await call(`/api/workspaces/${id}/raw?path=pic.png`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toContain("sandbox");
    expect(r.headers["cache-control"]).toBe("private, no-cache");
    expect(r.headers["content-length"]).toBe(String(PNG.length));
    expect(r.rawPayload.equals(PNG)).toBe(true);
    const again = await w.call("GET", `/api/workspaces/${id}/raw?path=pic.png`, {
      cookie,
      space,
      headers: { "if-none-match": String(r.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    for (const h of [`W/${r.headers.etag}`, `"other", ${r.headers.etag}`, "*"]) {
      const m = await w.call("GET", `/api/workspaces/${id}/raw?path=pic.png`, { cookie, space, headers: { "if-none-match": h } });
      expect(m.statusCode, h).toBe(304);
    }
    // Over `?space=` with no header, as an <img> sends it.
    expect((await w.call("GET", `/api/workspaces/${id}/raw?path=pic.png&space=${space}`, { cookie })).statusCode).toBe(200);
    for (const p of ["evil.png", "logo.svg", "docs/guide.md", ".env", "passwd-link", "docs", "nope.png", ""])
      expect((await call(`/api/workspaces/${id}/raw?path=${q(p)}`)).statusCode).toBe(404);
  });

  it("serves an .html page under the sandbox policy, a PDF under the viewer policy; a NUL page, a fake PDF and an SVG 404", async () => {
    const html = await call(`/api/workspaces/${id}/raw?path=${q("site/page.html")}`);
    expect(html.statusCode).toBe(200);
    expect(html.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(String(html.headers["content-security-policy"])).toMatch(/^sandbox allow-scripts; default-src 'none';/);
    expect(String(html.headers["content-security-policy"])).toContain("connect-src 'none'");
    expect(html.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(html.headers["x-content-type-options"]).toBe("nosniff");
    expect(html.body).toBe(PAGE);
    const again = await w.call("GET", `/api/workspaces/${id}/raw?path=${q("site/page.html")}`, {
      cookie,
      space,
      headers: { "if-none-match": String(html.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    expect(String(again.headers["content-security-policy"])).toMatch(/^sandbox allow-scripts;/);
    // As a frame or a tab loads it: `?space=` and the cookie, no header.
    expect((await w.call("GET", `/api/workspaces/${id}/raw?path=doc.pdf&space=${space}`, { cookie })).statusCode).toBe(200);
    const pdf = await call(`/api/workspaces/${id}/raw?path=doc.pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    expect(pdf.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(pdf.rawPayload.equals(PDF)).toBe(true);
    expect(pdf.headers["content-disposition"]).toBe("inline; filename*=UTF-8''doc.pdf");
    expect(folderFileSchema.parse((await call(`/api/workspaces/${id}/file?path=doc.pdf`)).json()).content).toEqual({ kind: "pdf" });
    for (const p of ["nul.html", "fake.pdf", "logo.svg"])
      expect((await call(`/api/workspaces/${id}/raw?path=${q(p)}`)).statusCode, p).toBe(404);
  });

  it("no body carries the data dir, the source path or a URL", async () => {
    for (const url of [
      `/api/workspaces/${id}/tree`,
      `/api/workspaces/${id}/tree?path=docs`,
      `/api/workspaces/${id}/file?path=docs/guide.md`,
      `/api/workspaces/${id}/file?path=.env`,
      `/api/workspaces/${id}/file?path=nope`,
      `/api/workspaces/${id}/tree?path=docs/guide.md`,
    ]) {
      const r = await call(url);
      expect(r.body).not.toContain(w.dataDir);
      expect(r.body).not.toContain(source);
      expect(r.body).not.toContain("://");
    }
  });

  it("archived is 404 and cloning is 409 not_ready", async () => {
    const ref = await w.spaceRef(space);
    const gone = await folder(w.gitRepo(), "Gone");
    await setWorkspaceArchived(ref, gone.id, true);
    for (const k of ["tree", "file", "raw"])
      expect((await call(`/api/workspaces/${gone.id}/${k}?path=README.md`)).statusCode).toBe(404);
    const cloning = await folder(w.gitRepo(), "Cloning");
    await setWorkspaceStatus(ref, cloning.id, "cloning");
    for (const k of ["tree", "file"]) {
      const r = await call(`/api/workspaces/${cloning.id}/${k}?path=README.md`);
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: { details: { reason: "not_ready" } } });
    }
  });
});
