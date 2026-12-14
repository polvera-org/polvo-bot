// The `agent_hire` kind of the change-proposal path (#177): the lead drafts a new agent, when the
// owner asks for one or when work needs a kind of agent the team lacks. The owner approves (the
// agent is created and the lead can delegate to it), rejects (nothing is left behind) or sends it
// back. There is no target before approval; after it, the target is the new agent. A hired agent
// starts with autonomy off, without lead rights, logins or folders (owner's decision 15): the
// owner adds those. Only a lead proposes (decision 16), at most 3 open per space (decision 14).
import { isDeepStrictEqual } from "node:util";

import { getAgent, getSkill, getSpaceSettings, inAgentsTx, listAgents } from "@polvo/db";
import { REDACTED } from "@polvo/engine";
import type { HostTool } from "@polvo/engine";
import { guard } from "@polvo/kernel";
import type { SpaceRef } from "@polvo/kernel";
import {
  CHANGE_PROPOSAL_TITLE_MAX,
  agentInputSchema,
  changeProposalPayloads,
  randomAvatarSeed,
} from "@polvo/shared";
import type { AgentHirePayload } from "@polvo/shared";
import { z } from "zod";

import { createAgentFrom } from "../../create-agent.js";
import type { ApiDeps } from "../../deps.js";
import { microusdOrNull } from "../../dto/map.js";
import { ApiError, conflict, invalid } from "../../http/errors.js";
import type { ChangeProposalService } from "../index.js";
import type { ChangeProposalHandler } from "../types.js";

export interface AgentHireHandlerDeps {
  engine: ApiDeps["engine"];
  kernel: ApiDeps["kernel"];
  log: ApiDeps["log"];
  redactor: ApiDeps["redactor"];
  /** The service's `propose`, read when a tool is called (the service is built from the handlers). */
  propose: ChangeProposalService["propose"];
}

const proposeInput = changeProposalPayloads.agent_hire
  .extend({
    title: z.string().trim().min(1).max(CHANGE_PROPOSAL_TITLE_MAX).optional(),
    supersedesId: z.uuid().optional(),
  })
  .strict();

const usd = (n: number) => `$${n.toFixed(2)}`;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const nameTaken = (name: string) =>
  conflict(`An agent named ${name} already exists. Pick another name.`, { reason: "name_taken" });

export function agentHireHandler(deps: AgentHireHandlerDeps): ChangeProposalHandler<"agent_hire"> {
  const looksSecret = (value: string) => !isDeepStrictEqual(deps.redactor.redactJson(value), value);

  /** The harness and model must be ones this space can run: a switched-on harness plugin's. */
  async function checkProgram(space: SpaceRef, harness: string | null, model: string | null) {
    if (harness === null) {
      if (model !== null) throw invalid("A model needs its harness: name the harness too, or leave both empty.");
      return;
    }
    const enabled = new Set(
      deps.kernel
        .status(space.id)
        .filter((s) => s.enabled)
        .map((s) => s.pluginId),
    );
    const found = deps.kernel
      .registry(space.id)
      .harnesses()
      .find(({ value, pluginId }) => value.id === harness && enabled.has(pluginId));
    if (!found)
      throw invalid(
        `This space cannot run the harness "${harness}": it is unknown or switched off. Pick one of the space's harnesses, or leave it empty for the router.`,
      );
    if (model === null) return;
    let models: { id: string }[];
    try {
      models = await guard(found.pluginId, "harness.models", () => found.value.models());
    } catch {
      throw invalid(`The models of "${harness}" could not be read. Leave the model empty for now.`);
    }
    if (!models.some((m) => m.id === model))
      throw invalid(
        `"${harness}" has no model "${model}". Pick one of: ${models.map((m) => m.id).join(", ") || "none listed"}; or leave it empty.`,
      );
  }

  /** Limits no higher than the owner's own: the space's per-run limit and its weekly limits. */
  async function checkLimits(space: SpaceRef, p: AgentHirePayload) {
    const s = await getSpaceSettings(space);
    const run = microusdOrNull(p.perRunLimitUsd);
    if (run !== null && run > s.runCapMicrousd)
      throw invalid(
        `The per-run limit ${usd(p.perRunLimitUsd!)} is above the space's own (${usd(s.runCapMicrousd / 1e6)}). Lower it, or leave it empty to use the space's.`,
      );
    const week = microusdOrNull(p.weeklyLimitUsd);
    const weekCap = Math.min(s.agentWeekCapMicrousd, s.weekCapMicrousd);
    if (week !== null && week > weekCap)
      throw invalid(
        `The weekly limit ${usd(p.weeklyLimitUsd!)} is above what the space allows an agent (${usd(weekCap / 1e6)}). Lower it, or leave it empty to use the space's.`,
      );
  }

  const handler: ChangeProposalHandler<"agent_hire"> = {
    kind: "agent_hire",
    tools: [],
    async validate(space, _targetId, payload) {
      for (const [where, text] of [
        ["The name", payload.name],
        ["The description", payload.job],
        ["The system prompt", payload.instructions],
        ["The gap", payload.gap],
      ] as const) {
        if (text.includes(REDACTED))
          throw invalid(`${where} holds "${REDACTED}", the mark shown where a secret is hidden. Leave it out.`);
        if (looksSecret(text))
          throw invalid(
            `${where} holds what looks like a secret (a key, token or password). Leave it out: the owner adds logins in Settings, never in a draft.`,
          );
      }
      if (!payload.instructions.trim()) throw invalid("The system prompt can't be empty.");
      if ((await listAgents(space)).some((a) => sameName(a.name, payload.name)))
        throw nameTaken(payload.name);
      await checkProgram(space, payload.harness, payload.model);
      for (const id of new Set(payload.skills))
        if (!(await getSkill(space, id)))
          throw invalid(`There is no skill with the id ${id}. List the space's skills and use their ids.`);
      await checkLimits(space, payload);
    },
    readTarget() {
      return Promise.resolve(null);
    },
    async describe(space, proposal) {
      const p = changeProposalPayloads.agent_hire.parse(proposal.payload);
      const skills = await Promise.all(
        p.skills.map(async (id) => (await getSkill(space, id))?.name ?? "a deleted skill"),
      );
      const limit = (n: number | null) => (n === null ? "the space's" : usd(n));
      const hired = proposal.targetId ? await getAgent(space, proposal.targetId) : null;
      const lines = [
        `Gap: ${p.gap}`,
        `New agent: ${p.name}`,
        ...(p.job ? [`Description: ${p.job}`] : []),
        `Harness: ${p.harness ?? "the router decides"}; model: ${p.model ?? "the router decides"}`,
        `Skills: ${skills.length ? skills.join(", ") : "none"}`,
        `Limits: ${limit(p.perRunLimitUsd)} per run, ${limit(p.weeklyLimitUsd)} a week`,
        "Starts with autonomy off, cannot lead, and has no logins or folders.",
      ];
      return {
        summaryLines: lines,
        ...(hired && !hired.deletedAt ? { agentName: hired.name } : {}),
      };
    },
    asks(_space, { payload }) {
      return Promise.resolve(
        `Approving creates the agent ${payload.name}, on the proposing lead's team. It starts with autonomy off and no logins or folders: add those yourself.`,
      );
    },
    async apply(space, _targetId, payload, by) {
      // Never from the payload: whatever the draft held, a hire starts without these.
      const input = agentInputSchema.parse({
        name: payload.name,
        job: payload.job,
        instructions: payload.instructions,
        harness: payload.harness,
        model: payload.model,
        skills: payload.skills,
        perRunLimitUsd: payload.perRunLimitUsd,
        weeklyLimitUsd: payload.weeklyLimitUsd,
        // The space has its lead already, so a new agent gets a random look (`newAvatarSeed`),
        // picked here: no read outside the transaction while it is open.
        avatarSeed: randomAvatarSeed(),
        directChat: true,
        canLead: false,
        autonomy: false,
      });
      const created = await inAgentsTx(space, async (tx) => {
        // Read again in the transaction: a name taken since the proposal fails cleanly.
        if ([...(await tx.agentNames()).values()].some((n) => sameName(n, payload.name)))
          throw nameTaken(payload.name);
        const lead = by.proposerAgentId ? await tx.getAgent(by.proposerAgentId) : null;
        if (!lead || lead.deletedAt)
          throw conflict("The lead that proposed this hire no longer exists.", { reason: "proposer_missing" });
        const agent = await createAgentFrom(space, deps, input, {
          autonomy: false,
          actorId: by.userId,
          folders: { defaultWorkspaceId: null, extras: [] },
          tx,
        });
        await tx.addDelegationEdge(lead.id, agent.id);
        return agent;
      });
      // After commit: the agent works without its chat, which also opens on first use.
      await created.openChat().catch((err: unknown) =>
        deps.log.warn({ err, spaceId: space.id, agentId: created.id }, "agent hire: could not open the new agent's chat"),
      );
      return { targetId: created.id, appliedVersion: created.id };
    },
  };

  const refused = (message: string) => ({ ok: false as const, status: "refused" as const, message });
  /** The proposer is a lead: an agent with lead rights, in its own top-level chat. */
  const isLead = async (space: SpaceRef, agentId: string, depth: number) => {
    if (depth !== 0) return false;
    const agent = await getAgent(space, agentId);
    return !!agent && !agent.deletedAt && agent.canLead;
  };
  const tools: HostTool[] = [
    {
      name: "propose_hire",
      description:
        "Propose hiring a new agent for your team: name, job (one line), instructions (its system prompt), harness and model (or null for the router), skills (ids), perRunLimitUsd and weeklyLimitUsd (or null for the space's), and gap: the need it fills that no current agent covers. Use it when the owner asks for an agent, or when work needs a kind of agent your team lacks. Nothing is created until the owner approves; a hired agent starts with autonomy off and no logins or folders. Answer a sent-back proposal with a revision (supersedesId).",
      input: proposeInput,
      available: (scope) => isLead(scope.space, scope.agentId, scope.depth),
      async call(input, { scope }) {
        if (!(await isLead(scope.space, scope.agentId, scope.depth)))
          return refused("Only the lead proposes hires, from its own chat. Ask the lead if the team needs a new agent.");
        const parsed = proposeInput.safeParse(input);
        if (!parsed.success)
          return refused(
            `The proposal is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}.`,
          );
        const { title, supersedesId, ...payload } = parsed.data;
        if (title && (title.includes(REDACTED) || looksSecret(title)))
          return refused("The title holds what looks like a secret. Leave it out.");
        try {
          const proposal = await deps.propose(
            scope.space,
            {
              kind: "agent_hire",
              targetId: null,
              title: title ?? `Hire ${payload.name}`.slice(0, CHANGE_PROPOSAL_TITLE_MAX),
              reason: payload.gap,
              payload,
              sourceThreadId: scope.threadId ?? undefined,
              supersedesId,
            },
            { proposerAgentId: scope.agentId, proposerRunId: scope.runId },
          );
          return { ok: true, output: { ...proposal, note: "Nothing is created until the owner approves." } };
        } catch (err) {
          if (err instanceof ApiError) return refused(err.message);
          throw err;
        }
      },
    },
  ];
  handler.tools = tools;
  return handler;
}
