import { gzipSync } from "node:zlib";

import { createFakeServices, testSpace } from "@polvo/kernel/testing";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pageTools, pagesRoutes, writeTar } from "../src/index.js";
import { createTestPages, type TestPages } from "../src/testing.js";
import { siteFiles, toEntries } from "./helpers.js";

const space = testSpace();
let pages: TestPages;
let app: FastifyInstance;
const fakes = createFakeServices();
const auth = { authorization: "Bearer owner" };

beforeAll(async () => {
  pages = await createTestPages({ spaces: [space] });
  for (const t of pageTools(pages.service)) fakes.tools.add(t);
  app = Fastify();
  await app.register(pagesRoutes, {
    prefix: "/api/pages",
    service: pages.service,
    resolve: (req) => {
      if (req.headers.authorization !== "Bearer owner") return Promise.reject(Object.assign(new Error("Sign in."), { statusCode: 401 }));
      return Promise.resolve({ space, userId: "owner-1" });
    },
    tools: () => fakes.tools,
    approvalBinding: async (s, id) => (await fakes.approvals.get(s, id)).binding,
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pages.cleanup();
});

const upload = (name: string, body: Buffer, type = "application/gzip") =>
  app.inject({ method: "POST", url: `/api/pages/${name}/deployments?title=Hello`, headers: { ...auth, "content-type": type }, payload: body });

describe("pages routes", () => {
  it("needs the owner", async () => {
    const r = await app.inject({ method: "GET", url: "/api/pages/" });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ error: { code: "request", message: "Sign in." } });
  });

  it("takes a tar.gz or a tar and returns server-built URLs", async () => {
    const r = await upload("hello", gzipSync(writeTar(toEntries(siteFiles("v1")))));
    expect(r.statusCode).toBe(201);
    const body = r.json<{ deployment: { version: number }; previewUrl: string; page: { title: string } }>();
    expect(body.deployment.version).toBe(1);
    expect(body.page.title).toBe("Hello");
    expect(body.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:4430\/_p\/[0-9a-f]{80}\/$/);

    const plain = await upload("hello", writeTar(toEntries(siteFiles("v2"))), "application/x-tar");
    expect(plain.statusCode).toBe(201);

    const list = await app.inject({ method: "GET", url: "/api/pages/", headers: auth });
    expect(list.json()).toMatchObject({ pages: [{ name: "hello", status: "draft", liveUrl: null }] });
    const one = await app.inject({ method: "GET", url: "/api/pages/hello", headers: auth });
    expect(one.json<{ deployments: { version: number }[] }>().deployments.map((d) => d.version)).toEqual([2, 1]);

    const prev = await app.inject({ method: "POST", url: "/api/pages/hello/deployments/1/preview", headers: auth });
    expect(prev.json<{ previewUrl: string }>().previewUrl).toMatch(/\/_p\/[0-9a-f]{80}\/$/);
  });

  it("answers a rejected upload with every issue", async () => {
    const bad = writeTar([...toEntries(siteFiles()), { path: "../escape.html", data: Buffer.from("x") }]);
    const r = await upload("bad-one", bad, "application/x-tar");
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: { code: "rejected" }, issues: [{ reason: "path_traversal" }] });
    expect((await app.inject({ method: "GET", url: "/api/pages/bad-one", headers: auth })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/pages/Bad%20Name/deployments", headers: { ...auth, "content-type": "application/x-tar" }, payload: bad })).statusCode).toBe(400);
  });

  it("publishes through an approval, then unpublishes and deletes", async () => {
    const asked = await app.inject({ method: "POST", url: "/api/pages/hello/publish", headers: auth, payload: { version: 1 } });
    expect(asked.statusCode).toBe(202);
    const { approvalId } = asked.json<{ approvalId: string }>();
    // Not decided yet: still waiting, nothing live.
    const early = await app.inject({ method: "POST", url: "/api/pages/hello/publish", headers: auth, payload: { approvalId } });
    expect(early.statusCode).toBe(202);
    expect((await pages.service.get(space, "hello")).page.status).toBe("draft");

    await fakes.approvals.decide(space, approvalId, "approve", { userId: "owner-1", via: "app" });
    const done = await app.inject({ method: "POST", url: "/api/pages/hello/publish", headers: auth, payload: { approvalId } });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ status: "ok", name: "hello", version: 1, liveUrl: `http://127.0.0.1:4430/${space.slug}/hello/` });
    const wrong = await app.inject({ method: "POST", url: "/api/pages/other/publish", headers: auth, payload: { approvalId } });
    expect(wrong.statusCode).toBe(400);

    const off = await app.inject({ method: "POST", url: "/api/pages/hello/unpublish", headers: auth });
    expect(off.json()).toMatchObject({ page: { status: "unpublished", liveUrl: null } });
    const del = await app.inject({ method: "DELETE", url: "/api/pages/hello", headers: auth });
    expect(del.statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/api/pages/hello", headers: auth })).statusCode).toBe(404);
  });

  it("a publish with nothing to publish is a conflict, not an approval", async () => {
    const r = await app.inject({ method: "POST", url: "/api/pages/ghost/publish", headers: auth, payload: {} });
    expect(r.statusCode).toBe(409);
    expect(fakes.approvals.all().filter((a) => (a.binding as { name?: string } | null)?.name === "ghost")).toEqual([]);
  });
});
