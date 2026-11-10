// Settings: workspaces, credentials (write-only secrets, through the engine's store), budget.
import {
  createWorkspace,
  getSpaceSettings,
  getWorkspace,
  isUniqueViolation,
  listWorkspaces,
  setWorkspaceArchived,
  spaceSpendSince,
  updateSpaceSettings,
  updateWorkspace,
} from "@polvo/db";
import type { TenantDb } from "@polvo/db";
import type { SecretValue } from "@polvo/kernel";
import {
  budgetPatch,
  budgetSchema,
  credentialCreateInput,
  credentialSchema,
  credentialUpdateInput,
  workspaceCreateInput,
  workspacePatchInput,
  workspaceSchema,
} from "@polvo/shared";
import type { BudgetDto } from "@polvo/shared";
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { credentialDto, microusd, workspaceDto } from "../dto/map.js";
import { inSpace, spaceOf } from "../http/context.js";
import { conflict, invalid, notFound } from "../http/errors.js";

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
    byAgent: [],
  };
}

export function settingsRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine, credentials, log } = ctx.deps;

  // ── Workspaces ────────────────────────────────────────────────────────────

  app.get("/api/workspaces", { schema: { response: { 200: z.object({ items: z.array(workspaceSchema) }) } } }, async (req) => ({
    items: (await inSpace(req, (db) => listWorkspaces(db))).map(workspaceDto),
  }));

  app.post("/api/workspaces", { schema: { body: workspaceCreateInput, response: { 201: workspaceSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const b = req.body;
    let row;
    try {
      row = await inSpace(req, (db) =>
        createWorkspace(
          db,
          b.source.kind === "path"
            ? { name: b.name, sourceKind: "path", sourcePath: b.source.path, baseBranch: b.defaultBranch }
            : { name: b.name, sourceKind: "clone", cloneUrl: b.source.url, baseBranch: b.defaultBranch },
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
        });
      });
      return workspaceDto(row!);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("A workspace with that name exists already.");
      throw err;
    }
  });

  app.delete("/api/workspaces/:id", { schema: { params: idParam } }, async (req, reply) => {
    const row = await inSpace(req, async (db) => {
      const w = await getWorkspace(db, req.params.id);
      if (!w || w.archivedAt) return null;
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
    try {
      const meta = await credentials.create(spaceOf(req), {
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
