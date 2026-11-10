import { pluginPatchInput, type HarnessDto, type PluginDto } from "@polvo/shared";

import { pluginManifests } from "../fixtures/plugins";
import { HttpError, notFound, parse, route, type MockContext } from "../http";
import { T, type CredentialRow, type PluginStateRow } from "../types";
import { installEntry } from "./market";
import { inSpace } from "./util";

/** Ids of plugins enabled in the active space. */
export function enabledPlugins(ctx: MockContext): Set<string> {
  return new Set(
    inSpace<PluginStateRow>(ctx, T.pluginStates)
      .filter((s) => s.enabled)
      .map((s) => s.pluginId),
  );
}

function toDto(ctx: MockContext, id: string): PluginDto {
  const manifest = pluginManifests.find((m) => m.id === id);
  if (!manifest) throw notFound("Plugin");
  const row = ctx.db.table<PluginStateRow>(T.pluginStates).get(`${ctx.space()}:${id}`);
  const state = row
    ? { pluginId: id, enabled: row.enabled, enabledAt: row.enabledAt, config: row.config }
    : { pluginId: id, enabled: false, enabledAt: null, config: {} };
  return { ...manifest, state };
}

/** Plugins: host-level manifests joined with this space's enablement. Harnesses come from them. */
export const routes = [
  route("GET", "/plugins", (ctx) => ({ items: pluginManifests.map((m) => toDto(ctx, m.id)) })),

  route("PATCH", "/plugins/:id", (ctx) => {
    const id = ctx.params.id ?? "";
    const current = toDto(ctx, id);
    const v = parse(pluginPatchInput, ctx.body);
    const enabling = v.enabled === true && !current.state.enabled;
    if (enabling && current.needsCredentials.length > 0) {
      const has = inSpace<CredentialRow>(ctx, T.credentials).some((c) => c.pluginId === id);
      if (!has)
        throw new HttpError(
          "not_configured",
          `${current.name} needs a credential first. Add one in Settings → Credentials.`,
        );
    }
    const spaceId = ctx.space();
    const states = ctx.db.table<PluginStateRow>(T.pluginStates);
    const enabled = v.enabled ?? current.state.enabled;
    const row: PluginStateRow = {
      id: `${spaceId}:${id}`,
      spaceId,
      pluginId: id,
      enabled,
      enabledAt: enabled ? (current.state.enabledAt ?? ctx.now()) : null,
      config: v.config ?? current.state.config,
    };
    if (states.get(row.id)) states.update(row.id, row);
    else states.insert(row);
    if (enabling) for (const b of current.contributes.bundles) installEntry(ctx, b);
    return toDto(ctx, id);
  }),

  route("GET", "/harnesses", (ctx) => {
    const on = enabledPlugins(ctx);
    const out: HarnessDto[] = [];
    for (const m of pluginManifests)
      if (on.has(m.id)) for (const h of m.contributes.harnesses) out.push({ ...h, pluginId: m.id });
    return { items: out };
  }),
];
