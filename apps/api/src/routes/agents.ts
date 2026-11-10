// Agents, the agent editor's options and its writing help (AGT-4).
import {
  createAgent,
  deleteAgent,
  getAgentWithGrants,
  getThreadByAgent,
  isUniqueViolation,
  listAgents,
  pgErrorCode,
  setAgentCredentials,
  setAgentSkills,
  setThreadArchived,
  updateAgent,
} from "@polvo/db";
import type { AgentPatch as DbAgentPatch, TenantDb } from "@polvo/db";
import type { AssistResult } from "@polvo/router";
import {
  agentDraftInput,
  agentHelpResult,
  agentInputSchema,
  agentPatchSchema,
  agentReviseInput,
  agentSchema,
  agentToolOption,
} from "@polvo/shared";
import type { AgentDto } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { agentDto, microusdOrNull } from "../dto/map.js";
import { inSpace, inSpaceTx, spaceOf } from "../http/context.js";
import { ApiError, conflict, invalid, notFound } from "../http/errors.js";
import { agentSlugOf, rehashAgent } from "../market/service.js";
import type { Market } from "../market/service.js";

const idParam = z.object({ id: z.uuid() });

export async function loadAgentDto(db: TenantDb, id: string, market: Market): Promise<AgentDto | null> {
  const g = await getAgentWithGrants(db, id);
  if (!g || g.agent.deletedAt) return null;
  return agentDto(g.agent, g, { updateAvailable: market.updateAvailable("agent", g.agent) });
}

/** A failed help call: no key is 503 `not_configured`; anything else is the model's fault. */
export function assistFailure(r: Extract<AssistResult, { ok: false }>): ApiError {
  if (r.reason === "unavailable")
    return new ApiError("not_configured", "Writing help needs a model key on the server (POLVO_OPENROUTER_API_KEY).");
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
              instructions: b.instructions,
              harness: b.harness,
              model: b.model,
              allowedTools: b.allowedTools,
              avatarSeed: b.avatarSeed,
              directChat: b.directChat,
              defaultWorkspaceId: b.defaultWorkspaceId,
              runCapMicrousd: microusdOrNull(b.perRunLimitUsd),
              weekCapMicrousd: microusdOrNull(b.weeklyLimitUsd),
            });
          } catch (err) {
            if (!isUniqueViolation(err) || b.slug) throw err;
            await db.execute("rollback to savepoint agent_slug");
          }
        }
        if (!created) throw conflict("Pick another name for the agent.");
        await setAgentSkills(db, created.id, b.skills);
        await setAgentCredentials(db, created.id, b.credentialIds);
        return created.id;
      }),
    );
    // A chat agent's thread exists from the start, so it shows in the chat list at once.
    if (b.directChat) await deps.engine.threads.open(spaceOf(req), id);
    const dto = await inSpace(req, (db) => loadAgentDto(db, id, market));
    return reply.code(201).send({ ...dto!, traits: b.traits });
  });

  app.get("/api/agents/:id", { schema: { params: idParam, response: { 200: agentSchema } } }, async (req) => {
    const dto = await inSpace(req, (db) => loadAgentDto(db, req.params.id, market));
    if (!dto) throw notFound("That agent");
    return dto;
  });

  app.patch("/api/agents/:id", { schema: { params: idParam, body: agentPatchSchema, response: { 200: agentSchema } } }, async (req) => {
    const b = req.body;
    await grantsOrInvalid(() =>
      inSpaceTx(req, async (db) => {
        const g = await getAgentWithGrants(db, req.params.id);
        if (!g || g.agent.deletedAt) throw notFound("That agent");
        const patch: DbAgentPatch = {
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.job !== undefined ? { description: b.job } : {}),
          ...(b.instructions !== undefined ? { instructions: b.instructions } : {}),
          ...(b.harness !== undefined ? { harness: b.harness } : {}),
          ...(b.model !== undefined ? { model: b.model } : {}),
          ...(b.defaultWorkspaceId !== undefined ? { defaultWorkspaceId: b.defaultWorkspaceId } : {}),
          ...(b.allowedTools !== undefined ? { allowedTools: b.allowedTools } : {}),
          ...(b.avatarSeed !== undefined ? { avatarSeed: b.avatarSeed } : {}),
          ...(b.directChat !== undefined ? { directChat: b.directChat } : {}),
          ...(b.perRunLimitUsd !== undefined ? { runCapMicrousd: microusdOrNull(b.perRunLimitUsd) } : {}),
          ...(b.weeklyLimitUsd !== undefined ? { weekCapMicrousd: microusdOrNull(b.weeklyLimitUsd) } : {}),
        };
        if (Object.keys(patch).length) await updateAgent(db, g.agent.id, patch);
        if (b.skills !== undefined) await setAgentSkills(db, g.agent.id, b.skills);
        if (b.credentialIds !== undefined) await setAgentCredentials(db, g.agent.id, b.credentialIds);
        await rehashAgent(db, g.agent.id);
      }),
    );
    const dto = await inSpace(req, (db) => loadAgentDto(db, req.params.id, market));
    if (!dto) throw notFound("That agent");
    return b.traits !== undefined ? { ...dto, traits: b.traits } : dto;
  });

  app.delete("/api/agents/:id", { schema: { params: idParam } }, async (req, reply) => {
    await inSpaceTx(req, async (db) => {
      const gone = await deleteAgent(db, req.params.id);
      if (!gone) throw notFound("That agent");
      const thread = await getThreadByAgent(db, gone.id);
      if (thread) await setThreadArchived(db, thread.id, true);
    });
    return reply.code(204).send();
  });

  // ── Editor ────────────────────────────────────────────────────────────────

  app.get(
    "/api/agent-editor/options",
    { schema: { response: { 200: z.object({ tools: z.array(agentToolOption) }) } } },
    (req) => {
      const tools = deps.kernel
        .registry(spaceOf(req).id)
        .tools()
        .map(({ value: t }) => ({
          id: t.name,
          label: t.title,
          description: t.description,
          needsLogin: (t.credentialSlots?.length ?? 0) > 0,
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
      return { tools };
    },
  );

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
