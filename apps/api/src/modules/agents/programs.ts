// The programs an agent can think with, for the agent editor and the agent profile: both route
// files of the agents module read them.
import { harnessAutonomyRefusal, ownLoginWarning } from "@polvo/engine";
import { guard } from "@polvo/kernel";
import type { SpaceRef } from "@polvo/kernel";
import type { AgentProgramOption } from "@polvo/shared";

import type { ApiDeps } from "../../deps.js";

/**
 * The programs agents can think with, as this machine has them: every harness plugin, whether it
 * is switched on in the space, and whether its check passes. A plugin never checked is checked now.
 */
export async function programOptions(deps: ApiDeps, space: SpaceRef): Promise<AgentProgramOption[]> {
  const harnessPlugins = deps.kernel.manifests().filter((m) => m.provides.includes("harness"));
  const status = new Map(deps.kernel.status(space.id).map((s) => [s.pluginId, s]));
  const registered = deps.kernel.registry(space.id).harnesses();
  const out: AgentProgramOption[] = [];
  for (const m of harnessPlugins) {
    const st = status.get(m.id);
    const enabled = st?.enabled ?? false;
    const mine = registered.filter((h) => h.pluginId === m.id);
    if (!enabled || mine.length === 0) {
      out.push({
        id: m.id,
        name: m.name,
        enabled: false,
        ready: false,
        reason: `${m.name} is switched off. Switch it on in Plugins to use it.`,
        models: [],
      });
      continue;
    }
    let health = st?.health;
    if (!health) {
      try {
        health = await deps.kernel.health(space.id, m.id);
      } catch (err) {
        deps.log.debug({ err, pluginId: m.id }, "harness plugin check failed: shown as not checked");
        health = undefined;
      }
    }
    for (const { value: h, pluginId } of mine) {
      let models: { id: string; name: string }[] = [];
      try {
        // Plugin code: bounded, so a hung model list cannot hang the agent form (H-02).
        models = (await guard(pluginId, "harness.models", () => h.models())).map((x) => ({ id: x.id, name: x.name }));
      } catch (err) {
        deps.kernel.failures.report(space.id, pluginId, "harness.models", err);
        models = [];
      }
      const ok = !st?.error && (health?.status ?? "ok") === "ok";
      out.push({
        id: h.id,
        name: h.name,
        enabled: true,
        ready: ok,
        reason: ok ? null : (st?.error ?? health?.message ?? `${h.name} is not ready.`),
        models,
        manyFolders: h.capabilities.extraDirs === true,
        autonomy: harnessAutonomyRefusal(h) === null,
        autonomyReason: harnessAutonomyRefusal(h),
        autonomyWarning: ownLoginWarning(h, registered.map((r) => r.value)),
      });
    }
  }
  return out;
}
