import {
  agentDraftInput,
  agentInputSchema,
  agentPatchSchema,
  POLVO_AVATAR_SEED,
  randomAvatarSeed,
  agentReviseInput,
} from "@polvo/shared";

import { OWNER } from "../fixtures";
import { agentTools } from "../fixtures/agents";
import { conflict, HttpError, invalid, parse, route } from "../http";
import {
  strip,
  T,
  type AgentRow,
  type CredentialRow,
  type EdgeRow,
  type RunRow,
  type SessionRow,
  type SpaceRow,
  type SkillRow,
  type WorkspaceRow,
} from "../types";
import { draftInstructions, isHelperAvailable, reviseInstructions } from "./agentHelp";
import { leadSkillIds } from "./market";
import { recordPromptVersion } from "./promptVersions";
import { autonomyUnsupported, programOptions } from "./plugins";
import { storeMainAgent } from "./settings";
import { getInSpace, inSpace, items, slugify } from "./util";

/** Writing help takes a moment, and may be off (no key set): the editor must cope with both. */
async function helperGate(ctx: Parameters<typeof inSpace>[0]) {
  await new Promise<void>((done) => ctx.later(900, done));
  if (!isHelperAvailable())
    throw new HttpError("not_configured", "Writing help needs a key that has not been set up.");
}

function checkRefs(
  ctx: Parameters<typeof inSpace>[0],
  v: {
    skills?: string[];
    defaultWorkspaceId?: string | null;
    workspaceIds?: string[];
    credentialIds?: string[];
  },
) {
  const logins = new Set(inSpace<CredentialRow>(ctx, T.credentials).map((c) => c.id));
  if (v.credentialIds?.some((id) => !logins.has(id))) throw invalid("Unknown saved login");
  const skills = new Set(inSpace<SkillRow>(ctx, T.skills).map((s) => s.id));
  if (v.skills?.some((id) => !skills.has(id))) throw invalid("Unknown skill");
  if (v.defaultWorkspaceId)
    getInSpace<WorkspaceRow>(ctx, T.workspaces, v.defaultWorkspaceId, "Workspace");
  for (const id of v.workspaceIds ?? [])
    getInSpace<WorkspaceRow>(ctx, T.workspaces, id, "Workspace");
}

/**
 * As the API: "Work without asking" is refused, with why, for a harness that cannot. "Polvo
 * picks" is allowed; each run decides once its harness is picked.
 */
function checkAutonomy(ctx: Parameters<typeof inSpace>[0], on: boolean, harness: string | null) {
  if (!on || !harness) return;
  const p = programOptions(ctx).find((x) => x.id === harness);
  if (!p?.autonomy) throw invalid(p?.autonomyReason ?? autonomyUnsupported(harness));
}

function canManageDiagnostics(ctx: Parameters<typeof inSpace>[0]): boolean {
  return ctx.db.table<SpaceRow>(T.spaces).get(ctx.space())?.role === "owner";
}

function requireDiagnosticsOwner(ctx: Parameters<typeof inSpace>[0]) {
  if (!canManageDiagnostics(ctx))
    throw new HttpError("forbidden", "Only the space's owner can change whether an agent can read diagnostics.");
}

function withDiagnosticsDefault(agent: AgentRow) {
  return { ...agent, canReadDiagnostics: agent.canReadDiagnostics ?? false };
}

export const routes = [
  route("GET", "/agent-editor/options", (ctx) => ({
    tools: agentTools(),
    canManageDiagnostics: canManageDiagnostics(ctx),
    programs: programOptions(ctx),
    // The mock plays a server inside the workspace container whose self-test passed.
    autonomy: { available: true, reason: null },
  })),

  route("POST", "/agent-editor/draft", async (ctx) => {
    const v = parse(agentDraftInput, ctx.body);
    await helperGate(ctx);
    return {
      instructions: draftInstructions(v.name, v.job, v.traitLines),
      summary: `Written from "${v.job}"${v.traitLines.length ? " and the traits you chose" : ""}.`,
    };
  }),

  route("POST", "/agent-editor/revise", async (ctx) => {
    const v = parse(agentReviseInput, ctx.body);
    await helperGate(ctx);
    return reviseInstructions(v.name, v.instructions, v.request);
  }),

  route("GET", "/agents", (ctx) =>
    items(inSpace<AgentRow>(ctx, T.agents).sort((a, b) => a.name.localeCompare(b.name)).map(withDiagnosticsDefault)),
  ),

  route("GET", "/agents/:id", (ctx) =>
    strip(withDiagnosticsDefault(getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent"))),
  ),

  route(
    "POST",
    "/agents",
    (ctx) => {
      const v = parse(agentInputSchema, ctx.body);
      if (v.canReadDiagnostics) requireDiagnosticsOwner(ctx);
      checkRefs(ctx, v);
      // As the API: left out means on where the harness allows it (the mock plays the owner).
      const autonomy =
        v.autonomy ?? (!v.harness || programOptions(ctx).find((x) => x.id === v.harness)?.autonomy === true);
      checkAutonomy(ctx, autonomy, v.harness);
      const slug = v.slug ?? slugify(v.name);
      if (inSpace<AgentRow>(ctx, T.agents).some((a) => a.slug === slug))
        throw conflict(`An agent called "${slug}" already exists`);
      const now = ctx.now();
      // As the API: no seed → Polvo for the space's first agent, else a random one.
      const live = inSpace<AgentRow>(ctx, T.agents);
      const avatarSeed =
        v.avatarSeed ?? (live.length === 0 ? POLVO_AVATAR_SEED : randomAvatarSeed());
      const row: AgentRow = {
        ...v,
        avatarSeed,
        // Absent: the first listed folder, or Scratch when none (`agentInputSchema`).
        defaultWorkspaceId:
          v.defaultWorkspaceId === undefined ? (v.workspaceIds?.[0] ?? null) : v.defaultWorkspaceId,
        canLead: v.canLead ?? false,
        canReadDiagnostics: v.canReadDiagnostics ?? false,
        autonomy,
        id: ctx.uuid(),
        spaceId: ctx.space(),
        slug,
        isBundled: false,
        bundledVersion: null,
        createdByKind: "user",
        createdById: OWNER.id,
        createdAt: now,
        updatedAt: now,
      };
      return strip(ctx.db.table<AgentRow>(T.agents).insert(row));
    },
    201,
  ),

  route("PATCH", "/agents/:id", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const v = parse(agentPatchSchema, ctx.body);
    if (v.canReadDiagnostics !== undefined && v.canReadDiagnostics !== (agent.canReadDiagnostics ?? false))
      requireDiagnosticsOwner(ctx);
    checkRefs(ctx, v);
    const autonomy = v.autonomy ?? agent.autonomy ?? false;
    const harness = v.harness !== undefined ? v.harness : agent.harness;
    if (v.autonomy !== undefined || v.harness !== undefined) checkAutonomy(ctx, autonomy, harness);
    if (v.instructions !== undefined)
      recordPromptVersion(ctx, agent, v.instructions, { source: "owner" });
    const next = ctx.db.table<AgentRow>(T.agents).update(agent.id, {
      ...v,
      ...(agent.isBundled ? { editedSinceInstall: true } : {}),
      updatedAt: ctx.now(),
    });
    return strip(withDiagnosticsDefault(next ?? agent));
  }),

  // As the API: stored as the main agent, Can lead on, the catalog lead's skills added.
  route("POST", "/agents/:id/main", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    if (!agent.directChat)
      throw conflict(
        "Turn on direct chat for this agent first: the main agent is one you chat with.",
      );
    storeMainAgent(ctx, agent.id);
    const skills = [...agent.skills];
    for (const id of leadSkillIds(ctx)) if (!skills.includes(id)) skills.push(id);
    if (agent.canLead && skills.length === agent.skills.length) return strip(agent);
    const next = ctx.db.table<AgentRow>(T.agents).update(agent.id, {
      canLead: true,
      skills,
      ...(agent.isBundled && skills.length !== agent.skills.length
        ? { editedSinceInstall: true }
        : {}),
      updatedAt: ctx.now(),
    });
    return strip(next ?? agent);
  }),

  route("DELETE", "/agents/:id", (ctx) => {
    const agent = getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "Agent");
    const mine = new Set(
      ctx.db
        .table<SessionRow>(T.sessions)
        .where((s) => s.agentId === agent.id)
        .map((s) => s.id),
    );
    const busy = ctx.db
      .table<RunRow>(T.runs)
      .where(
        (r) => mine.has(r.sessionId) && !["succeeded", "failed", "canceled"].includes(r.status),
      );
    if (busy.length > 0)
      throw conflict(`${agent.name} is working right now. Stop its run first, then delete it.`);
    ctx.db.table<AgentRow>(T.agents).remove(agent.id);
    ctx.db
      .table<EdgeRow>(T.edges)
      .removeWhere((e) => e.fromAgentId === agent.id || e.toAgentId === agent.id);
    return undefined;
  }),
];
