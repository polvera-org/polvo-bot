// Where `search_web` and `ask_web` find their keys: a key the owner saved under Keys & logins (not
// tied to a plugin, allowed on the provider's host), else the env (`POLVO_TAVILY_API_KEY`,
// `POLVO_OPENROUTER_API_KEY`). The saved key is decrypted only inside the credential store's
// callback; nothing here returns or logs it.
//
// Which saved keys an agent's web tools may use: the ones the owner granted to that agent (AGT-5)
// that the calling run may also use, first, then the space-wide ones (granted to no agent), newest
// first within each. The run's grants narrow it: a helper uses only what both it and its lead may
// use (DEL-4). A key granted to other agents only is never used: it stays theirs. A call with no
// agent behind it (the owner or a plugin) uses space-wide keys only. `{ anyAgent: true }` is for a
// readiness check only: a key granted to any agent counts, after the space-wide ones. Keys and grants are read from
// the database on every call, so a revoke applies at once; each message starts a run that re-reads
// the agent's grants, so a key saved and granted mid-conversation works on the next message.
import { listAgentCredentialIds, listGrantedCredentialIds } from "@polvo/db";
import type { CredentialStore } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import { firstWebKeys, staticWebKeys, type WebKeys, type WebProvider } from "@polvo/web-tools";
import type { Logger } from "pino";

import type { ApiConfig } from "./config.js";

export const WEB_KEY_HOSTS: Record<WebProvider, string> = {
  tavily: "tavily.com",
  openrouter: "openrouter.ai",
};

const onHost = (base: string) => (h: string) => {
  const host = h.toLowerCase().replace(/^\*\./, "");
  return host === base || host.endsWith(`.${base}`);
};

const newest = (a: { updatedAt: Date }, b: { updatedAt: Date }) =>
  b.updatedAt.getTime() - a.updatedAt.getTime();

/** Who holds which credential: every one granted to some agent, and the ones granted to one agent. */
export interface WebKeyGrants {
  granted(space: SpaceRef): Promise<ReadonlySet<string>>;
  grantedTo(space: SpaceRef, agentId: string): Promise<ReadonlySet<string>>;
}

const dbGrants: WebKeyGrants = {
  granted: async (space) => new Set(await listGrantedCredentialIds(space)),
  grantedTo: async (space, agentId) => new Set(await listAgentCredentialIds(space, agentId)),
};

/** The saved keys for the provider's host the caller may use, in the order to try them (see above). */
export function spaceWebKeys(
  credentials: CredentialStore,
  log?: Pick<Logger, "warn">,
  grants: WebKeyGrants = dbGrants,
): WebKeys {
  return {
    async use(space, provider, fn, caller) {
      if (!credentials.configured) return { found: false };
      const matches = onHost(WEB_KEY_HOSTS[provider]);
      const scoped = await grants.granted(space);
      const anyAgent = caller !== undefined && "anyAgent" in caller;
      const mine =
        caller && "agentId" in caller
          ? new Set(
              [...(await grants.grantedTo(space, caller.agentId))].filter((id) => caller.credentialIds.includes(id)),
            )
          : new Set<string>();
      const onProvider = (await credentials.list(space)).filter(
        (c) => c.pluginId === null && (c.allowedHosts ?? []).some(matches),
      );
      const rows = [
        ...onProvider.filter((c) => mine.has(c.id)).sort(newest),
        ...onProvider.filter((c) => !scoped.has(c.id)).sort(newest),
        ...(anyAgent ? onProvider.filter((c) => scoped.has(c.id)).sort(newest) : []),
      ];
      for (const row of rows) {
        let called = false;
        try {
          // The key never leaves this callback; the store refuses a result that contains it.
          const r = await credentials.withSecret(space, row.id, async (s) => {
            const key = "value" in s ? s.value.trim() : "";
            if (!key) return { found: false as const };
            called = true;
            return { found: true as const, value: await fn(key) };
          });
          if (r.found) return r;
        } catch (err) {
          if (called) throw err;
          log?.warn(
            { err, credentialId: row.id, provider },
            "web tools: a saved key could not be opened",
          );
        }
      }
      return { found: false };
    },
  };
}

/** A saved key the caller may use first, then the env. */
export function webKeys(config: Pick<ApiConfig, "tavilyApiKey" | "openrouterApiKey">, credentials: CredentialStore, log?: Pick<Logger, "warn">): WebKeys {
  return firstWebKeys(
    spaceWebKeys(credentials, log),
    staticWebKeys({ tavily: config.tavilyApiKey, openrouter: config.openrouterApiKey }),
  );
}
