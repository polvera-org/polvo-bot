// The programs an agent can think with, for the agent editor and the agent profile: both route
// files of the agents module read them.
import { harnessAutonomyRefusal, ownLoginWarning } from "@polvo/engine";
import { guard } from "@polvo/kernel";
import type { HarnessModel, SpaceRef } from "@polvo/kernel";
import { COMPACT_AT_PCT_MAX, COMPACT_AT_PCT_MIN, type AgentProgramOption } from "@polvo/shared";

import type { ApiDeps } from "../../deps.js";

/** How long a failed check stands before the next read of the programs runs it again. */
export const RECHECK_FAILED_MS = 30_000;
const recheckedAt = new Map<string, number>();

/**
 * Whether a remembered check should be run again now. A passing one stands until the plugin's page
 * or a settings save checks again. A failing one does not: the cause is often gone (a CLI that was
 * slow to start while the server was booting, a sign-in made since), and agents on that program
 * would say "Can't start" until somebody opened the plugin's page. At most one repeat per space
 * and plugin every `RECHECK_FAILED_MS`, since each repeat starts the program's CLI.
 */
export function recheckDue(key: string, status: string, now = Date.now()): boolean {
  if (status === "ok") {
    recheckedAt.delete(key);
    return false;
  }
  const last = recheckedAt.get(key);
  if (last !== undefined && now - last < RECHECK_FAILED_MS) return false;
  recheckedAt.set(key, now);
  return true;
}

/**
 * A harness model as the editor gets it: its window and compaction target (#644) only when the
 * shared schema can carry them, so one odd figure never fails the whole response.
 */
function modelOption(x: HarnessModel): AgentProgramOption["models"][number] {
  const window = x.contextWindowTokens;
  const target = x.compactAtPct;
  return {
    id: x.id,
    name: x.name,
    ...(window !== undefined && Number.isInteger(window) && window > 0 ? { contextWindowTokens: window } : {}),
    ...(target !== undefined && Number.isInteger(target) && target >= COMPACT_AT_PCT_MIN && target <= COMPACT_AT_PCT_MAX
      ? { compactAtPct: target }
      : {}),
  };
}

/**
 * The programs agents can think with, as this machine has them: every harness plugin, whether it
 * is switched on in the space, and whether its check passes. A plugin never checked is checked now, and a failed check is run again
 * (`recheckDue`).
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
    if (!health || recheckDue(`${space.id}:${m.id}`, health.status)) {
      try {
        health = await deps.kernel.health(space.id, m.id);
      } catch (err) {
        // A first check that throws is shown as not checked; a repeat keeps the last answer.
        deps.log.debug({ err, pluginId: m.id }, "harness plugin check failed: the last answer, if any, stands");
      }
    }
    for (const { value: h, pluginId } of mine) {
      let models: AgentProgramOption["models"] = [];
      try {
        // Plugin code: bounded, so a hung model list cannot hang the agent form (H-02).
        models = (await guard(pluginId, "harness.models", () => h.models())).map(modelOption);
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
