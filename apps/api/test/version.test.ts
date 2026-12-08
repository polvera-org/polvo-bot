// The version and build this process reports (/health, /api/about): POLVO_IMAGE_VERSION, which the
// image carries from its build (a pre-release's X.Y.Z-pre.N.g<sha>), else API_VERSION; POLVO_BUILD,
// the commit's 12 characters, or null (docs/plans/prerelease-channel.design.md, section 3).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { aboutSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runningVersion } from "../src/compose.js";
import { loadConfig } from "../src/config.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const API_VERSION = /^const API_VERSION = "([^"]*)";$/m.exec(
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/compose.ts"), "utf8"),
)?.[1];
const BASE = {
  POLVO_DATA_DIR: "/srv/polvo",
  POLVO_PUBLIC_URL: "https://polvo.example.com/",
  BETTER_AUTH_SECRET: "s".repeat(32),
  POLVO_AGENT_POOL: "61000-61009",
};

describe("runningVersion", () => {
  it("is POLVO_IMAGE_VERSION when the image sets it, API_VERSION when not, and a given version over both", () => {
    expect(API_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    const pre = "0.5.0-pre.1287.g3f2a9c1b7d04";
    expect(runningVersion(loadConfig({ ...BASE, POLVO_IMAGE_VERSION: pre }))).toBe(pre);
    expect(runningVersion(loadConfig({ ...BASE, POLVO_IMAGE_VERSION: "" }))).toBe(API_VERSION);
    expect(runningVersion(loadConfig(BASE))).toBe(API_VERSION);
    expect(runningVersion(loadConfig({ ...BASE, POLVO_IMAGE_VERSION: pre }), "0.0.0-test")).toBe("0.0.0-test");
  });
});

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("/api/about: the build", () => {
  let w: World;
  let cookie: string;
  beforeAll(async () => {
    w = await startWorld({ env: { POLVO_BUILD: "3f2a9c1b7d04" } });
    cookie = (await w.setup()).cookie;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("names the commit the image was built from", async () => {
    const res = await w.call("GET", "/api/about", { cookie });
    expect(res.statusCode).toBe(200);
    expect(aboutSchema.parse(res.json())).toMatchObject({ version: "0.0.0-test", build: "3f2a9c1b7d04" });
  });
});
