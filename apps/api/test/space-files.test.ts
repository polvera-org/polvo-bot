// GET /api/space-files/roots, /tree, /file, PUT and DELETE /file (folders tab plan, "The space's own
// root"): shared knowledge and live agents' memory by handle; space-scoped; saves and deletes are
// the owner's; no uuid and no host path in any body.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { addMember, getSpace } from "@polvo/db";
import {
  spaceFilesDeleteSchema,
  spaceFilesFileSchema,
  spaceFilesRootsSchema,
  spaceFilesTreeSchema,
  spaceSchema,
} from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PAGE = "<!doctype html><p id=x>hi</p><script>document.getElementById('x').textContent = 'ran'</script>\n";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe.skipIf(!reachable)("space files routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let other: string;
  let memoryRoot: string;
  let slug: string;
  let goneSlug: string;
  let userId: string;
  const bodies: string[] = [];

  const call = (url: string, o: { space?: string; cookie?: string } = {}) =>
    w.call("GET", url, { cookie: "cookie" in o ? o.cookie! : cookie, space: o.space ?? space });
  const get = async (url: string, o: { space?: string } = {}) => {
    const r = await call(url, o);
    bodies.push(r.body);
    return r;
  };
  const q = (p: string) => encodeURIComponent(p);
  const put = (dir: string, rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  const agent = async (name: string) => {
    const r = await w.call("POST", "/api/agents", { cookie, space, body: { name, harness: "fake", model: "fake-1" } });
    expect(r.statusCode).toBe(201);
    return r.json<{ id: string; slug: string }>();
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
    const row = await getSpace(space);
    memoryRoot = path.join(w.dataDir, "memory", row!.schemaName.slice("space_".length));
    const live = await agent("Mnemo");
    const gone = await agent("Gone Agent");
    slug = live.slug;
    goneSlug = gone.slug;
    const mem = path.join(memoryRoot, slug);
    put(mem, "MEMORY.md", "# Mem\n");
    put(mem, "notes/a.md", "hello");
    put(mem, "site/page.html", PAGE);
    put(mem, ".env", "TOKEN=abc");
    put(mem, "big.md", "x".repeat(300 * 1024));
    symlinkSync(w.dataDir, path.join(mem, "escape"));
    put(path.join(memoryRoot, goneSlug), "MEMORY.md", "old");
    put(path.join(memoryRoot, "_shared"), "INDEX.md", "# shared");
    put(path.join(memoryRoot, "_shared"), ".hidden/x.md", "no");
    expect((await w.call("DELETE", `/api/agents/${gone.id}`, { cookie, space })).statusCode).toBeLessThan(300);
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Elsewhere" } });
    expect(created.statusCode).toBe(201);
    other = spaceSchema.parse(created.json()).id;
  });
  afterAll(async () => {
    // Every body read above: no uuid, no data dir, no home.
    for (const b of bodies) {
      expect(b).not.toMatch(UUID);
      for (const bad of [w.dataDir, memoryRoot, os.homedir()]) expect(b).not.toContain(bad);
    }
    await w?.close();
  });

  it("signed out is 401 on all three", async () => {
    for (const u of ["/api/space-files/roots", `/api/space-files/tree?path=shared`, `/api/space-files/file?path=shared/INDEX.md`]) {
      expect((await call(u, { cookie: "" })).statusCode).toBe(401);
    }
  });

  it("roots: shared, then live agents; a deleted agent's folder is not listed", async () => {
    const r = await get("/api/space-files/roots");
    expect(r.statusCode).toBe(200);
    const { roots } = spaceFilesRootsSchema.parse(r.json());
    expect(roots[0]).toMatchObject({ handle: "shared", kind: "shared", label: "Shared knowledge" });
    expect(roots.slice(1).every((x) => x.kind === "agent")).toBe(true);
    expect(roots.find((x) => x.handle === slug)).toMatchObject({ kind: "agent", label: "Mnemo" });
    expect(roots.map((x) => x.handle)).not.toContain(goneSlug);
    expect(r.body).not.toContain("Former agent");
    expect((await get(`/api/space-files/tree?path=${q(goneSlug)}`)).statusCode).toBe(404);
    expect(existsSync(path.join(memoryRoot, goneSlug, "MEMORY.md"))).toBe(true);
  });

  it("tree and file of shared and of an agent", async () => {
    const st = spaceFilesTreeSchema.parse((await get(`/api/space-files/tree?path=shared`)).json());
    expect(st.entries.map((e) => e.name)).toEqual(["INDEX.md"]);
    const sf = spaceFilesFileSchema.parse((await get(`/api/space-files/file?path=${q("shared/INDEX.md")}`)).json());
    expect(sf.content).toEqual({ kind: "text", text: "# shared" });

    const at = spaceFilesTreeSchema.parse((await get(`/api/space-files/tree?path=${q(slug)}`)).json());
    const names = at.entries.map((e) => e.name);
    expect(names).toEqual(expect.arrayContaining(["MEMORY.md", "notes", "big.md"]));
    expect(names).not.toContain(".env");
    expect(names).not.toContain("escape");
    const sub = spaceFilesTreeSchema.parse((await get(`/api/space-files/tree?path=${q(`${slug}/notes`)}`)).json());
    expect(sub.entries.map((e) => e.path)).toEqual([`${slug}/notes/a.md`]);
    const af = spaceFilesFileSchema.parse((await get(`/api/space-files/file?path=${q(`${slug}/notes/a.md`)}`)).json());
    expect(af.content).toEqual({ kind: "text", text: "hello" });
    expect(af.root).toMatchObject({ handle: slug, kind: "agent" });
  });

  it("an agent's MEMORY.md past what loads answers where it is cut; a short one has no cut", async () => {
    const file = `/api/space-files/file?path=${q(`${slug}/MEMORY.md`)}`;
    expect((await get(file)).json()).not.toHaveProperty("memoryCut");
    put(path.join(memoryRoot, slug), "MEMORY.md", "- note\n".repeat(600));
    try {
      const r = spaceFilesFileSchema.parse((await get(file)).json());
      expect(r.memoryCut).toEqual({
        maxLines: 500,
        maxBytes: 70 * 1024,
        by: "lines",
        loadedLines: 500,
        totalLines: 600,
        totalBytes: 4200,
      });
    } finally {
      put(path.join(memoryRoot, slug), "MEMORY.md", "# Mem\n");
    }
  });

  it("a file over 256 KB is too_large", async () => {
    const r = spaceFilesFileSchema.parse((await get(`/api/space-files/file?path=${q(`${slug}/big.md`)}`)).json());
    expect(r.content.kind).toBe("too_large");
  });

  it("refuses traversal, dot-names, an unknown handle", async () => {
    for (const p of ["shared/..", `${slug}/../x`, ".git", "shared/.hidden", "shared/.hidden/x.md", `${slug}/.env`, ""]) {
      for (const kind of ["tree", "file"]) {
        const r = await get(`/api/space-files/${kind}?path=${q(p)}`);
        expect(r.statusCode, `${kind} ${p}`).toBe(400);
      }
    }
    // Percent-encoded dots decode to "..": refused. Doubly encoded is a plain odd name: not found.
    for (const kind of ["tree", "file"]) {
      expect((await get(`/api/space-files/${kind}?path=shared/%2e%2e`)).statusCode).toBe(400);
      expect((await get(`/api/space-files/${kind}?path=shared%2F%252e%252e`)).statusCode).toBe(404);
    }
    for (const kind of ["tree", "file"]) {
      expect((await get(`/api/space-files/${kind}?path=${q("nobody-here/MEMORY.md")}`)).statusCode).toBe(404);
    }
  });

  it("a symlink and a .env inside memory are neither listed nor read", async () => {
    for (const p of [`${slug}/escape`, `${slug}/escape/memory`, `${slug}/.env`]) {
      expect((await get(`/api/space-files/file?path=${q(p)}`)).statusCode, p).toBeGreaterThanOrEqual(400);
    }
    expect((await get(`/api/space-files/tree?path=${q(`${slug}/escape`)}`)).statusCode).toBeGreaterThanOrEqual(400);
  });

  const send = async (method: "PUT" | "DELETE", url: string, body?: unknown, o: { space?: string; cookie?: string } = {}) => {
    const r = await w.call(method, url, { cookie: "cookie" in o ? o.cookie! : cookie, space: o.space ?? space, ...(body ? { body } : {}) });
    bodies.push(r.body);
    return r;
  };

  it("a file answers editable and its version; a save answers the new one", async () => {
    put(path.join(memoryRoot, "_shared"), "edit.md", "first\n");
    const f = spaceFilesFileSchema.parse((await get(`/api/space-files/file?path=${q("shared/edit.md")}`)).json());
    expect(f).toMatchObject({ editable: true, version: sha("first\n") });
    const r = await send("PUT", "/api/space-files/file", { path: "shared/edit.md", text: "second\n", version: f.version });
    expect(r.statusCode).toBe(200);
    expect(spaceFilesFileSchema.parse(r.json())).toMatchObject({
      content: { kind: "text", text: "second\n" },
      editable: true,
      version: sha("second\n"),
    });
    expect(readFileSync(path.join(memoryRoot, "_shared", "edit.md"), "utf8")).toBe("second\n");
    const big = spaceFilesFileSchema.parse((await get(`/api/space-files/file?path=${q(`${slug}/big.md`)}`)).json());
    expect(big).toMatchObject({ editable: false, version: null, readOnlyReason: "too_large" });
  });

  it("a file with CRLF line endings answers why it is read only, and a save over it is 400 line_endings", async () => {
    put(path.join(memoryRoot, "_shared"), "windows.md", "one\r\ntwo\r\n");
    const f = spaceFilesFileSchema.parse((await get(`/api/space-files/file?path=${q("shared/windows.md")}`)).json());
    expect(f).toMatchObject({ editable: false, version: null, readOnlyReason: "line_endings" });
    const r = await send("PUT", "/api/space-files/file", { path: "shared/windows.md", text: "one\ntwo\n", version: sha("one\r\ntwo\r\n") });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: { details: { reason: "line_endings" } } });
    expect(readFileSync(path.join(memoryRoot, "_shared", "windows.md"), "utf8")).toBe("one\r\ntwo\r\n");
  });

  it("a save from a stale version is 409 conflict and writes nothing", async () => {
    put(path.join(memoryRoot, slug), "race.md", "mine\n");
    put(path.join(memoryRoot, slug), "race.md", "an agent wrote this\n");
    const r = await send("PUT", "/api/space-files/file", { path: `${slug}/race.md`, text: "owner\n", version: sha("mine\n") });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: { code: "conflict", details: { reason: "conflict" } } });
    expect(readFileSync(path.join(memoryRoot, slug, "race.md"), "utf8")).toBe("an agent wrote this\n");
  });

  it("a save never makes a file, nor writes a root, a folder, a link or a dotfile", async () => {
    const v = sha("x");
    expect((await send("PUT", "/api/space-files/file", { path: "shared/new.md", text: "x", version: v })).statusCode).toBe(404);
    expect(existsSync(path.join(memoryRoot, "_shared", "new.md"))).toBe(false);
    for (const p of ["shared", `${slug}/notes`, `${slug}/escape`, `${slug}/.env`, `${slug}/../x`]) {
      expect((await send("PUT", "/api/space-files/file", { path: p, text: "x", version: v })).statusCode, p).toBe(400);
    }
    expect((await send("PUT", "/api/space-files/file", { path: "shared/edit.md", text: "x", version: "nope" })).statusCode).toBe(400);
    expect((await send("PUT", "/api/space-files/file", { path: "shared/edit.md", text: "a\u0000b", version: v })).statusCode).toBe(400);
    expect(readFileSync(path.join(memoryRoot, "_shared", "edit.md"), "utf8")).not.toContain("\u0000");
    expect(readFileSync(path.join(memoryRoot, slug, ".env"), "utf8")).toBe("TOKEN=abc");
  });

  it("deletes a file and a folder; a root, a link and a dotfile are refused", async () => {
    put(path.join(memoryRoot, slug), "old/deep/a.md", "a");
    put(path.join(memoryRoot, slug), "gone.md", "g");
    const file = await send("DELETE", `/api/space-files/file?path=${q(`${slug}/gone.md`)}`);
    expect(file.statusCode).toBe(200);
    expect(spaceFilesDeleteSchema.parse(file.json())).toEqual({ path: `${slug}/gone.md`, kind: "file" });
    const folder = await send("DELETE", `/api/space-files/file?path=${q(`${slug}/old`)}`);
    expect(spaceFilesDeleteSchema.parse(folder.json())).toEqual({ path: `${slug}/old`, kind: "folder" });
    expect(existsSync(path.join(memoryRoot, slug, "old"))).toBe(false);
    expect((await send("DELETE", `/api/space-files/file?path=${q(`${slug}/old`)}`)).statusCode).toBe(404);
    const root = await send("DELETE", `/api/space-files/file?path=shared`);
    expect(root.statusCode).toBe(400);
    expect(root.json()).toMatchObject({ error: { details: { reason: "is_root" } } });
    for (const p of [slug, `${slug}/escape`, `${slug}/.env`, "shared/..", ""]) {
      expect((await send("DELETE", `/api/space-files/file?path=${q(p)}`)).statusCode, p).toBe(400);
    }
    expect((await send("DELETE", `/api/space-files/file?path=${q(`${goneSlug}/MEMORY.md`)}`)).statusCode).toBe(404);
    expect(existsSync(path.join(memoryRoot, goneSlug, "MEMORY.md"))).toBe(true);
    expect(existsSync(path.join(memoryRoot, slug, ".env"))).toBe(true);
    expect(existsSync(w.dataDir)).toBe(true);
  });

  it("a folder holding a hidden file is 400 has_hidden and stays", async () => {
    put(path.join(memoryRoot, slug), "box/a.md", "a");
    put(path.join(memoryRoot, slug), "box/.env", "TOKEN=x");
    const r = await send("DELETE", `/api/space-files/file?path=${q(`${slug}/box`)}`);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: { details: { reason: "has_hidden" } } });
    expect(existsSync(path.join(memoryRoot, slug, "box", ".env"))).toBe(true);
  });

  it("raw serves an .html page under the sandbox policy, over ?space= too; nothing else, and not to another space", async () => {
    const url = `/api/space-files/raw?path=${q(`${slug}/site/page.html`)}`;
    const r = await get(url);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(String(r.headers["content-security-policy"])).toMatch(/^sandbox allow-scripts; default-src 'none';/);
    expect(r.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(r.body).toBe(PAGE);
    expect((await w.call("GET", `${url}&space=${space}`, { cookie })).statusCode).toBe(200);
    expect((await call(url, { cookie: "" })).statusCode).toBe(401);
    expect((await get(url, { space: other })).statusCode).toBe(404);
    for (const p of [`${slug}/notes/a.md`, `${slug}/MEMORY.md`, `${slug}/nope.html`])
      expect((await get(`/api/space-files/raw?path=${q(p)}`)).statusCode, p).toBe(404);
    expect((await get(`/api/space-files/raw?path=${q(`${slug}/.env`)}`)).statusCode).toBe(400);
  });

  it("signed out is 401, a plain member 403, another space 404", async () => {
    put(path.join(memoryRoot, slug), "keep.md", "keep\n");
    const body = { path: `${slug}/keep.md`, text: "x", version: sha("keep\n") };
    const del = `/api/space-files/file?path=${q(`${slug}/keep.md`)}`;
    expect((await send("PUT", "/api/space-files/file", body, { cookie: "" })).statusCode).toBe(401);
    expect((await send("DELETE", del, undefined, { cookie: "" })).statusCode).toBe(401);
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      expect((await send("PUT", "/api/space-files/file", body)).statusCode).toBe(403);
      expect((await send("DELETE", del)).statusCode).toBe(403);
      // A member still reads.
      expect((await get(`/api/space-files/file?path=${q(`${slug}/keep.md`)}`)).statusCode).toBe(200);
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
    expect((await send("PUT", "/api/space-files/file", body, { space: other })).statusCode).toBe(404);
    expect((await send("DELETE", del, undefined, { space: other })).statusCode).toBe(404);
    expect(readFileSync(path.join(memoryRoot, slug, "keep.md"), "utf8")).toBe("keep\n");
  });

  it("another space sees only its own roots; this space's handle is 404 there", async () => {
    const roots = spaceFilesRootsSchema.parse((await get("/api/space-files/roots", { space: other })).json()).roots;
    expect(roots.map((x) => x.handle)).not.toContain(slug);
    expect(roots.every((x) => x.kind === "shared")).toBe(true);
    for (const p of [slug, `${slug}/MEMORY.md`]) {
      expect((await get(`/api/space-files/tree?path=${q(p)}`, { space: other })).statusCode).toBe(404);
      expect((await get(`/api/space-files/file?path=${q(p)}`, { space: other })).statusCode).toBe(404);
    }
  });
});
