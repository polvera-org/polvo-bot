// How a run is signed in, and how pi's own readiness check is read. v1 is API keys only: a key the
// owner stored for one of the providers (`PI_PROVIDERS`), lent for the length of a call. pi's
// subscription sign-ins stay off until the providers' terms for third-party clients are checked.
import type { UpstreamAuth } from "@polvo/kernel";

import { upstreamAuthOf, type PiProviderId } from "./providers.js";

export type PiAuth = { kind: "key"; provider: PiProviderId; value: string } | { kind: "none" };

/**
 * How the harness gets a run's sign-in: lent to `fn` for the length of the call, never returned.
 * A stored key lives only inside `ctx.secrets.use`, whose guard refuses a callback result that
 * carries it; so the work that needs the key (building the proxy grant, probing the CLI) runs
 * inside `fn`, and only its key-free result comes back.
 */
export type PiAuthLender = <T>(fn: (auth: PiAuth) => Promise<T>) => Promise<T>;

/** A lender of a fixed sign-in: none, or a key in tests. */
export const fixedAuth =
  (auth: PiAuth): PiAuthLender =>
  (fn) =>
    fn(auth);

/** S-01: what the model proxy adds host-side for this sign-in; null when there is no key. */
export function upstreamOf(auth: PiAuth): UpstreamAuth | null {
  return auth.kind === "key" ? upstreamAuthOf(auth.provider, auth.value) : null;
}

export type PiAuthStatus = "ready" | "not_ready" | "invalid";

/** `pi auth check --json` on 1.8.0: exit 0 ready, 1 not_ready, 2 invalid. */
export interface PiAuthCheck {
  status: PiAuthStatus;
  provider: string;
  /** 1.8.0: provider_not_found, credentials_not_configured, credential_not_available, invalid_state. */
  reason?: string;
  authType?: "api_key" | "oauth";
}

const STATUSES: readonly string[] = ["ready", "not_ready", "invalid"];

/**
 * The argv after pi's entry for its readiness check. Never `--credentials`, `print-api-key` or
 * `print-bearer-token`: each prints the secret itself.
 */
export function authCheckArgv(provider: PiProviderId): string[] {
  return ["auth", "check", "--provider", provider, "--json"];
}

/**
 * The result of `pi auth check --provider <p> --json`: its last line that is a JSON object with a
 * known status and a provider. Only those four fields are kept, so a credential pi might print
 * (with `--credentials`, which polvo never passes) goes no further. Null: nothing readable.
 */
export function parseAuthCheckOutput(stdout: string): PiAuthCheck | null {
  const lines = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines.reverse()) {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      // ignore: a warning line before the JSON
      continue;
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    if (typeof o.status !== "string" || !STATUSES.includes(o.status)) return null;
    if (typeof o.provider !== "string" || !o.provider) return null;
    return {
      status: o.status as PiAuthStatus,
      provider: o.provider,
      ...(typeof o.reason === "string" ? { reason: o.reason } : {}),
      ...(o.authType === "api_key" || o.authType === "oauth" ? { authType: o.authType } : {}),
    };
  }
  return null;
}
