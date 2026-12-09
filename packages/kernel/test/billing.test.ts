import { describe, expect, it } from "vitest";

import {
  billingFromSettings,
  billingSettingsFields,
  DEFAULT_SUBSCRIPTION_MAX_TURNS,
  DEFAULT_SUBSCRIPTION_TIMEOUT_MIN,
} from "../src/harness/index.js";
import {
  checkHarness,
  DEFAULT_RUN_LIMITS,
  resolvePluginConfig,
  settingsSchemaSchema,
  validatePluginConfig,
  type Harness,
} from "../src/index.js";
import { createFakeHarness } from "../src/testing/index.js";

describe("harness billing settings", () => {
  it("are valid settings fields with the engine's defaults", () => {
    const fields = billingSettingsFields("How you pay.");
    expect(settingsSchemaSchema.safeParse({ fields }).success).toBe(true);
    expect(fields.map((f) => f.key)).toEqual([
      "billing",
      "subscriptionMaxTurns",
      "subscriptionTimeoutMin",
    ]);
    expect(DEFAULT_SUBSCRIPTION_MAX_TURNS).toBe(320);
    expect(DEFAULT_RUN_LIMITS.maxTurns).toBe(320);
    expect(DEFAULT_SUBSCRIPTION_TIMEOUT_MIN).toBe(120);
    expect(DEFAULT_RUN_LIMITS.timeoutMs).toBe(2 * 60 * 60_000);
  });

  it("billing defaults to metered, so the page shows pay per use rather than Not set (m2)", () => {
    const fields = billingSettingsFields("How you pay.");
    expect(fields[0]).toMatchObject({ key: "billing", kind: "select", default: "metered" });
    // A saved config without a choice resolves to the default, and so to metered billing.
    const saved = validatePluginConfig({ fields }, {});
    expect(saved).toMatchObject({ ok: true, config: { billing: "metered" } });
    expect(resolvePluginConfig({ fields }, {})).toMatchObject({ billing: "metered" });
    expect(billingFromSettings(resolvePluginConfig({ fields }, {}))).toEqual({ mode: "metered" });
  });

  it("are metered unless subscription is chosen", () => {
    expect(billingFromSettings({})).toEqual({ mode: "metered" });
    expect(billingFromSettings({ billing: "metered", subscriptionMaxTurns: 3 })).toEqual({
      mode: "metered",
    });
    expect(billingFromSettings({ billing: "nonsense" })).toEqual({ mode: "metered" });
    expect(billingFromSettings({}, { estimateFactor: 2 })).toEqual({
      mode: "metered",
      estimateFactor: 2,
    });
    expect(billingFromSettings({}, { estimateFactor: 0 })).toEqual({ mode: "metered" });
  });

  it("turn subscription limits into turns and milliseconds, defaults for bad values", () => {
    expect(billingFromSettings({ billing: "subscription" })).toEqual({
      mode: "subscription",
      maxTurns: 320,
      timeoutMs: 2 * 60 * 60_000,
    });
    expect(
      billingFromSettings({
        billing: "subscription",
        subscriptionMaxTurns: 12.7,
        subscriptionTimeoutMin: 2.5,
      }),
    ).toEqual({ mode: "subscription", maxTurns: 12, timeoutMs: 150_000 });
    expect(
      billingFromSettings({
        billing: "subscription",
        subscriptionMaxTurns: 0,
        subscriptionTimeoutMin: "x",
      }),
    ).toEqual({ mode: "subscription", maxTurns: 320, timeoutMs: 2 * 60 * 60_000 });
  });

  it("checkHarness refuses an unknown billing mode", () => {
    const h = createFakeHarness();
    expect(checkHarness({ ...h, billing: { mode: "subscription" } })).toEqual([]);
    expect(checkHarness({ ...h, billing: { mode: "free" } } as unknown as Harness)).toContain(
      "billing.mode must be one of metered, subscription",
    );
  });

  it("checkHarness takes reservedEnv only as a list of variable names (#394)", () => {
    const h = createFakeHarness();
    expect(checkHarness({ ...h, reservedEnv: ["OPENAI_API_KEY"] })).toEqual([]);
    expect(checkHarness({ ...h, reservedEnv: "OPENAI_API_KEY" } as unknown as Harness)).toContain(
      "reservedEnv must be a list of variable names",
    );
    expect(checkHarness({ ...h, reservedEnv: ["bad name"] })).toContain(
      "reservedEnv must be a list of variable names",
    );
  });
});

describe("billing fields under Advanced (settings-simplify §5)", () => {
  it("leave Billing visible and tuck the two subscription limits", () => {
    const fields = billingSettingsFields("How you pay.");
    expect(fields.map((f) => [f.key, f.advanced === true])).toEqual([
      ["billing", false],
      ["subscriptionMaxTurns", true],
      ["subscriptionTimeoutMin", true],
    ]);
    expect(settingsSchemaSchema.safeParse({ fields }).success).toBe(true);
  });
});
