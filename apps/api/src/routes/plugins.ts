// Plugins, through the kernel: status, health, settings (non-secret config through
// `kernel.reconfigure`, secret fields through the credential store's plugin slots), actions,
// enable and disable. `requiredBy` comes from `@polvo/automations`.
import { listPluginStates } from "@polvo/db";
import { validatePluginConfig } from "@polvo/kernel";
import type { PluginManifest as KernelManifest, SecretValue, SpaceRef } from "@polvo/kernel";
import { pluginActionResultSchema, pluginPatchInput } from "@polvo/shared";
import type { PluginDto, PluginHealth, SettingsField } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import type { ApiDeps } from "../deps.js";
import { inSpace, spaceOf } from "../http/context.js";
import { ApiError, SETTINGS_ISSUES_MESSAGE, notFound } from "../http/errors.js";

const idParam = z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/) });

/** When each (space, plugin) health was last checked: the kernel keeps the result, not the time. */
const checkedAt = new Map<string, string>();

function fieldsOf(m: KernelManifest): SettingsField[] {
  return (m.settings?.fields ?? []).map((f) => ({ ...f }) as SettingsField);
}

async function pluginDto(deps: ApiDeps, space: SpaceRef, id: string, stored: Map<string, { enabledAt: Date | null; config: unknown }>): Promise<PluginDto> {
  const manifest = deps.kernel.manifests().find((m) => m.id === id);
  if (!manifest) throw notFound("That plugin");
  const status = deps.kernel.status(space.id).find((s) => s.pluginId === id);
  const registry = deps.kernel.registry(space.id);
  const harnesses = [];
  for (const h of registry.harnesses().filter((r) => r.pluginId === id)) {
    let models: { id: string; name: string }[] = [];
    try {
      models = (await h.value.models()).map((m) => ({ id: m.id, name: m.name }));
    } catch {
      models = [];
    }
    harnesses.push({ id: h.value.id, name: h.value.name, models, reportsCost: h.value.capabilities.cost !== "none" });
  }
  const secretKeys = new Set(fieldsOf(manifest).filter((f) => f.kind === "secret").map((f) => f.key));
  const slots = (await deps.credentials.list(space, { pluginId: id }))
    .map((c) => c.slot)
    .filter((s): s is string => typeof s === "string" && secretKeys.has(s));
  const row = stored.get(id);
  const key = `${space.id}:${id}`;
  const health: PluginHealth | null = status?.health
    ? {
        status: status.health.status,
        message: status.health.message,
        ...(status.health.detail ? { detail: status.health.detail } : {}),
        checks: [],
        checkedAt: checkedAt.get(key) ?? new Date().toISOString(),
      }
    : null;
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    summary: manifest.summary,
    description: manifest.description,
    provides: manifest.provides,
    abilities: [],
    needs: [],
    requires: manifest.requires ?? [],
    contributes: {
      harnesses,
      channels: registry
        .channels()
        .filter((c) => c.pluginId === id)
        .map((c) => ({ id: c.value.id, name: (c.value as { name?: string }).name ?? c.value.id })),
      automationNodes: registry
        .nodeTypes()
        .filter((n) => n.pluginId === id)
        .map((n) => ({ type: n.value.type, kind: n.value.kind, label: n.value.label, description: n.value.description, pluginId: id })),
      tools: registry
        .tools()
        .filter((t) => t.pluginId === id)
        .map((t) => ({ name: t.value.name, label: t.value.title, description: t.value.description })),
      bundles: registry
        .bundles()
        .filter((b) => b.pluginId === id)
        .flatMap((b) => [...(b.value.agents ?? []), ...(b.value.skills ?? []), ...(b.value.automations ?? [])].map((e) => e.key)),
    },
    settings: { fields: fieldsOf(manifest), actions: (manifest.settings?.actions ?? []).map((a) => ({ ...a })) },
    needsCredentials: [],
    state: {
      pluginId: id,
      enabled: status?.enabled ?? false,
      enabledAt: row?.enabledAt ? row.enabledAt.toISOString() : null,
      config: (row?.config as Record<string, unknown> | undefined) ?? {},
      secretsSet: slots,
    },
    status: {
      enabled: status?.enabled ?? false,
      ...(status?.error ? { error: status.error } : {}),
      health,
      requiredBy: await deps.automations.requiredBy(space, id),
    },
  };
}

/** The secret as the store takes it for a field's credential type. */
function slotSecret(type: string, value: string): SecretValue {
  if (type === "basic") {
    const at = value.indexOf(":");
    if (at <= 0) throw new ApiError("validation_error", SETTINGS_ISSUES_MESSAGE, { issues: [{ key: "secret", message: 'Write it as "username:password".' }] });
    return { type: "basic", username: value.slice(0, at), password: value.slice(at + 1) };
  }
  if (type === "ssh_key") return { type: "ssh_key", privateKey: value };
  return { type: type === "bearer" || type === "token" ? type : "api_key", value };
}

export function pluginRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;

  const stateMap = async (req: Parameters<typeof inSpace>[0]) =>
    new Map((await inSpace(req, (db) => listPluginStates(db))).map((r) => [r.pluginId, { enabledAt: r.enabledAt, config: r.config }]));

  app.get("/api/plugins", async (req) => {
    const space = spaceOf(req);
    const stored = await stateMap(req);
    const items: PluginDto[] = [];
    for (const m of deps.kernel.manifests()) items.push(await pluginDto(deps, space, m.id, stored));
    return { items };
  });

  app.get("/api/plugins/:id", { schema: { params: idParam } }, async (req) =>
    pluginDto(deps, spaceOf(req), req.params.id, await stateMap(req)),
  );

  app.patch("/api/plugins/:id", { schema: { params: idParam, body: pluginPatchInput } }, async (req) => {
    const space = spaceOf(req);
    const id = req.params.id;
    const manifest = deps.kernel.manifests().find((m) => m.id === id);
    if (!manifest) throw notFound("That plugin");
    const fields = fieldsOf(manifest);
    const b = req.body;

    // Check everything before saving anything, so a bad field leaves the settings as they were.
    const issues: { key: string; message: string }[] = [];
    if (b.config !== undefined) {
      const checked = validatePluginConfig(manifest.settings, b.config);
      if (!checked.ok) issues.push(...checked.issues);
    }
    const secretFields = new Map(fields.filter((f) => f.kind === "secret").map((f) => [f.key, f]));
    for (const key of Object.keys(b.secrets ?? {})) {
      if (!secretFields.has(key)) issues.push({ key, message: "This plugin has no secret setting by that name." });
    }
    if (issues.length) throw new ApiError("validation_error", SETTINGS_ISSUES_MESSAGE, { issues });

    for (const [key, value] of Object.entries(b.secrets ?? {})) {
      const field = secretFields.get(key)!;
      if (value === "") await deps.credentials.clearSlot(space, id, key);
      else
        await deps.credentials.setSlot(space, {
          pluginId: id,
          slot: key,
          secret: slotSecret(field.kind === "secret" ? field.credentialType : "api_key", value),
          label: `${manifest.name}: ${field.label}`,
        });
    }
    if (b.config !== undefined) await deps.kernel.reconfigure(space.id, id, b.config);
    if (b.enabled === true) await deps.kernel.enable(space.id, id);
    if (b.enabled === false) await deps.kernel.disable(space.id, id);
    return pluginDto(deps, space, id, await stateMap(req));
  });

  app.post("/api/plugins/:id/health", { schema: { params: idParam } }, async (req) => {
    const space = spaceOf(req);
    await deps.kernel.health(space.id, req.params.id);
    checkedAt.set(`${space.id}:${req.params.id}`, new Date().toISOString());
    return pluginDto(deps, space, req.params.id, await stateMap(req));
  });

  app.post(
    "/api/plugins/:id/actions/:action",
    { schema: { params: idParam.extend({ action: z.string().min(1).max(64) }), response: { 200: pluginActionResultSchema } } },
    async (req) => {
      const started = Date.now();
      const r = await deps.kernel.action(spaceOf(req).id, req.params.id, req.params.action);
      return { ok: r.ok, message: r.message, tookMs: Date.now() - started };
    },
  );
}
