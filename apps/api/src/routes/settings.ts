// Settings: the space's time zone, workspaces, credentials (write-only secrets, through the
// engine's store), budget, and the programs this machine has (Settings › About).
import {
  createWorkspace,
  getSpaceSettings,
  getWorkspace,
  isUniqueViolation,
  listWorkspaces,
  setWorkspaceArchived,
  setWorkspaceStatus,
  spaceSpendSince,
  updateSpace,
  updateSpaceSettings,
  updateWorkspace,
  withLandlordDb,
} from "@polvo/db";
import type { TenantDb, Workspace } from "@polvo/db";
import type { SecretValue } from "@polvo/kernel";
import {
  budgetPatch,
  budgetSchema,
  credentialCreateInput,
  credentialSchema,
  credentialUpdateInput,
  harnessCheckSchema,
  setupStatusQuery,
  spaceSettingsPatch,
  spaceSettingsSchema,
  workspaceCheckSchema,
  workspaceCreateInput,
  workspacePatchInput,
  workspaceSchema,
} from "@polvo/shared";
import type { BudgetDto, WorkspaceCheckDto } from "@polvo/shared";
import { sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { credentialDto, microusd, spaceSettingsDto, workspaceDto } from "../dto/map.js";
import { inSpace, spaceOf } from "../http/context.js";
import { conflict, invalid, notFound } from "../http/errors.js";
import { checkOk, expandHome, folderProblem, githubHttpsUrl, isNewFolderPath, makeEmptyProject, problemOf } from "../settings/folders.js";
import { spaceRefOf } from "./instance.js";

const idParam = z.object({ id: z.uuid() });

/** The space limit is weekly (architecture 7.6); the DTO speaks monthly. Converted at 52/12. */
const WEEKS_PER_MONTH = 52 / 12;
/** "No limit" has no column value; this cap stands for it and reads back as null. */
const NO_LIMIT_MICROUSD = 100_000_000_000;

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

async function budgetOf(db: TenantDb, timezone: string): Promise<BudgetDto> {
  const s = await getSpaceSettings(db);
  const start = await db.execute<{ start: Date }>(
    sql`select (date_trunc('month', now() at time zone ${timezone}) at time zone ${timezone}) as start`,
  );
  const since = new Date(start.rows[0]!.start);
  const spent = await spaceSpendSince(db, since);
  const est = await db.execute<{ e: boolean }>(
    sql`select exists(select 1 from runs where cost_estimated and created_at >= ${since.toISOString()}::timestamptz) as e`,
  );
  return {
    monthlyLimitUsd: s.weekCapMicrousd >= NO_LIMIT_MICROUSD ? null : cents((s.weekCapMicrousd / 1_000_000) * WEEKS_PER_MONTH),
    perRunLimitUsd: s.runCapMicrousd >= NO_LIMIT_MICROUSD ? null : s.runCapMicrousd / 1_000_000,
    spentThisMonthUsd: spent / 1_000_000,
    estimated: Boolean(est.rows[0]?.e),
    byAgent: await spendByAgent(db, since),
  };
}

/** Each agent's spend since `since` (its runs plus its `spend` rows), largest first. */
async function spendByAgent(db: TenantDb, since: Date): Promise<BudgetDto["byAgent"]> {
  const at = since.toISOString();
  const res = await db.execute<{ agent_id: string; total: string }>(sql`
    select x.agent_id, sum(x.m)::bigint as total from (
      select agent_id, cost_microusd + tool_cost_microusd as m from runs
        where agent_id is not null and created_at >= ${at}::timestamptz
      union all
      select agent_id, microusd as m from spend
        where agent_id is not null and created_at >= ${at}::timestamptz
    ) x
    group by x.agent_id
    having sum(x.m) > 0
    order by total desc, x.agent_id`);
  return res.rows.map((r) => ({ agentId: r.agent_id, spentUsd: Number(r.total) / 1_000_000 }));
}

/** A zone both the browser (`Intl`) and Postgres know, or a refusal. */
async function checkTimezone(db: TenantDb, tz: string): Promise<void> {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    await db.execute(sql`select now() at time zone ${tz}`);
  } catch {
    throw invalid("That time zone is not known. Pick one from the list.");
  }
}

/** Can polvo open this workspace now? A failed or missing one is prepared again first. */
async function checkWorkspace(ctx: RouteContext, req: FastifyRequest, w: Workspace): Promise<WorkspaceCheckDto> {
  const { engine, log } = ctx.deps;
  const space = spaceOf(req);
  if (w.status === "cloning")
    return { ok: false, message: "polvo is still copying it over.", fix: "Give it a minute and check again." };
  if (w.status !== "ready") {
    if (w.sourceKind === "clone") {
      // A clone can take minutes: start it again and let the list show when it is ready.
      await inSpace(req, (db) => setWorkspaceStatus(db, w.id, "cloning", null));
      void engine.sessions.prepareWorkspace(space, w.id).catch((err: unknown) => {
        log.warn({ workspaceId: w.id, err: err instanceof Error ? err.message : String(err) }, "workspace clone failed");
      });
      return { ...problemOf(w), message: `${problemOf(w).message} polvo is trying again.`, fix: "Give it a minute and check again. If it still fails, check the address and your connection." };
    }
    const again = await engine.sessions.prepareWorkspace(space, w.id);
    if (!again || again.status !== "ready") return problemOf(again ?? w);
    return checkOk;
  }
  if (w.sourceKind === "path" && w.sourcePath) return (await folderProblem(w.sourcePath)) ?? checkOk;
  return checkOk;
}

export function settingsRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine, credentials, log } = ctx.deps;

  // ── The space's own settings: the time zone schedules read in ─────────────

  app.get("/api/space/settings", { schema: { response: { 200: spaceSettingsSchema } } }, async (req) =>
    spaceSettingsDto(spaceOf(req).timezone, await inSpace(req, getSpaceSettings)),
  );

  app.patch("/api/space/settings", { schema: { body: spaceSettingsPatch, response: { 200: spaceSettingsSchema } } }, async (req) => {
    const space = spaceOf(req);
    const { timezone: tz, mergeMaxLines, mergeMaxFiles, mergeMaxConflictFiles, maxChildren } = req.body;
    // The orchestration numbers: owner-written only (this route); the schema holds the bounds.
    const limits = { mergeMaxLines, mergeMaxFiles, mergeMaxConflictFiles, maxChildren };
    const newTz = tz !== undefined && tz !== space.timezone ? tz : null;
    // Refuse a bad zone before saving anything, so a refused PATCH changes nothing.
    if (newTz !== null) await inSpace(req, (db) => checkTimezone(db, newTz));
    if (Object.values(limits).some((v) => v !== undefined)) await inSpace(req, (db) => updateSpaceSettings(db, limits));
    if (newTz === null) return spaceSettingsDto(space.timezone, await inSpace(req, getSpaceSettings));
    const row = await withLandlordDb((db) => updateSpace(db, space.id, { timezone: newTz }));
    if (!row) throw notFound("That space");
    // Schedules are armed with the zone they were opened in: arm them again in the new one.
    await ctx.deps.automations.closeSpace(space.id);
    await ctx.deps.automations.openSpace(spaceRefOf(row));
    return spaceSettingsDto(row.timezone, await inSpace(req, getSpaceSettings));
  });

  // ── Programs on this machine (Settings › About), for a signed-in owner ────

  app.get(
    "/api/programs",
    { config: { space: "none" }, schema: { querystring: setupStatusQuery, response: { 200: z.object({ items: z.array(harnessCheckSchema) }) } } },
    async (req) => ({ items: await ctx.deps.harnessProbe({ recheck: req.query.recheck === "1" }) }),
  );

  // ── Workspaces ────────────────────────────────────────────────────────────

  app.get("/api/workspaces", { schema: { response: { 200: z.object({ items: z.array(workspaceSchema) }) } } }, async (req) => ({
    items: (await inSpace(req, (db) => listWorkspaces(db))).map(workspaceDto),
  }));

  app.post("/api/workspaces", { schema: { body: workspaceCreateInput, response: { 201: workspaceSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const b = req.body;
    const sourcePath = b.source.kind === "path" ? expandHome(b.source.path) : null;
    if (b.source.kind === "path" && sourcePath) {
      if (isNewFolderPath(b.source.path)) {
        try {
          await makeEmptyProject(sourcePath, b.defaultBranch);
        } catch (err) {
          log.warn({ err: err instanceof Error ? err.message : String(err) }, "new workspace folder failed");
          throw invalid(`polvo couldn't make the folder ${sourcePath}. Pick a folder you made yourself instead.`);
        }
      }
    }
    // A GitHub folder clones, fetches and pushes with the GitHub plugin's token, when there is one.
    const cloneUrl = b.source.kind === "clone" ? githubHttpsUrl(b.source.url) : null;
    const credentialId = cloneUrl ? await engine.sessions.gitCredentialFor(space, cloneUrl) : null;
    let row;
    try {
      row = await inSpace(req, (db) =>
        createWorkspace(
          db,
          b.source.kind === "path"
            ? { name: b.name, sourceKind: "path", sourcePath: sourcePath ?? b.source.path, baseBranch: b.defaultBranch }
            : {
                name: b.name,
                sourceKind: "clone",
                cloneUrl: cloneUrl!,
                baseBranch: b.defaultBranch,
                ...(credentialId ? { cloneCredentialId: credentialId, pushCredentialId: credentialId } : {}),
              },
        ),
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
        log.warn({ workspaceId: id, err: err instanceof Error ? err.message : String(err) }, "workspace clone failed");
      });
    }
    return reply.code(201).send(workspaceDto(row));
  });

  app.patch("/api/workspaces/:id", { schema: { params: idParam, body: workspacePatchInput, response: { 200: workspaceSchema } } }, async (req) => {
    try {
      const row = await inSpace(req, async (db) => {
        const w = await getWorkspace(db, req.params.id);
        if (!w || w.archivedAt) throw notFound("That workspace");
        return updateWorkspace(db, w.id, {
          ...(req.body.name !== undefined ? { name: req.body.name } : {}),
          ...(req.body.defaultBranch !== undefined ? { baseBranch: req.body.defaultBranch } : {}),
          // Owner-written only: no tool or agent config holds it. Empty means none (null).
          ...(req.body.checkCommand !== undefined ? { checkCommand: req.body.checkCommand || null } : {}),
        });
      });
      return workspaceDto(row!);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A workspace with that name exists already.");
      throw err;
    }
  });

  app.post("/api/workspaces/:id/check", { schema: { params: idParam, response: { 200: workspaceCheckSchema } } }, async (req) => {
    const w = await inSpace(req, (db) => getWorkspace(db, req.params.id));
    if (!w || w.archivedAt) throw notFound("That workspace");
    return checkWorkspace(ctx, req, w);
  });

  app.delete("/api/workspaces/:id", { schema: { params: idParam } }, async (req, reply) => {
    const row = await inSpace(req, async (db) => {
      const w = await getWorkspace(db, req.params.id);
      if (!w || w.archivedAt) return null;
      // Agents that started there start with no workspace from now on.
      await db.execute(sql`update agents set default_workspace_id = null, updated_at = now() where default_workspace_id = ${w.id}`);
      return setWorkspaceArchived(db, w.id, true);
    });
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
    try {
      const meta = await credentials.update(space, current.id, {
        ...(req.body.name !== undefined ? { label: req.body.name } : {}),
        ...(req.body.allowedHosts !== undefined ? { allowedHosts: req.body.allowedHosts } : {}),
        ...(req.body.secret !== undefined ? { secret: secretValueOf(current.type, req.body.secret) } : {}),
      });
      if (!meta) throw notFound("That login");
      return credentialDto(meta);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A login with that name exists already.");
      throw err;
    }
  });

  app.delete("/api/credentials/:id", { schema: { params: idParam } }, async (req, reply) => {
    const gone = await credentials.delete(spaceOf(req), req.params.id);
    if (!gone) throw notFound("That login");
    return reply.code(204).send();
  });

  // ── Budget ────────────────────────────────────────────────────────────────

  app.get("/api/budget", { schema: { response: { 200: budgetSchema } } }, (req) =>
    inSpace(req, (db) => budgetOf(db, spaceOf(req).timezone)),
  );

  app.patch("/api/budget", { schema: { body: budgetPatch, response: { 200: budgetSchema } } }, (req) =>
    inSpace(req, async (db) => {
      const b = req.body;
      await updateSpaceSettings(db, {
        ...(b.monthlyLimitUsd !== undefined
          ? { weekCapMicrousd: b.monthlyLimitUsd === null ? NO_LIMIT_MICROUSD : microusd(b.monthlyLimitUsd / WEEKS_PER_MONTH) }
          : {}),
        ...(b.perRunLimitUsd !== undefined
          ? { runCapMicrousd: b.perRunLimitUsd === null ? NO_LIMIT_MICROUSD : microusd(b.perRunLimitUsd) }
          : {}),
      });
      return budgetOf(db, spaceOf(req).timezone);
    }),
  );
}
