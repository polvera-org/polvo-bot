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
  };
}

/** `Harness.approvals` from a plugin's saved settings. Anything but `auto` is `ask`. */
export function approvalsFromSettings(config: Readonly<Record<string, unknown>>): ApprovalMode {
  return config[APPROVALS_KEY] === "auto" ? "auto" : "ask";
}

// The own-sign-in opt-in (`AcpPluginOptions.ownLoginAutonomy`) for an agent with no model-proxy
// route: the owner lets its runs work without asking, and get the agent's computer, although its
// sign-in is in the run's environment. A select, so its "on" choice carries the API's warning.
export const OWN_LOGIN_KEY = "ownLoginAutonomy";

/** The select field, named for the agent ("Codex") and what its sign-in is ("ChatGPT sign-in"). */
export function ownLoginSettingsField(agent: string, signIn: string): SettingsField {
  return {
    key: OWN_LOGIN_KEY,
    kind: "select",
    label: "Work without asking on this sign-in",
    help: `On: an agent on ${agent} with "Work without asking" gets its own computer and is not asked before it acts. It can then read and copy this space's ${signIn}, or the API key pasted here (the same risk). polvo's sandbox and network allowlist are the only boundary. Off: ${agent} runs ask as usual.`,
    options: [
      { value: "off", label: "Off" },
      { value: "on", label: "On" },
    ],
    default: "off",
  };
}

/** `AcpPluginOptions.ownLoginAutonomy` from a plugin's saved settings. Anything but `on` is off. */
export function ownLoginFromSettings(config: Readonly<Record<string, unknown>>): boolean {
  return config[OWN_LOGIN_KEY] === "on";
}
