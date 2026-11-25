// How the web tools join the app: a kernel host contribution (registered under `core` in every
// space), like the page tools. The tools are `everyAgent`, so every agent's run is granted them.
import type { HostContribution } from "@polvo/kernel";

import { webTools, type WebKeys, type WebProvider, type WebToolsDeps } from "./tools.js";

export function webToolsHost(deps: WebToolsDeps): HostContribution {
  return {
    enable(ctx) {
      for (const tool of webTools(deps)) ctx.register.tool(tool);
    },
  };
}

/** Keys from fixed values (the env), the same for every caller. An empty value counts as not set. */
export function staticWebKeys(values: Partial<Record<WebProvider, string | null | undefined>>): WebKeys {
  return {
    async use(_space, provider, fn) {
      const key = values[provider]?.trim();
      return key ? { found: true, value: await fn(key) } : { found: false };
    },
  };
}

/** The first source that has a key for the provider wins. */
export function firstWebKeys(...sources: WebKeys[]): WebKeys {
  return {
    async use(space, provider, fn, caller) {
      for (const s of sources) {
        const r = await s.use(space, provider, fn, caller);
        if (r.found) return r;
      }
      return { found: false };
    },
  };
}
