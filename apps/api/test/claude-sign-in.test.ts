// "Log in with your Claude account" without a database: the API's Claude sign-in recipe (the
// plugin's screen reader and checks) driven by the engine's session over a stand-in for
// `script claude setup-token` that writes the recorded screens. Proves the link the owner sees is
// the CLI's own, the right code ends with the token handed to `save` once, a refused code ends
// with a fixed message, and neither the token nor the code reaches a log line.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createHarnessLogin, type HarnessLogin, type LoginOwner } from "@polvo/engine";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { SETUP_TOKEN_FAILURES } from "@polvo/plugin-claude";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { harnessLoginRecipes } from "../src/plugins/registry.js";
import {
  FAKE_SIGNIN_CODE,
  FAKE_SIGNIN_STATE,
  FAKE_SIGNIN_TOKEN,
  FAKE_SIGNIN_URL,
  fakeSetupToken,
} from "./support/fake-setup-token.js";

const OWNER: LoginOwner = { spaceId: "s1", userId: "u1" };

async function until(ok: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("the Claude sign-in recipe, end to end over recorded screens", () => {
  const fake = fakeSetupToken();
  const homeRoot = mkdtempSync(path.join(tmpdir(), "polvo-claude-signin-"));
  let login: HarnessLogin | null = null;
  let log = createMemoryLogger();

  const make = () => {
    log = createMemoryLogger();
    const { recipe, slot } = harnessLoginRecipes({ scriptBin: fake.script })[0]!;
    expect(slot).toBe("token");
    login = createHarnessLogin({
      recipes: [recipe],
      unavailable: null,
      loginAs: null,
      homeRoot,
      binPath: () => fake.cli,
      egress: {
        grant: () => ({ dispose: () => undefined }),
        revoke: () => undefined,
        proxyUrl: (t) => `http://polvo:${t}@127.0.0.1:4422`,
      },
      log,
    });
    return login;
  };
  const waiting = async (l: HarnessLogin) => {
    await until(async () => (await l.status("claude", OWNER))!.session?.state === "waiting");
    return (await l.status("claude", OWNER))!.session!;
  };

  afterEach(async () => {
    await login?.close();
    login = null;
  });
  afterAll(() => rmSync(homeRoot, { recursive: true, force: true }));

  it("shows the CLI's link, types the code, and saves the token it prints", async () => {
    const l = make();
    const saved: string[] = [];
    await l.start("claude", OWNER, (t) => Promise.resolve(void saved.push(t)));
    const s = await waiting(l);
    expect(s.url).toBe(FAKE_SIGNIN_URL);

    await l.submit("claude", OWNER, s.id, `${FAKE_SIGNIN_CODE}\n`);
    await l.settled("claude");
    expect((await l.status("claude", OWNER))!.session).toMatchObject({
      state: "signed_in",
      error: null,
    });
    expect(saved).toEqual([FAKE_SIGNIN_TOKEN]);
    expect(readdirSync(homeRoot)).toEqual([]);

    // The command: the CLI through the env, never in the shell text; no credential in the env.
    const [call] = fake.calls().slice(-1);
    expect(call!.setupBin).toBe(fake.cli);
    expect(call!.args).toContain("--command");
    expect(call!.args.join(" ")).not.toContain(fake.cli);
    expect(call!.env).toContain("HTTPS_PROXY");
    for (const k of [
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "CREDENTIALS_MASTER_KEY",
      "BROWSER",
      "DISPLAY",
    ])
      expect(call!.env).not.toContain(k);

    const logged = JSON.stringify(log.entries);
    for (const secret of [FAKE_SIGNIN_TOKEN, "FAKEcodeFAKEcode1234", FAKE_SIGNIN_STATE])
      expect(logged).not.toContain(secret);
  });

  it("a code from another sign-in never reaches the CLI", async () => {
    const l = make();
    await l.start("claude", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    const err = await l
      .submit("claude", OWNER, s.id, "FAKEcodeFAKEcode1234#OTHERstateOTHERstate")
      .catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: "bad_code",
      message: expect.stringMatching(/another sign-in/) as unknown,
    });
    expect((await l.status("claude", OWNER))!.session!.state).toBe("waiting");
  });

  it("a code Claude refuses ends the sign-in with the plugin's message, nothing saved", async () => {
    const l = make();
    let saves = 0;
    await l.start("claude", OWNER, () => Promise.resolve(void saves++));
    const s = await waiting(l);
    await l.submit("claude", OWNER, s.id, `FAKEwrongFAKEwrong99#${FAKE_SIGNIN_STATE}`);
    await l.settled("claude");
    expect((await l.status("claude", OWNER))!.session).toMatchObject({
      state: "failed",
      error: SETUP_TOKEN_FAILURES.code_refused,
    });
    expect(saves).toBe(0);
    expect(JSON.stringify(log.entries)).not.toContain("FAKEwrong");
  });
});
