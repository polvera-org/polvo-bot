// Agents, the agent editor's options and its writing help (AGT-4).
import {
  createAgent,
  deleteAgent,
  getAgentWithGrants,
  archiveAgentThreads,
  isUniqueViolation,
  listAgents,
  pgErrorCode,
  setAgentCredentials,
  setAgentSkills,
  setAgentWorkspaces,
  updateAgent,
  writeAudit,
} from "@polvo/db";
import type { AgentPatch as DbAgentPatch, TenantDb } from "@polvo/db";
import { autonomyUnsupported } from "@polvo/engine";
import { guard } from "@polvo/kernel";
import type { SpaceRef } from "@polvo/kernel";
import type { AssistResult } from "@polvo/router";
import {
  agentDraftInput,
  agentEditorOptions,
  agentHelpResult,
  agentInputSchema,
  agentPatchSchema,
  agentReviseInput,
  agentSchema,
  syncTraits,
  traitsInInstructions,
} from "@polvo/shared";
import type { AgentDtoOutput as AgentDto, AgentEditorOptions, AgentProgramOption } from "@polvo/shared";
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { FastifyRequest } from "fastify";

import type { RouteContext, ZApp } from "../app.js";
import type { ApiDeps } from "../deps.js";
import { agentDto, microusdOrNull } from "../dto/map.js";
import { inSpace, inSpaceTx, requireSpaceOwner, spaceOf, userOf } from "../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../http/errors.js";
import { agentSlugOf, rehashAgent } from "../market/service.js";
import type { Market } from "../market/service.js";

const idParam = z.object({ id: z.uuid() });

export async function loadAgentDto(db: TenantDb, id: string, market: Market): Promise<AgentDto | null> {
  const g = await getAgentWithGrants(db, id);
  if (!g || g.agent.deletedAt) return null;
  return agentDto(g.agent, g, { updateAvailable: market.updateAvailable("agent", g.agent) });
}

/**
 * The default folder and the extra ones from a create or patch body (design: multi-folder).
 * A null default is scratch: the agent starts in a scratch folder and every listed folder is an
 * extra. `workspaceIds` lists every folder; with no default in the body, the current one stays when
 * it is listed, else the first one becomes it. Only `defaultWorkspaceId`: the extras stay.
 * Undefined: the body changes neither.
 */
export function foldersOf(
  b: { defaultWorkspaceId?: string | null; workspaceIds?: string[] },
  current: { defaultWorkspaceId: string | null; extraWorkspaceIds: string[] } = { defaultWorkspaceId: null, extraWorkspaceIds: [] },
): { defaultWorkspaceId: string | null; extras: string[] } | undefined {
  if (b.workspaceIds === undefined) {
    if (b.defaultWorkspaceId === undefined) return undefined;
    const d = b.defaultWorkspaceId;
    return { defaultWorkspaceId: d, extras: current.extraWorkspaceIds.filter((id) => id !== d) };
  }
  const ids = [...new Set(b.workspaceIds)];
  const keep = current.defaultWorkspaceId && ids.includes(current.defaultWorkspaceId) ? current.defaultWorkspaceId : null;
  const d = b.defaultWorkspaceId !== undefined ? b.defaultWorkspaceId : (keep ?? ids[0] ?? null);
  return { defaultWorkspaceId: d, extras: ids.filter((id) => id !== d) };
}

/** A failed help call: no key is 503 `not_configured`; anything else is the model's fault. */
export function assistFailure(r: Extract<AssistResult, { ok: false }>): ApiError {
  if (r.reason === "unavailable")
    return new ApiError(
      "not_configured",
      "Writing help needs an OpenRouter key, and none is set. Write it yourself, or add a key in Settings.",
    );
  if (r.reason === "invalid_input") return invalid("That is too long for the helper. Shorten it and try again.");
  return new ApiError("upstream_error", "The helper did not answer. Try again, or write it by hand.");
}

/** Maps a foreign-key violation (unknown skill, credential or workspace id) to a 400. */
async function grantsOrInvalid<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (pgErrorCode(err) === "23503") throw invalid("A skill, login or workspace in the request does not exist.");
    if (isUniqueViolation(err)) throw conflict("An agent with that name exists already.");
    throw err;
  }
}

/**
 * Why "Work without asking" cannot be on with this program, or null when it can (design 9.3).
 * "Polvo picks" (no harness) is allowed: the run's gate decides after the harness is picked, so a
 * run on Claude Code works without asking and a run on a harness without the capability asks as
 * usual and says so in the chat.
 */
export function autonomyRefusal(deps: ApiDeps, space: SpaceRef, harnessId: string | null): string | null {
  if (!harnessId) return null;
  const h = deps.kernel.registry(space.id).harnesses().find((x) => x.value.id === harnessId)?.value;
  if (!h) return `The harness "${harnessId}" is switched off in this space. Switch it on in Plugins first.`;
  return h.capabilities.autonomy === true ? null : autonomyUnsupported(h.name);
}

/**
 * "Work without asking" in a create or patch body (design 9.3). Changing it is the space owner's
 * alone. On is refused, with the reason, for a program that cannot: never stored and ignored.
 * Checked whenever the setting or the harness changes, so a Claude agent that works without
 * asking cannot be moved to Cursor with it still on.
 */
async function checkAutonomy(
  req: FastifyRequest,
  deps: ApiDeps,
  o: { want: boolean; current: boolean; harness: string | null; harnessChanged: boolean },
): Promise<void> {
  if (o.want !== o.current)
    await requireSpaceOwner(req, "Only the space's owner can change whether an agent works without asking.");
  if (!o.want || (o.want === o.current && !o.harnessChanged)) return;
  const why = autonomyRefusal(deps, spaceOf(req), o.harness);
  if (why) throw invalid(why, { reason: "autonomy_unavailable" });
}

/** The setting of a new agent whose body leaves it out: on unless refused or not the owner's act. */
async function autonomyByDefault(req: FastifyRequest, deps: ApiDeps, harness: string | null): Promise<boolean> {
  if (autonomyRefusal(deps, spaceOf(req), harness)) return false;
  return requireSpaceOwner(req, "").then(
    () => true,
    (err: unknown) => {
      if (err instanceof ApiError && err.code === "forbidden") return false;
      throw err;
    },
  );
}

/**
 * Every change of the setting is in the space's audit log, with who and on which harness. Written
 * in the transaction that changes it: the change and its row are stored together or not at all.
 */
async function auditAutonomy(db: TenantDb, deps: ApiDeps, req: FastifyRequest, agentId: string, on: boolean, harness: string | null) {
  await writeAudit(db, {
    actor: { kind: "owner", ref: userOf(req).id },
    action: "agent.autonomy",
    target: agentId,
    detail: deps.redactor.redactJson({ on, harness }),
  });
}

/** Runs of this agent that have not ended (its own chat, an automation, or work handed to it). */
async function activeRuns(db: TenantDb, agentId: string): Promise<number> {
  const r = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from runs where agent_id = ${agentId} and status in ('queued', 'running')`,
  );
  return r.rows[0]?.n ?? 0;
}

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
      } catch {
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
        autonomy: h.capabilities.autonomy === true,
        autonomyReason: h.capabilities.autonomy === true ? null : autonomyUnsupported(h.name),
      });
    }
  }
  return out;
}

export function agentRoutes(app: ZApp, ctx: RouteContext): void {
  const { market, deps } = ctx;

  app.get("/api/agents", { schema: { response: { 200: z.object({ items: z.array(agentSchema) }) } } }, async (req) => {
    const items = await inSpace(req, async (db) => {
      const out: AgentDto[] = [];
      for (const a of await listAgents(db)) {
        const dto = await loadAgentDto(db, a.id, market);
        if (dto) out.push(dto);
      }
      return out;
    });
    return { items };
  });

  app.post("/api/agents", { schema: { body: agentInputSchema, response: { 201: agentSchema } } }, async (req, reply) => {
    const b = req.body;
    // The chosen traits are kept as the style block of the instructions (shared `agentStyle.ts`).
    const instructions = b.traits.length
      ? syncTraits(b.instructions, traitsInInstructions(b.instructions), b.traits)
      : b.instructions;
    const folders = foldersOf(b) ?? { defaultWorkspaceId: null, extras: [] };
    // On by default (owner's decision, 2026-11-23) where the harness allows it and the space's
    // owner is the one creating it; a member's new agent asks until the owner turns it on.
    const autonomy = b.autonomy ?? (await autonomyByDefault(req, deps, b.harness));
    await checkAutonomy(req, deps, { want: autonomy, current: false, harness: b.harness, harnessChanged: false });
    const id = await grantsOrInvalid(() =>
      inSpaceTx(req, async (db) => {
        const base = b.slug ?? agentSlugOf(b.name);
        let created = null;
        for (let n = 1; n < 20 && !created; n++) {
          const slug = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
          try {
            await db.execute("savepoint agent_slug");
            created = await createAgent(db, {
              name: b.name,
              slug,
              description: b.job,
              instructions,
              harness: b.harness,
              model: b.model,
              allowedTools: b.allowedTools,
              avatarSeed: b.avatarSeed,
              directChat: b.directChat,
              defaultWorkspaceId: folders.defaultWorkspaceId,
              runCapMicrousd: microusdOrNull(b.perRunLimitUsd),
              weekCapMicrousd: microusdOrNull(b.weeklyLimitUsd),
              // The owner's own act (design 12.5): only this route, the patch and setup write it.
              ...(b.canLead !== undefined ? { canLead: b.canLead } : {}),
              ...(autonomy ? { autonomy: true } : {}),
            });
          } catch (err) {
            if (!isUniqueViolation(err) || b.slug) throw err;
            await db.execute("rollback to savepoint agent_slug");
          }
        }
        if (!created) throw conflict("Pick another name for the agent.");
        await setAgentSkills(db, created.id, b.skills);
        await setAgentCredentials(db, created.id, b.credentialIds);
        await setAgentWorkspaces(db, created.id, folders.extras, folders.defaultWorkspaceId);
        if (autonomy) await auditAutonomy(db, deps, req, created.id, true, b.harness);
        return created.id;
      }),
    );
    // A chat agent's thread exists from the start, so it shows in the chat list at once.
    if (b.directChat) await deps.engine.threads.open(spaceOf(req), id);
    const dto = await inSpace(req, (db) => loadAgentDto(db, id, market));
    return reply.code(201).send(dto!);
  });

  app.get("/api/agents/:id", { schema: { params: idParam, response: { 200: agentSchema } } }, async (req) => {
    const dto = await inSpace(req, (db) => loadAgentDto(db, req.params.id, market));
    if (!dto) throw notFound("That agent");
    return dto;
  });

  app.patch("/api/agents/:id", { schema: { params: idParam, body: agentPatchSchema, response: { 200: agentSchema } } }, async (req) => {
    const b = req.body;
    // Set inside the transaction when the setting changes, and audited in it.
    const changed: { autonomy: { on: boolean; harness: string | null } | null } = { autonomy: null };
    await grantsOrInvalid(() =>
      inSpaceTx(req, async (db) => {
        const g = await getAgentWithGrants(db, req.params.id);
        if (!g || g.agent.deletedAt) throw notFound("That agent");
        const autonomy = b.autonomy ?? g.agent.autonomy;
        const harness = b.harness !== undefined ? b.harness : g.agent.harness;
        await checkAutonomy(req, deps, {
          want: autonomy,
          current: g.agent.autonomy,
          harness,
          harnessChanged: harness !== g.agent.harness,
        });
        if (autonomy !== g.agent.autonomy) changed.autonomy = { on: autonomy, harness };
        const text = b.instructions ?? g.agent.instructions;
        const instructions = b.traits !== undefined ? syncTraits(text, traitsInInstructions(text), b.traits) : b.instructions;
        const folders = foldersOf(b, { defaultWorkspaceId: g.agent.defaultWorkspaceId, extraWorkspaceIds: g.extraWorkspaceIds });
        const patch: DbAgentPatch = {
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.job !== undefined ? { description: b.job } : {}),
          ...(instructions !== undefined && instructions !== g.agent.instructions ? { instructions } : {}),
          ...(b.harness !== undefined ? { harness: b.harness } : {}),
          ...(b.model !== undefined ? { model: b.model } : {}),
          ...(folders ? { defaultWorkspaceId: folders.defaultWorkspaceId } : {}),
          ...(b.allowedTools !== undefined ? { allowedTools: b.allowedTools } : {}),
          ...(b.avatarSeed !== undefined ? { avatarSeed: b.avatarSeed } : {}),
          ...(b.directChat !== undefined ? { directChat: b.directChat } : {}),
          ...(b.perRunLimitUsd !== undefined ? { runCapMicrousd: microusdOrNull(b.perRunLimitUsd) } : {}),
          ...(b.weeklyLimitUsd !== undefined ? { weekCapMicrousd: microusdOrNull(b.weeklyLimitUsd) } : {}),
          ...(b.canLead !== undefined ? { canLead: b.canLead } : {}),
          ...(changed.autonomy ? { autonomy: changed.autonomy.on } : {}),
        };
        if (Object.keys(patch).length) await updateAgent(db, g.agent.id, patch);
        if (b.skills !== undefined) await setAgentSkills(db, g.agent.id, b.skills);
        if (b.credentialIds !== undefined) await setAgentCredentials(db, g.agent.id, b.credentialIds);
        if (folders) await setAgentWorkspaces(db, g.agent.id, folders.extras, folders.defaultWorkspaceId);
        await rehashAgent(db, g.agent.id);
        if (changed.autonomy) await auditAutonomy(db, deps, req, g.agent.id, changed.autonomy.on, changed.autonomy.harness);
      }),
    );
    // Shown in chat now: its thread exists (opening is idempotent).
    if (b.directChat === true) await deps.engine.threads.open(spaceOf(req), req.params.id);
    const dto = await inSpace(req, (db) => loadAgentDto(db, req.params.id, market));
    if (!dto) throw notFound("That agent");
    return dto;
  });

  app.delete("/api/agents/:id", { schema: { params: idParam } }, async (req, reply) => {
    await inSpaceTx(req, async (db) => {
      const g = await getAgentWithGrants(db, req.params.id);
      if (!g || g.agent.deletedAt) throw notFound("That agent");
      if ((await activeRuns(db, g.agent.id)) > 0)
        throw conflict(`${g.agent.name} is working right now. Stop its run first, then delete it.`, { reason: "busy" });
      const gone = await deleteAgent(db, g.agent.id);
      if (!gone) throw notFound("That agent");
      // Archived with it, every chat: they stay readable and take no new messages.
      await archiveAgentThreads(db, gone.id);
    });
    return reply.code(204).send();
  });

  // ── Editor ────────────────────────────────────────────────────────────────

  app.get("/api/agent-editor/options", { schema: { response: { 200: agentEditorOptions } } }, async (req): Promise<AgentEditorOptions> => {
    const space = spaceOf(req);
    const tools = deps.kernel
      .registry(space.id)
      .tools()
      // Only what the engine would grant a run (runner: a tool with no surface, or "agent").
      .filter(({ value: t }) => !t.surface || t.surface.includes("agent"))
      .map(({ value: t }) => ({
        id: t.name,
        label: t.title,
        description: t.description,
        needsLogin: (t.credentialSlots?.length ?? 0) > 0,
        alwaysOn: t.everyAgent === true,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const host = deps.engine.runs.autonomyHost();
    return {
      tools,
      programs: await programOptions(deps, space),
      autonomy: { available: host === null, reason: host },
    };
  });

  app.post("/api/agent-editor/draft", { schema: { body: agentDraftInput, response: { 200: agentHelpResult } } }, async (req) => {
    const r = await deps.assist.draftInstructions({
      role: `${req.body.name}: ${req.body.job}`,
      traits: req.body.traitLines,
    });
    if (!r.ok) throw assistFailure(r);
    return { instructions: r.text, summary: `A first version for ${req.body.name}, from its job and traits.` };
  });

  app.post("/api/agent-editor/revise", { schema: { body: agentReviseInput, response: { 200: agentHelpResult } } }, async (req) => {
    const r = await deps.assist.reviseInstructions({ instructions: req.body.instructions, request: req.body.request });
    if (!r.ok) throw assistFailure(r);
    return { instructions: r.text, summary: `Revised: ${req.body.request}` };
  });
}
