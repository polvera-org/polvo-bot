// GET /api/space-files/roots, /tree, /file (folders tab plan, "The space's own root"): shared
// knowledge and agent memory by handle; space-scoped; no uuid and no host path in any body.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { getSpace } from "@polvo/db";
import { spaceFilesFileSchema, spaceFilesRootsSchema, spaceFilesTreeSchema, spaceSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe.skipIf(!reachable)("space files routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let other: string;
  let memoryRoot: string;
  let slug: string;
  let goneSlug: string;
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
    const row = await getSpace(space);
    memoryRoot = path.join(w.dataDir, "memory", row!.schemaName.slice("space_".length));
    const live = await agent("Mnemo");
    const gone = await agent("Gone Agent");
    slug = live.slug;
    goneSlug = gone.slug;
    const mem = path.join(memoryRoot, slug);
    put(mem, "MEMORY.md", "# Mem\n");
    put(mem, "notes/a.md", "hello");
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

  it("roots: shared, then the live agent, then a former one by a former- handle", async () => {
    const r = await get("/api/space-files/roots");
    expect(r.statusCode).toBe(200);
    const { roots } = spaceFilesRootsSchema.parse(r.json());
    expect(roots.map((x) => x.kind)).toEqual(["shared", ...roots.slice(1).map((x) => x.kind)]);
    expect(roots[0]).toMatchObject({ handle: "shared", label: "Shared knowledge" });
    expect(roots.find((x) => x.handle === slug)).toMatchObject({ kind: "agent", label: "Mnemo" });
    const former = roots.filter((x) => x.kind === "former");
    expect(former).toHaveLength(1);
    expect(former[0]).toMatchObject({ label: "Former agent" });
    expect(former[0]!.handle).toMatch(/^former-[0-9a-f]{12}$/);
    expect(roots.map((x) => x.kind).lastIndexOf("agent")).toBeLessThan(roots.findIndex((x) => x.kind === "former"));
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
