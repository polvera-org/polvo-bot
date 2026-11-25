// Plugins, through the kernel: status, health, settings (non-secret config through
// `kernel.reconfigure`, secret fields through the credential store's plugin slots), actions,
// enable and disable. `requiredBy` comes from `@polvo/automations`. What a switched-off plugin
// would give (abilities, needs, contributions) comes from `../plugins/facts.ts`. A harness
// plugin's CLI install (the workspace container's one-click install) is `/install`, and signing
// that CLI in from the page ("Log in with your Claude account") is `/sign-in`.
import { getBootstrap, listPluginStates, writeAudit } from "@polvo/db";
import { TRUSTED_SENDERS_KEY, guard, parseTrustedSenders, validatePluginConfig } from "@polvo/kernel";
import type { PluginHealth as KernelHealth, PluginManifest as KernelManifest, SecretValue, SpaceRef } from "@polvo/kernel";
import {
  harnessInstallSchema,
  harnessSignInCancelInput,
  harnessSignInCodeInput,
  harnessSignInSchema,
  pluginActionResultSchema,
  pluginDtoSchema,
  pluginPatchInput,
  pluginSetupGuideSchema,
} from "@polvo/shared";
import type { PluginActionResult, PluginDto, PluginDtoOutput, PluginHealth, SettingsField } from "@polvo/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import type { ApiDeps } from "../deps.js";
import { harnessInstallDto, harnessSignInDto } from "../dto/map.js";
import { requireSpaceOwner, spaceOf, userOf } from "../http/context.js";
import { ApiError, SETTINGS_ISSUES_MESSAGE, conflict, notFound } from "../http/errors.js";
import { createRateLimiter } from "../http/rate-limit.js";
import { MARKET_PLUGIN } from "../market/service.js";
import { factsOf, offContributes } from "../plugins/facts.js";

const idParam = z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/) });

/** When each (space, plugin) health was last checked: the kernel keeps the result, not the time. */
const checkedAt = new Map<string, string>();

function fieldsOf(m: KernelManifest): SettingsField[] {
  return (m.settings?.fields ?? []).map((f) => ({ ...f }) as SettingsField);
}

const sentence = (s: string) => {
  const t = s.trim();
  if (!t) return t;
  const cap = t[0]!.toUpperCase() + t.slice(1);
  return /[.!?]$/.test(cap) ? cap : `${cap}.`;
};

/**
 * Splits a plugin's health line into what is wrong and what to do: "Cursor is not signed in: run
 * `cursor-agent login` …" → message "Cursor is not signed in.", fix "Run `cursor-agent login` …".
 */
export function splitFix(message: string): { message: string; fix?: string } {
  const m = /^(.*?)(?::\s+|\.\s+|;\s+)((?:run|install|set|paste|open|add|switch|turn|pick|check|fill|create|copy|sign)\b.*)$/is.exec(message.trim());
  if (!m || !m[1]) return { message: message.trim() };
  return { message: sentence(m[1]), fix: sentence(m[2]!) };
}

/** What was checked, from what the plugin reported. Harness plugins: installed, then signed in. */
function checksOf(manifest: KernelManifest, h: KernelHealth): PluginHealth["checks"] {
  if (!manifest.provides.includes("harness"))
    return [{ id: "working", label: "Working", state: h.status === "ok" ? "ok" : "problem", ...(h.status === "ok" ? {} : { note: splitFix(h.message).message }) }];
  const version = h.detail?.version;
  const notFound = /not found|did not start/i.test(h.message);
  return [
    {
      id: "installed",
      label: "Installed on this machine",
      state: notFound ? "problem" : version || h.status === "ok" ? "ok" : "unknown",
      ...(version ? { note: `Version ${version}` } : {}),
    },
    {
      id: "signed-in",
      label: "Signed in",
      state: notFound ? "unknown" : h.status === "ok" ? "ok" : "problem",
    },
  ];
}

function healthDto(manifest: KernelManifest, h: KernelHealth, at: string): PluginHealth {
  const { message, fix } = splitFix(h.message);
  const detail = Object.fromEntries(Object.entries(h.detail ?? {}).filter(([, v]) => typeof v === "string"));
  return {
    status: h.status,
    message,
    ...(fix ? { fix } : {}),
    ...(Object.keys(detail).length ? { detail } : {}),
    checks: checksOf(manifest, h),
    checkedAt: at,
  };
}

async function contributesOf(deps: ApiDeps, space: SpaceRef, id: string, enabled: boolean): Promise<PluginDto["contributes"]> {
  if (!enabled) return offContributes(deps.kernel, id, deps.log);
  const registry = deps.kernel.registry(space.id);
  const harnesses = [];
  for (const h of registry.harnesses().filter((r) => r.pluginId === id)) {
    let models: { id: string; name: string }[] = [];
    try {
      // Plugin code: a hung model list must not hang the plugins page (H-02).
      models = (await guard(h.pluginId, "harness.models", () => h.value.models())).map((m) => ({ id: m.id, name: m.name }));
    } catch (err) {
      deps.kernel.failures.report(space.id, h.pluginId, "harness.models", err);
      models = [];
    }
    harnesses.push({ id: h.value.id, name: h.value.name, models, reportsCost: h.value.capabilities.cost !== "none" });
  }
  return {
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
      .filter((t) => t.pluginId === id && (!t.value.surface || t.value.surface.includes("agent")))
      .map((t) => ({ name: t.value.name, label: t.value.title, description: t.value.description })),
    bundles: registry
      .bundles()
      .filter((b) => b.pluginId === id)
      .flatMap((b) => [...(b.value.automations ?? []), ...(b.value.agents ?? []), ...(b.value.skills ?? [])].map((e) => e.key)),
  };
}

/** Runs the plugin's check now and remembers when. Never throws for a plugin failure. */
async function checkNow(deps: ApiDeps, space: SpaceRef, id: string): Promise<void> {
  await deps.kernel.health(space.id, id);
  checkedAt.set(`${space.id}:${id}`, new Date().toISOString());
}

async function pluginDto(deps: ApiDeps, space: SpaceRef, id: string, stored: Map<string, { enabledAt: Date | null; config: unknown }>): Promise<PluginDtoOutput> {
  const manifest = deps.kernel.manifests().find((m) => m.id === id);
  if (!manifest) throw notFound("That plugin");
  let status = deps.kernel.status(space.id).find((s) => s.pluginId === id);
  // A plugin that is on but was never checked is checked now, so the page has a status to show.
  if (status?.enabled && !status.health) {
    await checkNow(deps, space, id);
    status = deps.kernel.status(space.id).find((s) => s.pluginId === id);
  }
  const enabled = status?.enabled ?? false;
  const facts = factsOf(deps.kernel, id);
  const secretKeys = new Set(fieldsOf(manifest).filter((f) => f.kind === "secret").map((f) => f.key));
  const slots = (await deps.credentials.list(space, { pluginId: id }))
    .map((c) => c.slot)
    .filter((s): s is string => typeof s === "string" && secretKeys.has(s));
  const row = stored.get(id);
  // Toggles the plugin keeps off for now (Cursor's "Continue chats" without a passed check): sent
  // as off, whatever is stored, with the reason, so the page never shows on what does not work.
  const locked = await deps.kernel.settingLocks(space.id, id);
  const config = { ...((row?.config as Record<string, unknown> | undefined) ?? {}) };
  for (const k of Object.keys(locked)) config[k] = false;
  const key = `${space.id}:${id}`;
  const health = status?.health ? healthDto(manifest, status.health, checkedAt.get(key) ?? new Date().toISOString()) : null;
  let guide: unknown = null;
  try {
    guide = facts?.setupGuide?.() ?? null;
  } catch (err) {
    deps.log.warn({ err, pluginId: id }, "setup guide failed");
  }
  const parsedGuide = guide === null ? null : pluginSetupGuideSchema.safeParse(guide);
  if (parsedGuide && !parsedGuide.success) deps.log.warn({ pluginId: id }, "setup guide does not match the schema: not shown");
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    ...(manifest.icon ? { icon: manifest.icon } : {}),
    summary: manifest.summary,
    description: manifest.description,
    provides: manifest.provides,
    abilities: facts?.abilities ?? [],
    needs: facts?.needs ?? [],
    requires: manifest.requires ?? [],
    contributes: await contributesOf(deps, space, id, enabled),
    settings: { fields: fieldsOf(manifest), actions: (manifest.settings?.actions ?? []).map((a) => ({ ...a })) },
    setupGuide: parsedGuide?.success ? parsedGuide.data : null,
    needsCredentials: [],
    state: {
      pluginId: id,
      enabled,
      enabledAt: row?.enabledAt ? row.enabledAt.toISOString() : null,
      config,
      secretsSet: slots,
      ...(Object.keys(locked).length ? { locked } : {}),
    },
    status: {
      enabled,
      ...(status?.error ? { error: status.error } : {}),
      health,
      requiredBy: await deps.automations.requiredBy(space, id),
      state: status?.state ?? "off",
      ...(status?.failures ? { failures: status.failures } : {}),
    },
  };
}

/** The secret as the store takes it for a field's credential type. */
function slotSecret(key: string, type: string, value: string): SecretValue {
  if (type === "basic") {
    const at = value.indexOf(":");
    if (at <= 0) throw new ApiError("validation_error", SETTINGS_ISSUES_MESSAGE, { issues: [{ key, message: 'Write it as "username:password".' }] });
    return { type: "basic", username: value.slice(0, at), password: value.slice(at + 1) };
  }
  if (type === "ssh_key") return { type: "ssh_key", privateKey: value };
  return { type: type === "bearer" || type === "token" ? type : "api_key", value };
}

export function pluginRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;

  const stateMap = async (req: FastifyRequest) =>
    new Map((await listPluginStates(spaceOf(req))).map((r) => [r.pluginId, { enabledAt: r.enabledAt, config: r.config }]));

  app.get("/api/plugins", { schema: { response: { 200: z.object({ items: z.array(pluginDtoSchema) }) } } }, async (req) => {
    const space = spaceOf(req);
    const stored = await stateMap(req);
    const items: PluginDtoOutput[] = [];
    // The core catalog ships as the plugin `bundles`; on the plugins page it is the marketplace row.
    for (const m of deps.kernel.manifests())
      if (m.id !== MARKET_PLUGIN) items.push(await pluginDto(deps, space, m.id, stored));
    return { items };
  });

  app.get("/api/plugins/:id", { schema: { params: idParam, response: { 200: pluginDtoSchema } } }, async (req) =>
    pluginDto(deps, spaceOf(req), req.params.id, await stateMap(req)),
  );

  app.patch("/api/plugins/:id", { schema: { params: idParam, body: pluginPatchInput, response: { 200: pluginDtoSchema } } }, async (req) => {
    const space = spaceOf(req);
    const id = req.params.id;
    const manifest = deps.kernel.manifests().find((m) => m.id === id);
    if (!manifest) throw notFound("That plugin");
    const fields = fieldsOf(manifest);
    const b = req.body;

    // A channel's sender allowlist hands the agent's computer to whoever is on it (design 19): the
    // space's owner alone changes it. A harness cannot reach the API, so no agent can either.
    let senders: { before: string[]; after: string[] } | null = null;
    if (b.config !== undefined) {
      const stored = (await stateMap(req)).get(id)?.config as Record<string, unknown> | undefined;
      const before = parseTrustedSenders(stored?.[TRUSTED_SENDERS_KEY]).sort();
      const after = parseTrustedSenders(b.config[TRUSTED_SENDERS_KEY]).sort();
      if (before.join(",") !== after.join(",")) {
        await requireSpaceOwner(req, "Only the space's owner can change who gets the agent's computer.");
        senders = { before, after };
      }
    }

    // Check everything before saving anything, so a bad field leaves the settings as they were.
    const issues: { key: string; message: string }[] = [];
    if (b.config !== undefined) {
      const checked = validatePluginConfig(manifest.settings, b.config);
      if (!checked.ok) issues.push(...checked.issues);
    }
    const secretFields = new Map(fields.filter((f) => f.kind === "secret").map((f) => [f.key, f]));
    const secrets: [string, SecretValue | null, string][] = [];
    for (const [key, value] of Object.entries(b.secrets ?? {})) {
      const field = secretFields.get(key);
      if (!field) {
        issues.push({ key, message: "This plugin has no key by that name." });
        continue;
      }
      try {
        secrets.push([key, value === "" ? null : slotSecret(key, field.kind === "secret" ? field.credentialType : "api_key", value), field.label]);
      } catch (err) {
        if (err instanceof ApiError) issues.push(...((err.details as { issues: { key: string; message: string }[] }).issues ?? []));
        else throw err;
      }
    }
    if (issues.length) throw new ApiError("validation_error", SETTINGS_ISSUES_MESSAGE, { issues });

    for (const [key, secret, label] of secrets) {
      if (secret === null) await deps.credentials.clearSlot(space, id, key);
      else await deps.credentials.setSlot(space, { pluginId: id, slot: key, secret, label: `${manifest.name}: ${label}` });
    }
    if (b.config !== undefined) await deps.kernel.reconfigure(space.id, id, b.config);
    // Who gets the agent's computer is in the space's audit log, like an agent's autonomy switch:
    // who changed it, on which plugin, the member ids before and after.
    if (senders) {
      const change = senders;
      await writeAudit(space, {
        actor: { kind: "owner", ref: userOf(req).id },
        action: "plugin.trusted_senders",
        target: id,
        detail: deps.redactor.redactJson(change),
      });
    }
    if (b.enabled === true) await deps.kernel.enable(space.id, id);
    if (b.enabled === false) await deps.kernel.disable(space.id, id);
    // A switch or a settings save changes what the check would say: check again while it is on.
    const on = deps.kernel.status(space.id).find((s) => s.pluginId === id)?.enabled ?? false;
    if (on && (b.enabled === true || b.config !== undefined || secrets.length > 0)) await checkNow(deps, space, id);
    return pluginDto(deps, space, id, await stateMap(req));
  });

  app.post("/api/plugins/:id/health", { schema: { params: idParam, response: { 200: pluginDtoSchema } } }, async (req) => {
    const space = spaceOf(req);
    if (!deps.kernel.manifests().some((m) => m.id === req.params.id)) throw notFound("That plugin");
    await checkNow(deps, space, req.params.id);
    return pluginDto(deps, space, req.params.id, await stateMap(req));
  });

  app.post(
    "/api/plugins/:id/actions/:action",
    { schema: { params: idParam.extend({ action: z.string().min(1).max(64) }), response: { 200: pluginActionResultSchema } } },
    async (req): Promise<PluginActionResult> => {
      const space = spaceOf(req);
      const manifest = deps.kernel.manifests().find((m) => m.id === req.params.id);
      if (!manifest) throw notFound("That plugin");
      if (!(manifest.settings?.actions ?? []).some((a) => a.id === req.params.action)) throw notFound("That button");
      const started = Date.now();
      const r = await deps.kernel.action(space.id, req.params.id, req.params.action);
      const tookMs = Date.now() - started;
      if (r.ok) return { ok: true, message: r.message, tookMs };
      // A failed try also refreshes the status line, so both say the same thing.
      await checkNow(deps, space, req.params.id).catch((err: unknown) =>
        req.log.warn({ err, pluginId: req.params.id }, "plugin check after a failed action failed: status left as it was"),
      );
      const { message, fix } = splitFix(r.message);
      return { ok: false, message, ...(fix ? { fix } : {}), tookMs };
    },
  );

  // The harness CLI this server installs (workspace container only; elsewhere `managed: false`).
  // Reading is open to the space's members; installing changes what every space runs, so it is
  // the server's owner's (the account setup made), and in a space they own (review m2). The
  // download is this process's own, never a run's (no egress rule applies).
  const installStatus = async (id: string) => {
    const s = await deps.harnessInstaller?.status(id);
    if (!s) throw notFound("A CLI to install for that plugin");
    return s;
  };

  app.get("/api/plugins/:id/install", { schema: { params: idParam, response: { 200: harnessInstallSchema } } }, async (req) =>
    harnessInstallDto(await installStatus(req.params.id)),
  );

  app.post("/api/plugins/:id/install", { schema: { params: idParam, response: { 200: harnessInstallSchema } } }, async (req) => {
    const s = await installStatus(req.params.id);
    await requireSpaceOwner(req, `Only the space's owner can install ${s.name}.`);
    const claim = await getBootstrap();
    if (claim?.ownerUserId !== userOf(req).id)
      throw new ApiError("forbidden", `Only the owner of this server can install ${s.name}: it changes what every space runs.`);
    if (!s.managed) throw conflict(`On this machine you install ${s.name} yourself; polvo uses the one on its PATH or the path in the settings.`);
    return harnessInstallDto((await deps.harnessInstaller!.install(req.params.id))!);
  });

  signInRoutes(app, deps);
}

// Signing the CLI in from the page (workspace container only): the server runs the CLI's own
// sign-in as the reserved sign-in uid, shows the link, takes the code and stores the token in
// the plugin's secret slot, exactly as a pasted one. Everything is the space owner's, the start
// also the server owner's (it runs a process on the server, like an install). Only the person
// who started a sign-in sees it. Starting and sending a code are rate limited per account.
function signInRoutes(app: ZApp, deps: ApiDeps): void {
  const startLimit = createRateLimiter({ limit: 6, windowMs: 10 * 60_000 });
  const codeLimit = createRateLimiter({ limit: 10, windowMs: 60_000 });
  const limit = (l: typeof startLimit, req: FastifyRequest, reply: FastifyReply) => {
    const hit = l.hit(userOf(req).id);
    if (hit.ok) return;
    void reply.header("retry-after", String(hit.retryAfterS));
    throw new ApiError("rate_limited", "Too many tries. Wait a few minutes and try again.");
  };
  const signIn = async (req: FastifyRequest & { params: { id: string } }) => {
    const login = deps.harnessLogin;
    const slot = deps.harnessLoginSlots?.[req.params.id];
    if (!login?.ids().includes(req.params.id) || !slot) throw notFound("A sign-in for that plugin");
    await requireSpaceOwner(req, "Only the space's owner can sign this in.");
    return { login, id: req.params.id, slot, owner: { spaceId: spaceOf(req).id, userId: userOf(req).id } };
  };

  app.get("/api/plugins/:id/sign-in", { schema: { params: idParam, response: { 200: harnessSignInSchema } } }, async (req) => {
    const { login, id, slot, owner } = await signIn(req);
    return harnessSignInDto((await login.status(id, owner))!, slot);
  });

  app.post("/api/plugins/:id/sign-in", { schema: { params: idParam, response: { 200: harnessSignInSchema } } }, async (req, reply) => {
    const { login, id, slot, owner } = await signIn(req);
    const claim = await getBootstrap();
    const manifest = deps.kernel.manifests().find((m) => m.id === id);
    const field = manifest ? fieldsOf(manifest).find((f) => f.key === slot && f.kind === "secret") : undefined;
    if (!manifest || !field) throw notFound("A sign-in for that plugin");
    if (claim?.ownerUserId !== owner.userId)
      throw new ApiError("forbidden", `Only the owner of this server can sign ${manifest.name} in from here: it runs on the server.`);
    limit(startLimit, req, reply);
    const space = spaceOf(req);
    // The token goes where a pasted one goes (the PATCH above), then the check runs as after a save.
    const save = async (token: string) => {
      await deps.credentials.setSlot(space, {
        pluginId: id,
        slot,
        secret: slotSecret(slot, "token", token),
        label: `${manifest.name}: ${field.label}`,
      });
      const on = deps.kernel.status(space.id).find((s) => s.pluginId === id)?.enabled ?? false;
      if (on)
        await checkNow(deps, space, id).catch((err: unknown) =>
          req.log.warn({ err, pluginId: id }, "plugin check after a sign-in failed: status left as it was"),
        );
    };
    return harnessSignInDto((await login.start(id, owner, save))!, slot);
  });

  app.post(
    "/api/plugins/:id/sign-in/code",
    { schema: { params: idParam, body: harnessSignInCodeInput, response: { 200: harnessSignInSchema } } },
    async (req, reply) => {
      const { login, id, slot, owner } = await signIn(req);
      limit(codeLimit, req, reply);
      return harnessSignInDto((await login.submit(id, owner, req.body.sessionId, req.body.code))!, slot);
    },
  );

  app.post(
    "/api/plugins/:id/sign-in/cancel",
    { schema: { params: idParam, body: harnessSignInCancelInput, response: { 200: harnessSignInSchema } } },
    async (req) => {
      const { login, id, slot, owner } = await signIn(req);
      return harnessSignInDto((await login.cancel(id, owner, req.body.sessionId))!, slot);
    },
  );
}
