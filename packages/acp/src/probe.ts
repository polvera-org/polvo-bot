// The health check's conversation (design §6.4): `initialize`, the version from `agentInfo`, and
// with a sign-in a `session/new` in an empty folder, to see whether the agent takes it. No prompt
// is sent and no tokens are spent. Runs over the same transport and launch as a run.
import { isRecord } from "@polvo/base";
import type { HarnessHealth } from "@polvo/kernel";
import type { HarnessTransport } from "@polvo/kernel/harness";

import { openConnection } from "./connection.js";
import type { AcpProfile } from "./profile.js";
import { ACP_PROTOCOL_VERSION, classify } from "./session.js";

export const PROBE_TIMEOUT_MS = 15_000;

export interface ProbeDriver {
  drive(transport: HarnessTransport): Promise<void>;
  /** What the probe found; `unavailable` until `drive` finished well. */
  health(): HarnessHealth;
}

/**
 * `signIn`: what the probe has to sign in with. `space`: the space's stored login, which lives in
 * the space's state folder a probe does not get, so the probe stops after `initialize`.
 */
export function createProbeDriver(o: { profile: AcpProfile; cwd: string; signIn: "none" | "space" | "own" }): ProbeDriver {
  const { profile } = o;
  let health: HarnessHealth = {
    status: "unavailable",
    message: `${profile.name} did not answer polvo's check.`,
  };
  return {
    health: () => health,
    async drive(transport) {
      const conn = openConnection(transport, {
        onUpdate: () => {},
        onPermission: () => Promise.resolve({ outcome: { outcome: "cancelled" } }),
      });
      try {
        const init = await conn.call("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        }, PROBE_TIMEOUT_MS);
        if (!init.ok) {
          health = { status: "unavailable", message: `${profile.name} did not start (${init.message}).` };
          return;
        }
        const info = isRecord(init.value.agentInfo) ? init.value.agentInfo : {};
        const version = typeof info.version === "string" ? info.version : undefined;
        const named = version ? `${profile.name} ${version}` : profile.name;
        const withVersion = (h: HarnessHealth): HarnessHealth => (version ? { ...h, version } : h);
        if (init.value.protocolVersion !== ACP_PROTOCOL_VERSION) {
          health = withVersion({ status: "unavailable", message: `${named} speaks another ACP version than polvo.` });
          return;
        }
        if (o.signIn === "none") {
          health = withVersion({ status: "unavailable", message: profile.auth.notSignedIn });
          return;
        }
        if (o.signIn === "space") {
          health = withVersion({ status: "ok", message: `${named} started. It signs in with this space's own login; a run without one says so.` });
          return;
        }
        const made = await conn.call("session/new", { cwd: o.cwd, mcpServers: [] }, PROBE_TIMEOUT_MS);
        if (made.ok) health = withVersion({ status: "ok", message: `${named}, signed in.` });
        else {
          const known = made.kind === "error" ? classify(profile, made) : null;
          const message = known?.message ?? `${named} could not start a conversation (${made.message}).`;
          health = withVersion({ status: "unavailable", message });
        }
      } finally {
        conn.close();
      }
    },
  };
}
