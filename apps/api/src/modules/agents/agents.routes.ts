// Agents, the agent editor's options and its writing help (AGT-4).
import { inAgentsTx, isUniqueViolation, listAgents, pgErrorCode, withAgents } from "@polvo/db";
import type { AgentOps, PromptVersion } from "@polvo/db";
import type { AgentPatch as DbAgentPatch } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import {
  agentDraftInput,
  agentEditorOptions,
  agentHelpResult,
  agentInputSchema,
  agentPatchSchema,
  agentReviseInput,
  agentSchema,
  POLVO_AVATAR_SEED,
  promptVersionSchema,
  promptVersionsSchema,
  randomAvatarSeed,
  syncTraits,
  traitsInInstructions,
} from "@polvo/shared";
import type { AgentDtoOutput as AgentDto, AgentEditorOptions } from "@polvo/shared";
import { z } from "zod";

import type { FastifyRequest } from "fastify";

import { auditAutonomy, autonomyByDefault, autonomyRefusal } from "../../agent-autonomy.js";
import type { RouteContext, ZApp } from "../../app.js";
import type { ApiDeps } from "../../deps.js";
import { loadAgentDto } from "../../dto/load.js";
import { microusdOrNull } from "../../dto/map.js";
import { isSpaceOwner, requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";
import { assistFailure, conflict, invalid, notFound } from "../../http/errors.js";
import { agentSlugOf, rehashAgent } from "../../market/service.js";
import { programOptions } from "./programs.js";

const idParam = z.object({ id: z.uuid() });

const promptVersionDto = (v: PromptVersion) =>
  promptVersionSchema.parse({ ...v, createdAt: v.createdAt.toISOString() });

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
 * "Work without asking" in a create or patch body (design 9.3). Changing it is the space owner's
 * alone. On is refused, with the reason, for a program that cannot: never stored and ignored.
 * Checked whenever the setting or the harness changes, so a Claude agent that works without
 * asking cannot be moved to Cursor with it still on.
 */
function requireDiagnosticsOwner(req: FastifyRequest) {
  return requireSpaceOwner(req, "Only the space's owner can change whether an agent can read diagnostics.");
}

async function auditDiagnostics(tx: AgentOps, req: FastifyRequest, agentId: string, on: boolean) {
  await tx.writeAudit({ actor: { kind: "owner", ref: userOf(req).id }, action: "agent.diagnostics", target: agentId, detail: { on } });
}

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

/**
 * The look of an agent made without one: the space's first live agent is Polvo itself (the seed
 * `polvo`, the lagoon octopus of the app icon); every later one a random seed, so a new agent is a
 * new character rather than one its name happens to hash to. Renaming never changes it.
 */
async function newAvatarSeed(space: SpaceRef): Promise<string> {
  if ((await listAgents(space)).length === 0) return POLVO_AVATAR_SEED;
  return randomAvatarSeed();
}

export function agentRoutes(app: ZApp, ctx: RouteContext): void {
  const { market, deps } = ctx;

  app.get("/api/agents", { schema: { response: { 200: z.object({ items: z.array(agentSchema) }) } } }, async (req) => {
    const space = spaceOf(req);
    const items: AgentDto[] = [];
    for (const a of await listAgents(space)) {
      const dto = await loadAgentDto(space, a.id, market);
      if (dto) items.push(dto);
    }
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
    if (b.canReadDiagnostics) await requireDiagnosticsOwner(req);
    const autonomy = b.autonomy ?? autonomyByDefault(deps, spaceOf(req), b.harness, { owner: await isSpaceOwner(req) });
    await checkAutonomy(req, deps, { want: autonomy, current: false, harness: b.harness, harnessChanged: false });
    const avatarSeed = b.avatarSeed ?? (await newAvatarSeed(spaceOf(req)));
    const id = await grantsOrInvalid(() =>
      inAgentsTx(spaceOf(req), async (tx) => {
        const base = b.slug ?? agentSlugOf(b.name);
        let created = null;
        for (let n = 1; n < 20 && !created; n++) {
          const slug = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
          try {
            created = await tx.attempt(() =>
              tx.createAgent({
                name: b.name,
                slug,
                description: b.job,
                instructions,
                harness: b.harness,
                model: b.model,
                allowedTools: b.allowedTools,
                avatarSeed,
                directChat: b.directChat,
                defaultWorkspaceId: folders.defaultWorkspaceId,
                runCapMicrousd: microusdOrNull(b.perRunLimitUsd),
                weekCapMicrousd: microusdOrNull(b.weeklyLimitUsd),
                characterStyle: b.characterStyle,
                characterLook: b.characterLook,
                voiceId: b.voiceId,
                // The owner's own act (design 12.5): only this route, the patch, setup and the
                // first install of the core main agent (`market/install.ts`) write it.
                ...(b.canLead !== undefined ? { canLead: b.canLead } : {}),
                ...(autonomy ? { autonomy: true } : {}),
                ...(b.canReadDiagnostics ? { canReadDiagnostics: true } : {}),
              }),
            );
          } catch (err) {
            if (!isUniqueViolation(err) || b.slug) throw err;
          }
        }
        if (!created) throw conflict("Pick another name for the agent.");
        await tx.setAgentSkills(created.id, b.skills);
        await tx.setAgentCredentials(created.id, b.credentialIds);
        await tx.setAgentWorkspaces(created.id, folders.extras, folders.defaultWorkspaceId);
        if (b.canReadDiagnostics) await auditDiagnostics(tx, req, created.id, true);
        if (autonomy) await auditAutonomy(tx, deps, userOf(req).id, created.id, true, b.harness);
        return created.id;
      }),
    );
    // A chat agent's thread exists from the start, so it shows in the chat list at once.
    if (b.directChat) await deps.engine.threads.open(spaceOf(req), id);
    const dto = await loadAgentDto(spaceOf(req), id, market);
    return reply.code(201).send(dto!);
  });

  app.get("/api/agents/:id", { schema: { params: idParam, response: { 200: agentSchema } } }, async (req) => {
    const dto = await loadAgentDto(spaceOf(req), req.params.id, market);
    if (!dto) throw notFound("That agent");
    return dto;
  });

  app.patch("/api/agents/:id", { schema: { params: idParam, body: agentPatchSchema, response: { 200: agentSchema } } }, async (req) => {
    const b = req.body;
    // Set inside the transaction when the setting changes, and audited in it.
    const changed: { autonomy: { on: boolean; harness: string | null } | null } = { autonomy: null };
    await grantsOrInvalid(() =>
      inAgentsTx(spaceOf(req), async (tx) => {
        // Locked before the read: the prompt it compares and keeps must be the last committed one.
        await tx.lockAgent(req.params.id);
        const g = await tx.getAgentWithGrants(req.params.id);
        if (!g || g.agent.deletedAt) throw notFound("That agent");
        const diagnostics = b.canReadDiagnostics !== g.agent.canReadDiagnostics ? b.canReadDiagnostics : undefined;
        if (diagnostics !== undefined) await requireDiagnosticsOwner(req);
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
          ...(diagnostics !== undefined ? { canReadDiagnostics: diagnostics } : {}),
          ...(b.characterStyle !== undefined ? { characterStyle: b.characterStyle } : {}),
          ...(b.characterLook !== undefined ? { characterLook: b.characterLook } : {}),
          ...(b.voiceId !== undefined ? { voiceId: b.voiceId } : {}),
        };
        if (Object.keys(patch).length) await tx.updateAgent(g.agent.id, patch);
        // One history for the owner's edits and approved proposals: the prompt before is kept.
        if (patch.instructions !== undefined)
          await tx.recordPromptVersion({
            agentId: g.agent.id,
            previousInstructions: g.agent.instructions,
            nextInstructions: patch.instructions,
            source: "owner",
            createdBy: userOf(req).id,
          });
        if (b.skills !== undefined) await tx.setAgentSkills(g.agent.id, b.skills);
        if (b.credentialIds !== undefined) await tx.setAgentCredentials(g.agent.id, b.credentialIds);
        if (folders) await tx.setAgentWorkspaces(g.agent.id, folders.extras, folders.defaultWorkspaceId);
        await rehashAgent(tx, g.agent.id);
        if (diagnostics !== undefined) await auditDiagnostics(tx, req, g.agent.id, diagnostics);
        if (changed.autonomy) await auditAutonomy(tx, deps, userOf(req).id, g.agent.id, changed.autonomy.on, changed.autonomy.harness);
      }),
    );
    // Shown in chat now: its thread exists (opening is idempotent).
    if (b.directChat === true) await deps.engine.threads.open(spaceOf(req), req.params.id);
    const dto = await loadAgentDto(spaceOf(req), req.params.id, market);
    if (!dto) throw notFound("That agent");
    return dto;
  });

  // The saved system prompts of an agent, newest first (the editor's History).
  app.get("/api/agents/:id/prompt-versions", { schema: { params: idParam, response: { 200: promptVersionsSchema } } }, async (req) => {
    const items = await withAgents(spaceOf(req), async (ops) => {
      const agent = await ops.getAgent(req.params.id);
      if (!agent || agent.deletedAt) throw notFound("That agent");
      return ops.listPromptVersions(agent.id);
    });
    return { items: items.map(promptVersionDto) };
  });

  // Restoring a saved prompt is the owner's: it adds a new version (nothing is rewritten) and
  // makes the agent work from that text on its next run.
  app.post(
    "/api/agents/:id/prompt-versions/:versionId/rollback",
    { schema: { params: idParam.extend({ versionId: z.uuid() }), response: { 200: agentSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can restore an earlier system prompt.");
      await inAgentsTx(spaceOf(req), async (tx) => {
        await tx.lockAgent(req.params.id);
        const agent = await tx.getAgent(req.params.id);
        if (!agent || agent.deletedAt) throw notFound("That agent");
        const target = await tx.getPromptVersion(agent.id, req.params.versionId);
        if (!target) throw notFound("That version");
        if (target.instructions === agent.instructions)
          throw conflict("The agent already works from this version.", { reason: "no_change" });
        const added = await tx.recordPromptVersion({
          agentId: agent.id,
          previousInstructions: agent.instructions,
          nextInstructions: target.instructions,
          source: "rollback",
          note: `Rolled back to v${target.version}`,
          createdBy: userOf(req).id,
        });
        await tx.updateAgent(agent.id, { instructions: target.instructions });
        await rehashAgent(tx, agent.id);
        await tx.writeAudit({
          actor: { kind: "owner", ref: userOf(req).id },
          action: "agent.prompt.rollback",
          target: agent.id,
          detail: { toVersion: target.version, newVersion: added.version, versionId: added.id },
        });
      });
      const dto = await loadAgentDto(spaceOf(req), req.params.id, market);
      if (!dto) throw notFound("That agent");
      return dto;
    },
  );

  // The space's main agent: routines and channels ask it, and team lines start from it.
  app.post("/api/agents/:id/main", { schema: { params: idParam, response: { 200: agentSchema } } }, async (req) => {
    await market.makeMain(spaceOf(req), req.params.id);
    const dto = await loadAgentDto(spaceOf(req), req.params.id, market);
    if (!dto) throw notFound("That agent");
    return dto;
  });

  app.delete("/api/agents/:id", { schema: { params: idParam } }, async (req, reply) => {
    await inAgentsTx(spaceOf(req), async (tx) => {
      const g = await tx.getAgentWithGrants(req.params.id);
      if (!g || g.agent.deletedAt) throw notFound("That agent");
      if ((await tx.countActiveRuns(g.agent.id)) > 0)
        throw conflict(`${g.agent.name} is working right now. Stop its run first, then delete it.`, { reason: "busy" });
      const gone = await tx.deleteAgent(g.agent.id);
      if (!gone) throw notFound("That agent");
      // Archived with it, every chat: they stay readable and take no new messages.
      await tx.archiveAgentThreads(gone.id);
    });
    // After the row: a plugin that keeps something per agent (the Voice calls plugin) drops it.
    deps.kernel.events.emit("agent.deleted", { spaceId: spaceOf(req).id, agentId: req.params.id });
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
      canManageDiagnostics: await isSpaceOwner(req),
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
