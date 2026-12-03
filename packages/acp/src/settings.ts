// The approvals setting every ACP harness plugin shows (design §4.4), with the same key and words.
// `ask`: the owner answers each request the rules do not cover. `auto`: the host allows them
// itself and records each on the run; the run's own walls are the boundary.
import type { ApprovalMode, SettingsField } from "@polvo/kernel";

export const APPROVALS_KEY = "approvals";

/** The select field. `help` is the plugin's own line on what `auto` means for its agent. */
export function approvalsSettingsField(help?: string): SettingsField {
  return {
    key: APPROVALS_KEY,
    kind: "select",
    label: "Approvals",
    help:
      help ??
      "Ask: you approve each command or change the agent's own rules do not cover. Auto: polvo approves them itself and notes each on the run; only the run's own walls (its user, its folder, the firewall) still hold.",
    options: [
      { value: "ask", label: "Ask me" },
      { value: "auto", label: "Approve automatically" },
    ],
    default: "ask",
    // Under Advanced, never out of sight: the AI connection page names "auto" in words.
    advanced: true,
  };
}

/** `Harness.approvals` from a plugin's saved settings. Anything but `auto` is `ask`. */
export function approvalsFromSettings(config: Readonly<Record<string, unknown>>): ApprovalMode {
  return config[APPROVALS_KEY] === "auto" ? "auto" : "ask";
}
