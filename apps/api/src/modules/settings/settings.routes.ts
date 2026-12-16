// Settings: the space's time zone, workspaces, credentials (write-only secrets, through the
// engine's store), budget, and the programs this machine has (Settings › About).
import {
  archiveWorkspace,
  createWorkspace,
  getMainAgent,
  getSpaceSettings,
  getWorkspace,
  isUniqueViolation,
  listWorkspaces,
  setWorkspaceStatus,
  hasEstimatedCostSince,
  isTimezoneKnown,
  monthStart,
  spaceSpendSince,
  spendByAgentSince,
  updateSpace,
  updateSpaceSettings,
  updateWorkspace,
  writeAudit,
} from "@polvo/db";
import { CREDENTIAL_PROXY_PROVIDERS, CREDENTIAL_PROXY_SPECS, isBlockedManagementPath, isRecord, matchCredentialProxyProvider } from "@polvo/base";
import type { SpaceRef } from "@polvo/kernel";
import type { Workspace } from "@polvo/db";
import type { SecretValue } from "@polvo/kernel";
import {
  budgetPatch,
  budgetSchema,
  credentialCreateInput,
  credentialSchema,
  credentialUpdateInput,
  folderBrowseQuery,
  folderBrowseSchema,
  GITHUB_PLUGIN_ID,
  harnessCheckSchema,
  setupStatusQuery,
  spaceSettingsPatch,
  spaceSettingsSchema,
  workspaceCheckSchema,
  workspaceCreateInput,
  workspacePatchInput,
  workspaceSavedSchema,
  workspaceSchema,
} from "@polvo/shared";
import type { BudgetDto, CredentialProxyConfig, CredentialUpdateInput, WorkspaceCheckDto } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { credentialDto, credentialProxyOf, microusd, spaceSettingsDto, workspaceDto } from "../../dto/map.js";
import { requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";
import { conflict, invalid, notFound } from "../../http/errors.js";
import { browseFolders } from "./folder-browse.js";
import { CLONE_FIX, checkOk, expandHome, folderProblem, folderProblemOf, cloneAddress, isNewFolderPath, makeEmptyProject, problemOf } from "./folders.js";
import { spaceRefOf } from "../../spaces.js";

const idParam = z.object({ id: z.uuid() });

/** The space limit is weekly (architecture 7.6); the DTO speaks monthly. Converted at 52/12. */
const WEEKS_PER_MONTH = 52 / 12;
/** "No limit" has no column value; this cap stands for it and reads back as null. */
const NO_LIMIT_MICROUSD = 100_000_000_000;

/** A member may not replace, re-scope, rename or delete the GitHub bot token from Settings › Logins. */
const GITHUB_TOKEN_OWNER_ONLY = "Only the space's owner can change the GitHub token.";

const cents = (usd: number) => Math.round(usd * 100) / 100;

/** The secret as the store takes it. `oauth` is stored as a `token`; `basic` is `user:password`. */
export function secretValueOf(type: string, secret: string): SecretValue {
  switch (type) {
    case "api_key":
    case "bearer":
      return { type, value: secret };
    case "oauth":
    case "token":
      return { type: "token", value: secret };
    case "basic": {
      const at = secret.indexOf(":");
      if (at <= 0) throw invalid('A basic login is written "username:password".');
      return { type: "basic", username: secret.slice(0, at), password: secret.slice(at + 1) };
    }
    default:
      throw invalid("That kind of login cannot be changed here.");
  }
}

async function budgetOf(space: SpaceRef, timezone: string): Promise<BudgetDto> {
  const s = await getSpaceSettings(space);
  // The first of this month, 00:00 in the space's zone.
  const since = monthStart(timezone);
  const spent = await spaceSpendSince(space, since);
  const byAgent = await spendByAgentSince(space, since);
  return {
    monthlyLimitUsd: s.weekCapMicrousd >= NO_LIMIT_MICROUSD ? null : cents((s.weekCapMicrousd / 1_000_000) * WEEKS_PER_MONTH),
    perRunLimitUsd: s.runCapMicrousd >= NO_LIMIT_MICROUSD ? null : s.runCapMicrousd / 1_000_000,
    spentThisMonthUsd: spent / 1_000_000,
    estimated: await hasEstimatedCostSince(space, since),
    byAgent: byAgent.map((r) => ({ agentId: r.agentId, spentUsd: r.microusd / 1_000_000 })),
  };
}

/** A zone both the browser (`Intl`) and the database know, or a refusal. */
async function checkTimezone(space: SpaceRef, tz: string): Promise<void> {
  let known: boolean;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    known = await isTimezoneKnown(space, tz);
  } catch {
    // ignore: a zone Intl or the database refuses is not known, and the answer says so
    known = false;
  }
  if (!known) throw invalid("That time zone is not known. Pick one from the list.");
}

/** A folder as the screen gets it: with why its last prepare failed, in plain words. */
const folderDto = (w: Workspace) => workspaceDto(w, folderProblemOf(w));

/** Can polvo open this workspace now? A failed or missing one is prepared again first. */
async function checkWorkspace(ctx: RouteContext, req: FastifyRequest, w: Workspace): Promise<WorkspaceCheckDto> {
  const { engine, log } = ctx.deps;
  const space = spaceOf(req);
  if (w.status === "cloning")
    return { ok: false, message: "polvo is still copying it over.", fix: "Give it a minute and check again." };
  if (w.status !== "ready") {
    if (w.sourceKind === "clone") {
      // A clone can take minutes: start it again and let the list show when it is ready.
      await setWorkspaceStatus(spaceOf(req), w.id, "cloning", null);
      void engine.sessions.prepareWorkspace(space, w.id).catch((err: unknown) => {
        log.warn({ err, workspaceId: w.id }, "workspace clone failed");
      });
      const p = problemOf(w);
      // A known cause keeps its own fix ("add a first commit"); git's own failures get the generic one.
      const fix = p.fix === CLONE_FIX ? "Give it a minute and check again. If it still fails, check the address and your connection." : p.fix;
      return { ...p, message: `${p.message} polvo is trying again.`, fix };
    }
    const again = await engine.sessions.prepareWorkspace(space, w.id);
    if (!again || again.status !== "ready") return problemOf(again ?? w);
    return checkOk;
  }
  if (w.sourceKind === "path" && w.sourcePath)
    return (await folderProblem(w.sourcePath, ctx.deps.config.hostEnv)) ?? checkOk;
  return checkOk;
}

/** "OpenRouter or OpenAI": the providers the proxy serves, by name. */
const PROXIED_PROVIDERS = CREDENTIAL_PROXY_PROVIDERS.map((p) => CREDENTIAL_PROXY_SPECS[p].label).join(" or ");

/**
 * A new target branch is checked against the folder's remote before it is saved (#227): one the
 * remote does not have is refused, as a chat's own target is, since every new conversation there
 * would fail to start. One polvo cannot check (the remote cannot be read: offline, a login refused;
 * or the folder is still being copied over) is saved with the returned warning, so a folder can
 * still be set up without the network. A plain folder has no branches to check.
 */
async function targetBranchWarning(ctx: RouteContext, space: SpaceRef, w: Workspace, branch: string): Promise<string | null> {
  if (branch === w.baseBranch) return null;
  if (w.status === "ready" && !w.baseBranch) return null;
  const unchecked = (cause: string) =>
    `Saved, but polvo could not check that "${branch}" exists: ${cause}. If it does not, new conversations in "${w.name}" will not start.`;
  if (w.status !== "ready") return unchecked("the folder is not ready yet");
  const check = await ctx.deps.engine.sessions.checkBaseBranch(space, w.id, branch);
  if (check.state === "found") return null;
  if (check.state === "missing")
    throw invalid(`"${w.name}" has no branch "${branch}" on its remote. Make the branch there first, or pick one it has.`, {
      reason: "branch_not_found",
    });
  return unchecked(check.cause);
}

/**
 * Refuses proxy settings a key must not have (#330): any on a plugin's key (only free keys are ever
 * proxied); any on a key whose type and domains match no provider, which no run is ever handed
 * (#406: stored, they would show as limits that limit nothing); and, on a key of a provider, a
 * listed route that manages the account or its billing. The proxy refuses those paths anyway; the
 * screen should never show them as enabled. `kept`: the settings are the stored ones, so the way
 * out is to remove them.
 */
function proxyRefusal(
  key: { pluginId: string | null; type: string; allowedHosts: readonly string[] | null },
  proxy: CredentialProxyConfig | null | undefined,
  o: { kept?: boolean } = {},
): void {
  if (!proxy) return;
  if (key.pluginId !== null) throw invalid("A plugin's key is used by its plugin only, so it takes no proxy settings.");
  const provider = matchCredentialProxyProvider(key);
  if (!provider)
    throw invalid(
      `Only a key for ${PROXIED_PROVIDERS} goes through polvo's proxy, and this key's type or domains are not one: ` +
        (o.kept ? "remove its proxy settings first (proxy: null)." : "it takes no proxy settings."),
    );
  const blocked = (proxy.allowedRoutes ?? []).filter((r) => isBlockedManagementPath(provider, r.slice(r.indexOf(" ") + 1)));
  if (blocked.length > 0)
    throw invalid(
      `Routes that manage the account or its billing cannot be enabled on a ${CREDENTIAL_PROXY_SPECS[provider].label} key: ${blocked.join(", ")}.`,
    );
}

/** A credential's config with `proxy` replaced (or removed, for null); every other field kept. */
function configWithProxy(config: unknown, proxy: CredentialProxyConfig | null): Record<string, unknown> {
  const { proxy: _old, ...rest } = isRecord(config) ? config : {};
  return proxy ? { ...rest, proxy } : rest;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The fields whose change writes a `credential.updated` audit row (a new name alone does not). */
const AUDITED_FIELDS: ReadonlySet<string> = new Set(["allowedHosts", "proxy", "secret"]);

/** The fields a credential PATCH changes, by their wire names (a given secret always counts). */
function changedFieldsOf(
  current: { label: string; allowedHosts: string[] | null },
  b: CredentialUpdateInput,
  proxyBefore: CredentialProxyConfig | null,
): string[] {
  const changed = {
    name: b.name !== undefined && b.name !== current.label,
    allowedHosts: b.allowedHosts !== undefined && !sameJson(b.allowedHosts, current.allowedHosts ?? []),
    proxy: b.proxy !== undefined && !sameJson(b.proxy, proxyBefore),
    secret: b.secret !== undefined,
  };
  return Object.entries(changed).filter(([, on]) => on).map(([field]) => field);
}

/** The space's settings as the wire has them, with the main agent resolved. */
async function settingsOf(space: SpaceRef, timezone: string) {
  const settings = await getSpaceSettings(space);
  return spaceSettingsDto(timezone, settings, (await getMainAgent(space))?.id ?? null);
}

export function settingsRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine, credentials, log } = ctx.deps;

  // ── The space's own settings: the time zone schedules read in ─────────────

  app.get("/api/space/settings", { schema: { response: { 200: spaceSettingsSchema } } }, async (req) =>
    settingsOf(spaceOf(req), spaceOf(req).timezone),
  );

  app.patch("/api/space/settings", { schema: { body: spaceSettingsPatch, response: { 200: spaceSettingsSchema } } }, async (req) => {
    const space = spaceOf(req);
    const { timezone: tz, mergeMaxLines, mergeMaxFiles, mergeMaxConflictFiles, maxChildren, protectProduction } = req.body;
    // The orchestration numbers and production protection: owner-written only (this route).
    if (protectProduction !== undefined)
      await requireSpaceOwner(req, "Only the space's owner can change production protection.");
    const limits = { mergeMaxLines, mergeMaxFiles, mergeMaxConflictFiles, maxChildren, protectProduction };
    const newTz = tz !== undefined && tz !== space.timezone ? tz : null;
    // Refuse a bad zone before saving anything, so a refused PATCH changes nothing.
    if (newTz !== null) await checkTimezone(spaceOf(req), newTz);
    if (Object.values(limits).some((v) => v !== undefined)) await updateSpaceSettings(spaceOf(req), limits);
    if (protectProduction !== undefined)
      await writeAudit(spaceOf(req), {
        actor: { kind: "owner", ref: userOf(req).id },
        action: "space.protect_production",
        target: space.id,
        detail: { on: protectProduction },
      });
    if (newTz === null) return settingsOf(spaceOf(req), space.timezone);
    const row = await updateSpace(space.id, { timezone: newTz });
    if (!row) throw notFound("That space");
    // Schedules are armed with the zone they were opened in: arm them again in the new one.
    await ctx.deps.automations.closeSpace(space.id);
    await ctx.deps.automations.openSpace(spaceRefOf(row));
    return settingsOf(spaceOf(req), row.timezone);
  });

  // ── Programs on this machine (Settings › About), for a signed-in owner ────

  app.get(
    "/api/programs",
    { config: { space: "none" }, schema: { querystring: setupStatusQuery, response: { 200: z.object({ items: z.array(harnessCheckSchema) }) } } },
    async (req) => ({ items: await ctx.deps.harnessProbe({ recheck: req.query.recheck === "1" }) }),
  );

  // ── Workspaces ────────────────────────────────────────────────────────────

  app.get("/api/workspaces", { schema: { response: { 200: z.object({ items: z.array(workspaceSchema) }) } } }, async (req) => ({
    items: (await listWorkspaces(spaceOf(req))).map((w) => folderDto(w)),
  }));

  // The folder picker of "A folder I have" (#626): folders on this computer, the owner's alone.
  app.get("/api/workspaces/browse", { schema: { querystring: folderBrowseQuery, response: { 200: folderBrowseSchema } } }, async (req) => {
    await requireSpaceOwner(req, "Only the space's owner can look at folders on this computer.");
    const showHidden = req.query.showHidden === "1" || req.query.showHidden === "true";
    return browseFolders(req.query.path, showHidden, ctx.deps.config.hostEnv);
  });

  app.post("/api/workspaces", { schema: { body: workspaceCreateInput, response: { 201: workspaceSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const b = req.body;
    // A folder on this computer is the owner's to add: it makes the app read that path.
    if (b.source.kind === "path") await requireSpaceOwner(req, "Only the space's owner can add a folder from this computer.");
    const hostEnv = ctx.deps.config.hostEnv;
    const sourcePath = b.source.kind === "path" ? expandHome(b.source.path, hostEnv) : null;
    if (b.source.kind === "path" && sourcePath) {
      if (isNewFolderPath(b.source.path)) {
        try {
          await makeEmptyProject(sourcePath, b.defaultBranch, hostEnv);
        } catch (err) {
          log.warn({ err }, "new workspace folder failed");
          throw invalid(`polvo couldn't make the folder ${sourcePath}. Pick a folder you made yourself instead.`);
        }
      }
    }
    // A GitHub folder clones, fetches and pushes with the GitHub plugin's token, when there is one.
    const address = b.source.kind === "clone" ? cloneAddress(b.source.url) : null;
    if (address && "problem" in address) throw invalid(address.problem);
    const cloneUrl = address?.url ?? null;
    const credentialId = cloneUrl ? await engine.sessions.gitCredentialFor(space, cloneUrl) : null;
    let row;
    try {
      row = await createWorkspace(
        space,
        b.source.kind === "path"
          ? { name: b.name, sourceKind: "path", sourcePath: sourcePath ?? b.source.path, baseBranch: b.defaultBranch }
          : {
              name: b.name,
              sourceKind: "clone",
              cloneUrl: cloneUrl!,
              baseBranch: b.defaultBranch,
              ...(credentialId ? { cloneCredentialId: credentialId, pushCredentialId: credentialId } : {}),
            },
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A workspace with that name exists already.");
      throw err;
    }
    if (b.source.kind === "path") {
      row = (await engine.sessions.prepareWorkspace(space, row.id)) ?? row;
    } else {
      // A clone can take minutes: answer now (`cloning`), let the list show when it is ready.
      const id = row.id;
      void engine.sessions.prepareWorkspace(space, id).catch((err: unknown) => {
        log.warn({ err, workspaceId: id }, "workspace clone failed");
      });
    }
    return reply.code(201).send(folderDto(row));
  });

  app.patch("/api/workspaces/:id", { schema: { params: idParam, body: workspacePatchInput, response: { 200: workspaceSavedSchema } } }, async (req) => {
    try {
      const space = spaceOf(req);
      const w = await getWorkspace(space, req.params.id);
      if (!w || w.archivedAt) throw notFound("That workspace");
      // Pull requests that go out with no card are the space owner's call, like an agent's
      // "Work without asking", and the audit log says who switched it and when.
      const unasked = req.body.openPrsUnasked;
      const unaskedChanged = unasked !== undefined && unasked !== w.openPrsUnasked;
      if (unaskedChanged)
        await requireSpaceOwner(req, "Only the space's owner can change whether pull requests open without asking.");
      const warning =
        req.body.defaultBranch !== undefined ? await targetBranchWarning(ctx, space, w, req.body.defaultBranch) : null;
      const row = await updateWorkspace(space, w.id, {
        ...(req.body.name !== undefined ? { name: req.body.name } : {}),
        ...(req.body.defaultBranch !== undefined ? { baseBranch: req.body.defaultBranch } : {}),
        // Owner-written only: no tool or agent config holds it. Empty means none (null).
        ...(req.body.checkCommand !== undefined ? { checkCommand: req.body.checkCommand || null } : {}),
        ...(unaskedChanged ? { openPrsUnasked: unasked } : {}),
      });
      if (unaskedChanged)
        await writeAudit(space, {
          actor: { kind: "owner", ref: userOf(req).id },
          action: "workspace.open_prs_unasked",
          target: w.id,
          detail: { on: unasked },
        });
      return { ...folderDto(row!), warning };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A workspace with that name exists already.");
      throw err;
    }
  });

  app.post("/api/workspaces/:id/check", { schema: { params: idParam, response: { 200: workspaceCheckSchema } } }, async (req) => {
    const w = await getWorkspace(spaceOf(req), req.params.id);
    if (!w || w.archivedAt) throw notFound("That workspace");
    return checkWorkspace(ctx, req, w);
  });

  app.delete("/api/workspaces/:id", { schema: { params: idParam } }, async (req, reply) => {
    // Agents that started there start with no workspace from now on.
    const row = await archiveWorkspace(spaceOf(req), req.params.id);
    if (!row) throw notFound("That workspace");
    return reply.code(204).send();
  });

  // ── Credentials (write-only) ──────────────────────────────────────────────

  app.get("/api/credentials", { schema: { response: { 200: z.object({ items: z.array(credentialSchema) }) } } }, async (req) => ({
    items: (await credentials.list(spaceOf(req))).map(credentialDto),
  }));

  app.post("/api/credentials", { schema: { body: credentialCreateInput, response: { 201: credentialSchema } } }, async (req, reply) => {
    const b = req.body;
    const space = spaceOf(req);
    proxyRefusal({ pluginId: b.pluginId, type: b.type, allowedHosts: b.allowedHosts }, b.proxy);
    try {
      // A plugin's login preset (Slack's bot token) fills the same slot as its own plugin page.
      const loginSlot = b.pluginId !== null ? ctx.deps.kernel.facts(b.pluginId)?.loginSlot : undefined;
      if (b.pluginId !== null && loginSlot) {
        const slot = await credentials.setSlot(space, {
          pluginId: b.pluginId,
          slot: loginSlot,
          label: b.name,
          secret: { type: "token", value: b.secret },
        });
        const meta = (await credentials.update(space, slot.id, { allowedHosts: b.allowedHosts })) ?? slot;
        return reply.code(201).send(credentialDto(meta));
      }
      if (b.pluginId !== null)
        throw invalid("Add keys for that plugin in Plugins, on the plugin's own page.");
      const meta = await credentials.create(space, {
        label: b.name,
        secret: secretValueOf(b.type, b.secret),
        allowedHosts: b.allowedHosts,
        ...(b.proxy ? { config: { proxy: b.proxy } } : {}),
      });
      return reply.code(201).send(credentialDto(meta));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A login with that name exists already.");
      throw err;
    }
  });

  app.patch("/api/credentials/:id", { schema: { params: idParam, body: credentialUpdateInput, response: { 200: credentialSchema } } }, async (req) => {
    const space = spaceOf(req);
    const current = await credentials.get(space, req.params.id);
    if (!current) throw notFound("That login");
    // The GitHub bot token is the owner's alone, as on the GitHub page (its secret, its hosts, its name).
    if (current.pluginId === GITHUB_PLUGIN_ID) await requireSpaceOwner(req, GITHUB_TOKEN_OWNER_ONLY);
    const b = req.body;
    const actor = { kind: "owner" as const, ref: userOf(req).id };
    try {
      // Decided on the row as the update's transaction holds it (#406): the checks see the domains
      // it is written with, and the config keeps every field another write saved since `current`.
      const meta = await credentials.update(space, current.id, (row) => {
        // Proxy settings and domains are checked together: moving a key onto a provider's domains
        // checks the routes it already lists against that provider.
        const proxyBefore = credentialProxyOf(row);
        const proxy = b.proxy !== undefined ? b.proxy : proxyBefore;
        if (b.allowedHosts !== undefined || b.proxy !== undefined)
          proxyRefusal({ pluginId: row.pluginId, type: row.type, allowedHosts: b.allowedHosts ?? row.allowedHosts }, proxy, {
            kept: b.proxy === undefined,
          });
        const changed = changedFieldsOf(row, b, proxyBefore);
        return {
          ...(b.name !== undefined ? { label: b.name } : {}),
          ...(b.allowedHosts !== undefined ? { allowedHosts: b.allowedHosts } : {}),
          ...(b.proxy !== undefined ? { config: configWithProxy(row.config, b.proxy) } : {}),
          ...(b.secret !== undefined ? { secret: secretValueOf(row.type, b.secret) } : {}),
          // A new secret, where a key may be sent and how agents may use it are the owner's record:
          // the names of the fields changed and the domains, never the secret.
          ...(changed.some((f) => AUDITED_FIELDS.has(f))
            ? {
                audit: {
                  actor,
                  action: "credential.updated",
                  target: row.id,
                  detail: { credentialId: row.id, changedFields: changed, allowedHosts: b.allowedHosts ?? row.allowedHosts ?? [] },
                },
              }
            : {}),
        };
      });
      if (!meta) throw notFound("That login");
      return credentialDto(meta);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A login with that name exists already.");
      throw err;
    }
  });

  app.delete("/api/credentials/:id", { schema: { params: idParam } }, async (req, reply) => {
    const space = spaceOf(req);
    const current = await credentials.get(space, req.params.id);
    if (!current) throw notFound("That login");
    if (current.pluginId === GITHUB_PLUGIN_ID) await requireSpaceOwner(req, GITHUB_TOKEN_OWNER_ONLY);
    const gone = await credentials.delete(space, current.id);
    if (!gone) throw notFound("That login");
    return reply.code(204).send();
  });

  // ── Budget ────────────────────────────────────────────────────────────────

  app.get("/api/budget", { schema: { response: { 200: budgetSchema } } }, (req) =>
    budgetOf(spaceOf(req), spaceOf(req).timezone),
  );

  app.patch("/api/budget", { schema: { body: budgetPatch, response: { 200: budgetSchema } } }, async (req) => {
    const space = spaceOf(req);
    const b = req.body;
    await updateSpaceSettings(space, {
      ...(b.monthlyLimitUsd !== undefined
        ? { weekCapMicrousd: b.monthlyLimitUsd === null ? NO_LIMIT_MICROUSD : microusd(b.monthlyLimitUsd / WEEKS_PER_MONTH) }
        : {}),
      ...(b.perRunLimitUsd !== undefined
        ? { runCapMicrousd: b.perRunLimitUsd === null ? NO_LIMIT_MICROUSD : microusd(b.perRunLimitUsd) }
        : {}),
    });
    return budgetOf(space, space.timezone);
  });
}
