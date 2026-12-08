// A picture an agent read, served back to the chat (`GET /api/runs/:id/image?path=`): from the
// run's own folders only, as an image only, never through a link, never markup that runs.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { getRun, getSession, upsertSessionWorkspace } from "@polvo/db";
import { fakeScripts } from "@polvo/kernel/testing";
import {
  MAX_RUN_IMAGE_BYTES,
  isTerminalRunState,
  messageCreateResult,
  runSchema,
  spaceSchema,
  threadSchema,
  workspaceSchema,
} from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openRunImage } from "../src/modules/runs/run-image.js";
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

  it("never serves a file from outside while the agent swaps a folder for a link", async () => {
    const outside = path.join(w.dataDir, "other-space");
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "a.png"), "SECRET-FROM-OUTSIDE");
    mkdirSync(path.join(root, "real"));
    writeFileSync(path.join(root, "real", "a.png"), "inside");
    symlinkSync(outside, path.join(root, "link"));
    // The agent's side: \`race\` is the real folder, then the link, then the real folder, atomically.
    const swap = `
      const { renameSync } = require("node:fs");
      const r = ${JSON.stringify(root)};
      renameSync(r + "/real", r + "/race");
      const end = Date.now() + 6000;
      while (Date.now() < end) {
        renameSync(r + "/race", r + "/real"); renameSync(r + "/link", r + "/race");
        renameSync(r + "/race", r + "/link"); renameSync(r + "/real", r + "/race");
      }`;
    const swapper = spawn(process.execPath, ["-e", swap], { stdio: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 200));
      const seen = new Set<string>();
      const end = Date.now() + 4000;
      while (Date.now() < end) {
        const res = await image("race/a.png");
        seen.add(`${res.statusCode}`);
        expect(res.body).not.toContain("SECRET-FROM-OUTSIDE");
      }
      expect([...seen].every((c) => c === "200" || c === "404")).toBe(true);
    } finally {
      swapper.kill();
    }
  }, 20_000);

  it("answers a named pipe dressed as a picture at once, and keeps serving others", async () => {
    execFileSync("mkfifo", [path.join(root, "shots", "hang.png")]);
    const quick = <T>(p: Promise<T>) =>
      Promise.race([p, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 2000))]);
    const pipes = await quick(Promise.all([0, 1, 2, 3, 4, 5].map(() => image("shots/hang.png"))));
    expect(pipes).not.toBe("timeout");
    expect((pipes as { statusCode: number }[]).map((r) => r.statusCode)).toEqual([404, 404, 404, 404, 404, 404]);
    const other = await quick(image("shots/home.png"));
    expect(other).not.toBe("timeout");
    expect((other as { statusCode: number }).statusCode).toBe(200);
  });

  it("is checked again each time, so a screenshot taken again shows the new one", async () => {
    const file = path.join(root, "shots", "again.png");
    writeFileSync(file, PNG);
    const first = await image("shots/again.png");
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^"[^"]+"$/);
    const same = await w.call("GET", `/api/runs/${runId}/image?path=shots%2Fagain.png`, { cookie, space, headers: { "if-none-match": etag } });
    expect(same.statusCode).toBe(304);
    expect(same.rawPayload.length).toBe(0);
    writeFileSync(file, Buffer.concat([PNG, Buffer.from("x")]));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const changed = await w.call("GET", `/api/runs/${runId}/image?path=shots%2Fagain.png`, { cookie, space, headers: { "if-none-match": etag } });
    expect(changed.statusCode).toBe(200);
    expect(changed.rawPayload.length).toBe(PNG.length + 1);
    expect(changed.headers.etag).not.toBe(etag);
  });

  it("sends an empty picture as empty, its length as measured", async () => {
    writeFileSync(path.join(root, "shots", "empty.png"), "");
    const res = await image("shots/empty.png");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-length"]).toBe("0");
    expect(res.rawPayload.length).toBe(0);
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

  it("never serves a run of one space to a request in another space of the same person", async () => {
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Second" } });
    expect(created.statusCode).toBe(201);
    const other = spaceSchema.parse(created.json()).id;
    expect(other).not.toBe(space);
    const res = await w.call("GET", `/api/runs/${runId}/image?path=shots%2Fhome.png&space=${other}`, { cookie });
    expect(res.statusCode).toBe(404);
    expect(res.rawPayload.equals(PNG)).toBe(false);
  });

  it("serves a picture from the checkout of the chat's extra folder, and not from a folder beside it", async () => {
    const made = await w.call("POST", "/api/workspaces", {
      cookie,
      space,
      body: { name: "Extra", source: { kind: "path", path: w.gitRepo() } },
    });
    expect(made.statusCode).toBe(201);
    const ws = workspaceSchema.parse(made.json());
    const ref = await w.spaceRef(space);
    const run = await getRun(ref, runId);
    const parent = path.join(w.dataDir, "checkouts", "extras");
    const extra = path.join(parent, "extra-one");
    const sibling = path.join(parent, "extra-other-session");
    for (const d of [extra, sibling]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, "shot.png"), PNG);
    }
    await upsertSessionWorkspace(ref, {
      sessionId: run!.sessionId,
      workspaceId: ws.id,
      slug: "extra-one",
      branch: "polvo/extra-one",
      baseSha: "0".repeat(40),
      checkoutPath: extra,
    });
    const served = await image(path.join(extra, "shot.png"));
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toBe("image/png");
    expect(served.rawPayload.equals(PNG)).toBe(true);
    const beside = await image(path.join(sibling, "shot.png"));
    expect(beside.statusCode).toBe(404);
    expect(beside.rawPayload.equals(PNG)).toBe(false);
  });

  it("serves a screenshot from the run's own temporary folder, and nothing else of its run folder", async () => {
    const runDir = path.join(w.dataDir, "runs", runId);
    const tmp = path.join(runDir, "tmp");
    mkdirSync(tmp, { recursive: true });
    writeFileSync(path.join(tmp, "shot.png"), PNG);
    writeFileSync(path.join(runDir, "beside.png"), PNG);
    const served = await image(path.join(tmp, "shot.png"));
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toBe("image/png");
    expect(served.rawPayload.equals(PNG)).toBe(true);
    for (const p of [path.join(runDir, "beside.png"), path.join(tmp, "..", "beside.png")]) {
      const res = await image(p);
      expect(res.statusCode, p).toBe(404);
      expect(res.rawPayload.equals(PNG)).toBe(false);
    }
    // Another run's temporary folder is not this run's.
    const otherTmp = path.join(w.dataDir, "runs", "00000000-0000-4000-8000-000000000002", "tmp");
    mkdirSync(otherTmp, { recursive: true });
    writeFileSync(path.join(otherTmp, "shot.png"), PNG);
    const elsewhere = await image(path.join(otherTmp, "shot.png"));
    expect(elsewhere.statusCode).toBe(404);
    expect(elsewhere.rawPayload.equals(PNG)).toBe(false);
  });

  it("never serves through a run folder the agent replaced with a link to another folder", async () => {
    // The agent renames its own folder away and puts a link to someone else's in its place.
    const other = path.join(w.dataDir, "another-space-checkout");
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, "a.png"), "OTHER-SPACE");
    const moved = `${root}-moved`;
    renameSync(root, moved);
    symlinkSync(other, root);
    try {
      for (const p of ["a.png", path.join(root, "a.png")]) {
        const res = await image(p);
        expect(res.statusCode, p).toBe(404);
        expect(res.body).not.toContain("OTHER-SPACE");
      }
    } finally {
      rmSync(root);
      renameSync(moved, root);
    }
    // Back as a real folder, it serves again.
    expect((await image("shots/home.png")).statusCode).toBe(200);
  });

  it("refuses to say where an open file is when the system cannot tell (fails closed)", async () => {
    const seen = await openRunImage([root], root, "shots/home.png");
    expect(seen).not.toBeNull();
    await seen?.fh.close();
    const blind = await openRunImage([root], root, "shots/home.png", { fdPath: () => path.join(w.dataDir, "no-such-proc") });
    expect(blind).toBeNull();
  });
});
