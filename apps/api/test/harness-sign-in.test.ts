// The harness sign-in over HTTP (`/api/plugins/:id/sign-in`): the space owner who owns the server
// starts it, reads the link, sends the code; the token lands in the plugin's secret slot like a
// pasted one; members and other owners are refused; codes are checked and rate limited; nothing
// answered or refused repeats the code or the token. The session runs the Claude recipe (as the
// test plugin `echo`, whose secret field is `token`) over the recorded `setup-token` screens.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { addMember, bootstrap, withLandlordDb } from "@polvo/db";
import { createHarnessLogin } from "@polvo/engine";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { harnessSignInSchema } from "@polvo/shared";
import type { HarnessSignInDto, PluginDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { harnessLoginRecipes } from "../src/plugins/registry.js";
import {
  FAKE_SIGNIN_CODE,
  FAKE_SIGNIN_STATE,
  FAKE_SIGNIN_TOKEN,
  FAKE_SIGNIN_URL,
  fakeSetupToken,
} from "./support/fake-setup-token.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("harness sign-in routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let homeRoot: string;
  const fake = fakeSetupToken();

  const url = (id = "echo", rest = "") => `/api/plugins/${id}/sign-in${rest}`;
  const get = (id = "echo") => w.call("GET", url(id), { cookie, space });
  const start = (id = "echo") => w.call("POST", url(id), { cookie, space });
  const code = (sessionId: string, c: string) =>
    w.call("POST", url("echo", "/code"), { cookie, space, body: { sessionId, code: c } });
  const cancel = (sessionId: string) =>
    w.call("POST", url("echo", "/cancel"), { cookie, space, body: { sessionId } });
  const useLogin = (unavailable: string | null = null) => {
    const { recipe } = harnessLoginRecipes({ scriptBin: fake.script })[0]!;
    w.deps.harnessLogin = createHarnessLogin({
      recipes: [{ ...recipe, id: "echo", name: "Echo" }],
      unavailable,
      loginAs: null,
      homeRoot,
      binPath: () => fake.cli,
      egress: null,
      log: createMemoryLogger(),
    });
    w.deps.harnessLoginSlots = { echo: "token" };
  };
  const waiting = async (): Promise<HarnessSignInDto> =>
    until(async () => {
      const s = (await get()).json<HarnessSignInDto>();
      return s.session?.state === "waiting" ? s : null;
    }, "the link");

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space, userId } = await w.setup());
    homeRoot = mkdtempSync(path.join(tmpdir(), "polvo-signin-route-"));
  });
  afterAll(async () => {
    await w?.deps.harnessLogin?.close();
    await w?.close();
    if (homeRoot) rmSync(homeRoot, { recursive: true, force: true });
  });

  it("start, link, code: the token is saved in the plugin's secret slot, never answered", async () => {
    useLogin();
    const before = await get();
    expect(before.statusCode).toBe(200);
    expect(harnessSignInSchema.parse(before.json())).toMatchObject({
      available: true,
      installed: true,
      slot: "token",
      session: null,
    });

    const started = await start();
    expect(started.statusCode).toBe(200);
    expect(started.json<HarnessSignInDto>().session!.state).toBe("starting");
    const s = await waiting();
    expect(s.session!.url).toBe(FAKE_SIGNIN_URL);

    const sent = await code(s.session!.id, FAKE_SIGNIN_CODE);
    expect(sent.statusCode).toBe(200);
    expect(sent.body).not.toContain("FAKEcodeFAKEcode1234");
    await w.deps.harnessLogin!.settled("echo");
    const done = await get();
    expect(done.json<HarnessSignInDto>().session).toMatchObject({
      state: "signed_in",
      url: null,
      error: null,
    });
    expect(done.body).not.toContain(FAKE_SIGNIN_TOKEN);

    const plugin = (await w.call("GET", "/api/plugins/echo", { cookie, space })).json<PluginDto>();
    expect(plugin.state.secretsSet).toContain("token");
    expect(JSON.stringify(plugin)).not.toContain(FAKE_SIGNIN_TOKEN);
  });

  it("a code that does not check is a 400 that never repeats it; the sign-in keeps waiting", async () => {
    useLogin();
    await start();
    const s = await waiting();
    for (const bad of ["FAKEcodeFAKEcode1234", `FAKEcodeFAKEcode1234#OTHERstateOTHERstate`]) {
      const r = await code(s.session!.id, bad);
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toContain("FAKEcodeFAKEcode1234");
      expect(
        r.json<{ error: { details: { issues: { key: string }[] } } }>().error.details.issues[0]!
          .key,
      ).toBe("code");
    }
    // Control characters and the wrong session never reach the session at all.
    expect((await code(s.session!.id, `FAKE\x1bcode#${FAKE_SIGNIN_STATE}`)).statusCode).toBe(400);
    expect((await code("00000000-0000-4000-8000-000000000000", FAKE_SIGNIN_CODE)).statusCode).toBe(
      404,
    );
    expect((await get()).json<HarnessSignInDto>().session!.state).toBe("waiting");
    const c = await cancel(s.session!.id);
    expect(c.json<HarnessSignInDto>().session!.state).toBe("cancelled");
  });

  it("a plain member cannot read or start it (403)", async () => {
    useLogin();
    await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "member" }));
    try {
      expect((await get()).statusCode).toBe(403);
      expect((await start()).statusCode).toBe(403);
    } finally {
      await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "owner" }));
    }
  });

  it("a space owner who is not the server's owner cannot start it (403)", async () => {
    useLogin();
    await withLandlordDb((db) => db.update(bootstrap).set({ ownerUserId: null }));
    try {
      const r = await start();
      expect(r.statusCode).toBe(403);
      expect(r.json<{ error: { message: string } }>().error.message).toMatch(
        /^Only the owner of this server can sign Echo in/,
      );
    } finally {
      await withLandlordDb((db) => db.update(bootstrap).set({ ownerUserId: userId }));
    }
  });

  it("not offered on this host: the status says why, start is a 409", async () => {
    useLogin("Not here: paste a token instead.");
    expect((await get()).json<HarnessSignInDto>()).toMatchObject({
      available: false,
      reason: "Not here: paste a token instead.",
    });
    expect((await start()).statusCode).toBe(409);
  });

  it("404 for a plugin with no sign-in, and when the host has none", async () => {
    useLogin();
    expect((await get("slack")).statusCode).toBe(404);
    expect((await start("testkit")).statusCode).toBe(404);
    w.deps.harnessLogin = undefined;
    expect((await get()).statusCode).toBe(404);
  });

  it("starting is rate limited per account (429 with Retry-After)", async () => {
    useLogin();
    let last = await start();
    for (let i = 0; i < 8 && last.statusCode !== 429; i++) {
      const s = last.json<HarnessSignInDto>().session;
      if (s) await cancel(s.id);
      await w.deps.harnessLogin!.settled("echo");
      last = await start();
    }
    expect(last.statusCode).toBe(429);
    expect(last.headers["retry-after"]).toBeTruthy();
  });
});
