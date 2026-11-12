import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { registerStatic } from "../src/static.js";

let dir: string;
let app: FastifyInstance;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "polvo-static-"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
  writeFileSync(path.join(dir, "version.json"), '{"build":"abc"}');
  writeFileSync(path.join(dir, "sw.js"), "// worker");
  writeFileSync(path.join(dir, "manifest.webmanifest"), "{}");
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "assets", "index-abc.js"), "// bundle");
  app = Fastify();
  await registerStatic(app, dir);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const cacheOf = async (url: string) =>
  (await app.inject({ method: "GET", url })).headers["cache-control"];

describe("the web app's cache headers", () => {
  it("never stores version.json, so an open app always learns which build is out", async () => {
    expect(await cacheOf("/version.json")).toBe("no-store");
  });

  it("always checks the page, the service worker and the manifest", async () => {
    expect(await cacheOf("/index.html")).toBe("no-cache");
    expect(await cacheOf("/chat/abc")).toBe("no-cache");
    expect(await cacheOf("/sw.js")).toBe("no-cache");
    expect(await cacheOf("/manifest.webmanifest")).toBe("no-cache");
  });

  it("keeps hashed assets forever", async () => {
    expect(await cacheOf("/assets/index-abc.js")).toBe("public, max-age=31536000, immutable");
  });
});
