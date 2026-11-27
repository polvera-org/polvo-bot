// What a sign-in means for billing and for the health check: a space's own login (`space`) is the
// space's subscription, never billed per token; a probe cannot see it (no state folder) and says so.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { buildHarnessEnv } from "@polvo/kernel/harness";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { createAcpHarness, type AcpAuth } from "../src/index.js";
import { fakeAcpScript } from "../src/testing.js";
import { TEST_PROFILE, testOptions } from "./support.js";

const home = mkdtempSync(join(tmpdir(), "polvo-acp-harness-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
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
