// What a plugin gives, in the owner's words, whether or not it is switched on (PLG-1). The kernel
// only knows the contributions of a plugin that is enabled in a space; the plugins page also has to
// explain what switching one on would give. Both come from the plugin itself (`plugin.facts`,
// H-06): its abilities and needs, and inert declarations of what it contributes. A plugin without
// facts shows empty lists, never invented ones.
import type { Kernel, Logger, PluginFacts } from "@polvo/kernel";
import type { PluginManifest } from "@polvo/shared";

type Contributes = PluginManifest["contributes"];

const empty = (): Contributes => ({ harnesses: [], channels: [], automationNodes: [], tools: [], bundles: [] });

export function factsOf(kernel: Pick<Kernel, "facts">, pluginId: string): PluginFacts | null {
  return kernel.facts(pluginId) ?? null;
}

const cache = new WeakMap<PluginFacts, Contributes>();

/** The contributions of a switched-off plugin, from its facts. Empty for a plugin that declares none. */
export function offContributes(kernel: Pick<Kernel, "facts">, pluginId: string, log?: Pick<Logger, "warn">): Contributes {
  const facts = factsOf(kernel, pluginId);
  if (!facts?.contributes) return empty();
  const hit = cache.get(facts);
  if (hit) return hit;
  let value = empty();
  try {
    const c = facts.contributes();
    value = {
      harnesses: c.harnesses.map((h) => ({ ...h, models: h.models.map((m) => ({ ...m })) })),
      channels: c.channels.map((x) => ({ ...x })),
      tools: c.tools.map((t) => ({ ...t })),
      automationNodes: c.automationNodes.map((n) => ({ ...n, pluginId })),
      bundles: [...c.bundles],
    };
  } catch (err) {
    log?.warn({ err, pluginId }, "plugin facts failed: its contributions show empty");
    value = empty();
  }
  cache.set(facts, value);
  return value;
}
