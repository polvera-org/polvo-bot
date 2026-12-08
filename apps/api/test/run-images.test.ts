// A picture an agent read, served back to the chat (`GET /api/runs/:id/image?path=`): from the
// run's own folders only, as an image only, never through a link, never markup that runs.
import { mkdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";

import { getRun, getSession } from "@polvo/db";
import { fakeScripts } from "@polvo/kernel/testing";
import { MAX_RUN_IMAGE_BYTES, isTerminalRunState, messageCreateResult, runSchema, threadSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script></svg>`;

describe.skipIf(!reachable)("run images", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let runId: string;
  /** The run's folder: a scratch chat's own. */
  let root: string;
  const call = (url: string, o: { cookie?: string; space?: string } = { cookie, space }) =>
    w.call("GET", url, o);
  const image = (p: string, id = runId) => call(`/api/runs/${id}/image?path=${encodeURIComponent(p)}`);

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    const a = await w.call("POST", "/api/agents", { cookie, space, body: { name: "Looker", harness: "fake", model: "fake-1" } });
    const ref = await w.engine.threads.open(await w.spaceRef(space), a.json<{ id: string }>().id);
    const thread = threadSchema.parse((await call(`/api/threads/${ref.threadId}`)).json());
    w.harness.script(fakeScripts.reply("Looked"));
    const sent = messageCreateResult.parse(
      (await w.call("POST", `/api/threads/${thread.id}/messages`, { cookie, space, body: { text: "Look" } })).json(),
    );
    runId = sent.run!.id;
    await until(async () => isTerminalRunState(runSchema.parse((await call(`/api/runs/${runId}`)).json()).status), "run");
    await w.engine.idle();
    const ref2 = await w.spaceRef(space);
    const run = await getRun(ref2, runId);
    const session = await getSession(ref2, run!.sessionId);
    root = session!.checkoutPath!;
    mkdirSync(path.join(root, "shots"), { recursive: true });
    writeFileSync(path.join(root, "shots", "home.png"), PNG);
    writeFileSync(path.join(root, "shots", "logo.svg"), SVG);
    writeFileSync(path.join(root, "notes.txt"), "plain text");
  });
  afterAll(async () => {
    await w?.close();
  });

  it("serves a picture the agent read, by its absolute path or one relative to its folder", async () => {
    for (const p of [path.join(root, "shots", "home.png"), "shots/home.png", "./shots/../shots/home.png"]) {
      const res = await image(p);
      expect(res.statusCode, p).toBe(200);
      expect(res.headers["content-type"]).toBe("image/png");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-length"]).toBe(String(PNG.length));
      expect(res.rawPayload.equals(PNG)).toBe(true);
    }
  });

  it("serves an SVG as an image, sandboxed so its script never runs if it is opened on its own", async () => {
    const res = await image("shots/logo.svg");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    const csp = String(res.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("sandbox");
    expect(csp).not.toContain("script-src");
  });

  it("refuses anything that is not a picture, even inside the folder", async () => {
    const res = await image("notes.txt");
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("plain text");
  });

  it("refuses a path out of the run's folders, however it is written", async () => {
    const outside = path.join(w.dataDir, "host-only.png");
    writeFileSync(outside, PNG);
    for (const p of [outside, "../host-only.png", path.join(root, "..", "..", "host-only.png"), "shots/../../host-only.png"]) {
      const res = await image(p);
      expect(res.statusCode, p).toBe(404);
      expect(res.rawPayload.equals(PNG)).toBe(false);
    }
  });

  it("never follows a symbolic link the agent could have planted", async () => {
    const secret = path.join(w.dataDir, "secret.png");
    writeFileSync(secret, "not for the browser");
    symlinkSync(secret, path.join(root, "shots", "link.png"));
    const viaFile = await image("shots/link.png");
    expect(viaFile.statusCode).toBe(404);
    expect(viaFile.body).not.toContain("not for the browser");

    const elsewhere = path.join(w.dataDir, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, "a.png"), "not for the browser");
    symlinkSync(elsewhere, path.join(root, "linked"));
    const viaDir = await image("linked/a.png");
    expect(viaDir.statusCode).toBe(404);
    expect(viaDir.body).not.toContain("not for the browser");
  });

  it("refuses a picture larger than the cap, and a missing one", async () => {
    const big = path.join(root, "shots", "big.png");
    writeFileSync(big, "");
    truncateSync(big, MAX_RUN_IMAGE_BYTES + 1);
    const res = await image("shots/big.png");
    expect(res.statusCode).toBe(413);
    expect((await image("shots/gone.png")).statusCode).toBe(404);
    expect((await image("shots")).statusCode).toBe(404);
  });

  it("needs a path, the run's space and a sign-in", async () => {
    expect((await call(`/api/runs/${runId}/image`)).statusCode).toBe(400);
    expect((await image("shots/home.png", "00000000-0000-4000-8000-000000000001")).statusCode).toBe(404);
    // An `<img>` sends no headers: the space comes in the query.
    const viaQuery = await w.call("GET", `/api/runs/${runId}/image?path=shots%2Fhome.png&space=${space}`, { cookie });
    expect(viaQuery.statusCode).toBe(200);
    const signedOut = await w.call("GET", `/api/runs/${runId}/image?path=shots%2Fhome.png&space=${space}`);
    expect(signedOut.statusCode).toBe(401);
  });
});
