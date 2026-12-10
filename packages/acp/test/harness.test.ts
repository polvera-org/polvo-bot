// What a sign-in means for billing and for the health check: a space's own login (`space`) is the
// space's subscription, never billed per token; a probe cannot see it (no state folder) and says so.
// And a profile's own refusal of a run (`runRefusal`): runs only, never the health check.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { isCodedError } from "@polvo/base";
import type { RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import { collectRun, createMemoryLogger, removeRunDirs } from "@polvo/kernel/testing";

import { createAcpHarness, type AcpAuth, type AcpProfile } from "../src/index.js";
import { FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest, fakeAcpScript } from "../src/testing.js";
import { TEST_PROFILE, testOptions } from "./support.js";

const home = mkdtempSync(join(tmpdir(), "polvo-acp-harness-"));
const made: RunRequest[] = [];
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  made.forEach(removeRunDirs);
});
// The scripted agent reads what to do from FAKE_ACP_SCRIPT, as in the conformance fixtures.
const script = join(home, "script.json");
writeFileSync(script, JSON.stringify(fakeAcpScript(TEST_PROFILE, [])));
const probeEnv = () => ({ ...buildHarnessEnv({ home }), FAKE_ACP_SCRIPT: script });

const harnessWith = (auth: AcpAuth) =>
  createAcpHarness(TEST_PROFILE, testOptions({ auth: (fn) => fn(auth), billing: { mode: "subscription", maxTurns: 40 } }));

describe("sign-in and billing", () => {
  it("a space's own login keeps subscription billing; a key or nothing is metered", async () => {
    const cases: [AcpAuth, string][] = [
      [{ kind: "space" }, "subscription"],
      [{ kind: "secret", value: "k".repeat(40) }, "metered"],
      [{ kind: "none" }, "metered"],
    ];
    for (const [auth, mode] of cases) {
      const h = harnessWith(auth);
      expect(h.billing?.mode).toBe("metered"); // nothing lent yet
      await h.probe({ env: probeEnv() });
      expect(h.billing).toMatchObject({ mode });
    }
  });

  it("readSignIn sets billing before any run: subscription on a space's login, metered on a key", async () => {
    // What a plugin does at enable: the engine reads billing before a run lends the sign-in.
    const space = harnessWith({ kind: "space" });
    await space.readSignIn();
    expect(space.billing).toMatchObject({ mode: "subscription", maxTurns: 40 });
    const keyed = harnessWith({ kind: "secret", value: "k".repeat(40) });
    await keyed.readSignIn();
    expect(keyed.billing?.mode).toBe("metered");
  });

  it("a sign-in that cannot be read stays unknown, billed metered, and says so at warn", async () => {
    const log = createMemoryLogger();
    let fail = false;
    const h = createAcpHarness(
      TEST_PROFILE,
      testOptions({
        log,
        auth: (fn) => (fail ? Promise.reject(new Error("secret store unavailable")) : fn({ kind: "space" })),
        billing: { mode: "subscription" },
      }),
    );
    await h.readSignIn();
    expect(h.billing?.mode).toBe("subscription");
    fail = true;
    await h.readSignIn();
    expect(h.billing?.mode).toBe("metered");
    expect(log.entries.filter((e) => e.level === "warn")).toHaveLength(1);
  });

  it("the probe with a space's login stops after initialize and reports the agent ready", async () => {
    const health = await harnessWith({ kind: "space" }).probe({ env: probeEnv() });
    expect(health.status).toBe("ok");
    expect(health.message).toContain("this space's own login");
    const none = await harnessWith({ kind: "none" }).probe({ env: probeEnv() });
    expect(none).toMatchObject({ status: "unavailable", message: TEST_PROFILE.auth.notSignedIn });
  });
});

describe("a profile's own refusal of a run (`runRefusal`)", () => {
  const NO = "Test agent does not take this run.";
  const seen: RunRequest[] = [];
  const profile: AcpProfile = {
    ...TEST_PROFILE,
    runRefusal: (req) => {
      seen.push(req);
      return req.modelProxy ? null : NO;
    },
  };
  const harness = () => createAcpHarness(profile, testOptions({ auth: (fn) => fn({ kind: "secret", value: "k".repeat(40) }) }));
  const request = (over: Partial<RunRequest> = {}) => fakeAcpRequest({ profile, turn: FAKE_ACP_TURNS.reply, made, request: over });

  it("refuses start, resume and prepare before anything is spawned, never retried", async () => {
    for (const req of [request(), request({ conversationId: "c-1" })]) {
      const h = harness();
      const { events } = await collectRun(await (req.conversationId ? h.resume(req) : h.start(req)));
      expect(events).toEqual([{ kind: "error", message: expect.stringContaining(NO) as unknown, fatal: true, retry: false }]);
      expect(() => fakeAcpRecord(req)).toThrow();
    }
    await expect(harness().prepare(request())).rejects.toSatisfy((e: unknown) => isCodedError(e, "refused_run"));
  });

  it("a run it does not refuse starts", async () => {
    const req = request({ modelProxy: { url: "http://127.0.0.1:1", token: "t".repeat(40) } });
    const { events } = await collectRun(await harness().start(req));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("the health check is not a run: it is never asked", async () => {
    seen.length = 0;
    const health = await harness().probe({ env: probeEnv() });
    expect(health.status).toBe("ok");
    expect(seen).toEqual([]);
  });
});

describe("reservedEnv (#394)", () => {
  it("is the profile's list, copied onto the harness; absent when the profile has none", () => {
    const listed = ["OWN_API_KEY", "OWN_BASE_URL"];
    const h = createAcpHarness({ ...TEST_PROFILE, reservedEnv: listed }, testOptions());
    expect(h.reservedEnv).toEqual(listed);
    expect(h.reservedEnv).not.toBe(listed);
    expect("reservedEnv" in createAcpHarness(TEST_PROFILE, testOptions())).toBe(false);
  });
});
