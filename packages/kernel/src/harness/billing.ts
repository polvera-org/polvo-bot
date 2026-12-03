// The billing settings a harness plugin shows, and how it turns them into `Harness.billing`.
// Shared so that every harness plugin asks the same three questions with the same keys.
import { DEFAULT_RUN_LIMITS, type HarnessBilling } from "../points/harness.js";
import type { SettingsField } from "../points/ui.js";

export const BILLING_KEY = "billing";
export const SUBSCRIPTION_MAX_TURNS_KEY = "subscriptionMaxTurns";
export const SUBSCRIPTION_TIMEOUT_MIN_KEY = "subscriptionTimeoutMin";

/** 320, the engine's own default. */
export const DEFAULT_SUBSCRIPTION_MAX_TURNS = DEFAULT_RUN_LIMITS.maxTurns;
/** 120, the engine's own default. */
export const DEFAULT_SUBSCRIPTION_TIMEOUT_MIN = DEFAULT_RUN_LIMITS.timeoutMs / 60_000;

/**
 * The three fields: how the owner pays, and the two limits that stop a subscription run instead
 * of the dollar meter. `billingHelp` is the plugin's own line on what each choice means for it.
 */
export function billingSettingsFields(billingHelp: string): SettingsField[] {
  return [
    {
      key: BILLING_KEY,
      kind: "select",
      label: "Billing",
      help: billingHelp,
      options: [
        { value: "metered", label: "Pay per use (API prices)" },
        { value: "subscription", label: "Subscription (flat plan)" },
      ],
      // What `billingFromSettings` does with no choice: the page says so instead of "Not set".
      default: "metered",
    },
    {
      key: SUBSCRIPTION_MAX_TURNS_KEY,
      advanced: true,
      kind: "number",
      label: "Subscription: most turns per run",
      help: "Used only with a subscription. A run stops after this many turns. The server's own limit still applies if it is lower.",
      default: DEFAULT_SUBSCRIPTION_MAX_TURNS,
    },
    {
      key: SUBSCRIPTION_TIMEOUT_MIN_KEY,
      advanced: true,
      kind: "number",
      label: "Subscription: longest run, in minutes",
      help: "Used only with a subscription. A run stops after this many minutes. The server's own limit still applies if it is lower.",
      default: DEFAULT_SUBSCRIPTION_TIMEOUT_MIN,
    },
  ];
}

const positive = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

/**
 * `Harness.billing` from a plugin's saved settings. Anything but `subscription` is `metered`.
 * A limit that is missing, zero or not a number falls back to its default.
 */
export function billingFromSettings(
  config: Readonly<Record<string, unknown>>,
  o: { estimateFactor?: number } = {},
): HarnessBilling {
  const factor = positive(o.estimateFactor);
  const extra = factor !== undefined ? { estimateFactor: factor } : {};
  if (config[BILLING_KEY] !== "subscription") return { mode: "metered", ...extra };
  const turns = positive(config[SUBSCRIPTION_MAX_TURNS_KEY]) ?? DEFAULT_SUBSCRIPTION_MAX_TURNS;
  const minutes =
    positive(config[SUBSCRIPTION_TIMEOUT_MIN_KEY]) ?? DEFAULT_SUBSCRIPTION_TIMEOUT_MIN;
  return {
    mode: "subscription",
    ...extra,
    maxTurns: Math.max(1, Math.floor(turns)),
    timeoutMs: Math.round(minutes * 60_000),
  };
}
