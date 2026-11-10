// Where `search_web` and `ask_web` find their keys: a key the owner saved for the space under
// Keys & logins (not tied to a plugin, allowed on the provider's host), else the env
// (`POLVO_TAVILY_API_KEY`, `POLVO_OPENROUTER_API_KEY`). The saved key is decrypted only inside the
// credential store's callback; nothing here returns or logs it.
import type { CredentialStore } from "@polvo/engine";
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

/** A saved key of the space for the provider's host; the newest wins. */
export function spaceWebKeys(credentials: CredentialStore, log?: Pick<Logger, "warn">): WebKeys {
  return {
    async use(space, provider, fn) {
      if (!credentials.configured) return { found: false };
      const matches = onHost(WEB_KEY_HOSTS[provider]);
      const rows = (await credentials.list(space))
        .filter((c) => c.pluginId === null && (c.allowedHosts ?? []).some(matches))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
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
            { credentialId: row.id, provider, err: err instanceof Error ? err.name : "error" },
            "web tools: a saved key could not be opened",
          );
        }
      }
      return { found: false };
    },
  };
}

/** The space's saved key first, then the env. */
export function webKeys(config: Pick<ApiConfig, "tavilyApiKey" | "openrouterApiKey">, credentials: CredentialStore, log?: Pick<Logger, "warn">): WebKeys {
  return firstWebKeys(
    spaceWebKeys(credentials, log),
    staticWebKeys({ tavily: config.tavilyApiKey, openrouter: config.openrouterApiKey }),
  );
}
