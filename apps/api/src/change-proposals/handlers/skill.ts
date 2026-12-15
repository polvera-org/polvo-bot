// The `skill` kind of the change-proposal path: an agent proposes a new skill or an edit of one
// (name, description, SKILL.md body), the owner approves it as a diff, and only then is it saved.
// Support files (`skills.files`) are never touched.
import {
  getAgent,
  getSkill,
  getSkillByName,
  inAgentsTx,
  isUniqueViolation,
  listAgentIdsUsingSkill,
  listAgentSkills,
} from "@polvo/db";
import type { Skill } from "@polvo/db";
import { REDACTED } from "@polvo/engine";
import type { HostTool } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import {
  CHANGE_PROPOSAL_REASON_MAX,
  CHANGE_PROPOSAL_TITLE_MAX,
  SKILL_BODY_MAX,
  changeProposalPayloads,
  skillInputSchema,
} from "@polvo/shared";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import type { ApiDeps } from "../../deps.js";
import { ApiError, conflict, invalid } from "../../http/errors.js";
import { rehashAgent, rehashSkill, skillContentHash } from "../../market/hashes.js";
import type { ChangeProposalService } from "../index.js";
import type { ChangeProposalHandler, Target } from "../types.js";

export interface SkillHandlerDeps {
  redactor: ApiDeps["redactor"];
  /** The service's `propose`, read when a tool is called (the service is built from the handlers). */
  propose: ChangeProposalService["propose"];
}

const snapshotSchema = z.object({ name: z.string(), description: z.string(), body: z.string() });
type Snapshot = z.infer<typeof snapshotSchema>;

const snapshotOf = (s: Pick<Skill, "name" | "description" | "body">): Snapshot => ({
  name: s.name,
  description: s.description,
  body: s.body,
});

const proposeInput = z.object({
  skill: z.string().trim().min(1).optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  body: z.string().max(SKILL_BODY_MAX).optional(),
  attachToSelf: z.boolean().optional(),
  reason: z.string().trim().min(1).max(CHANGE_PROPOSAL_REASON_MAX),
  title: z.string().trim().min(1).max(CHANGE_PROPOSAL_TITLE_MAX).optional(),
  supersedesId: z.uuid().optional(),
});
const readInput = z.object({ skill: z.string().trim().min(1) });

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const UNKNOWN = "That skill does not exist, or it is not one you can change.";

export function skillHandler(deps: SkillHandlerDeps): ChangeProposalHandler<"skill"> {
  /** Live agents using a skill: what the owner needs to see before it changes under them. */
  async function usedBy(space: SpaceRef, skillId: string) {
    const agents = await Promise.all(
      (await listAgentIdsUsingSkill(space, skillId)).map((id) => getAgent(space, id)),
    );
    return agents.flatMap((a) => (a && !a.deletedAt ? [{ id: a.id, name: a.name }] : []));
  }

  async function readTarget(space: SpaceRef, targetId: string | null): Promise<Target | null> {
    if (targetId === null) return null;
    const skill = await getSkill(space, targetId);
    return skill ? { hash: skillContentHash(skill), snapshot: snapshotOf(skill) } : null;
  }

  /** A skill by name or id, when this agent may change it: attached to it, or the agent leads. */
  async function skillFor(space: SpaceRef, agentId: string, ref: string): Promise<Skill | null> {
    const agent = await getAgent(space, agentId);
    if (!agent || agent.deletedAt) return null;
    const skill = z.uuid().safeParse(ref).success
      ? await getSkill(space, ref)
      : await getSkillByName(space, ref);
    if (!skill) return null;
    if (agent.canLead) return skill;
    return (await listAgentSkills(space, agentId)).some((s) => s.id === skill.id) ? skill : null;
  }

  const looksSecret = (value: string) => !isDeepStrictEqual(deps.redactor.redactJson(value), value);

  const handler: ChangeProposalHandler<"skill"> = {
    kind: "skill",
    tools: [],
    async validate(space, targetId, payload) {
      if ((payload.action === "create") !== (targetId === null))
        throw invalid(
          payload.action === "create" ? "A new skill has no target." : "Changing a skill needs its id.",
        );
      const input = skillInputSchema.safeParse({
        name: payload.name,
        description: payload.description,
        body: payload.body,
      });
      if (!input.success)
        throw invalid(
          `The skill is not valid: ${input.error.issues.map((i) => `${i.path.join(".") || "skill"} ${i.message}`).join("; ")}.`,
        );
      const current = await readTarget(space, targetId);
      const saved = snapshotSchema.safeParse(current?.snapshot);
      // Every field the proposal writes: a secret would end up in the skill every agent reads, and
      // the mark `read_skill` shows in place of one would overwrite the real text if saved.
      for (const [where, field, text] of [
        ["The name", "name", payload.name],
        ["The description", "description", payload.description],
        ["The body", "body", payload.body],
      ] as const) {
        if (text.includes(REDACTED))
          throw invalid(
            `${where} holds "${REDACTED}", the mark shown where a secret is hidden. Saving it would replace the real text. Leave that part as it is.`,
          );
        if (looksSecret(text) && saved.success && saved.data[field] === text)
          throw invalid(
            "The saved skill already holds what looks like a secret, so it can't be changed by proposal. Ask the owner to edit it in Skills.",
          );
        if (looksSecret(text))
          throw invalid(
            `${where} holds what looks like a secret (a key, token or password). Leave it out: the owner adds secrets in Settings, never in a skill.`,
          );
      }
      const same = await getSkillByName(space, input.data.name);
      if (same && same.id !== targetId)
        throw conflict("A skill with that name exists already.", { reason: "name_taken" });
      // Against the fields a proposal writes: the input schema also defaults `files`, which it never touches.
      if (current && isDeepStrictEqual(current.snapshot, snapshotOf(input.data)))
        throw conflict("This proposal changes nothing: the skill already matches it.", {
          reason: "no_change",
        });
    },
    readTarget,
    async describe(space, proposal, current) {
      const payload = changeProposalPayloads.skill.parse(proposal.payload);
      // An open proposal reads against what is saved now, which is what approving would replace.
      const was = snapshotSchema.safeParse(
        proposal.state === "open" && current ? current.snapshot : proposal.beforeSnapshot,
      );
      if (!was.success || proposal.targetId === null) {
        const agent =
          proposal.proposerAgentId && payload.attachToSelf !== false
            ? await getAgent(space, proposal.proposerAgentId)
            : null;
        return {
          summaryLines: [
            `New skill: "${payload.name}"`,
            `Description: ${payload.description}`,
            agent && !agent.deletedAt ? `Given to ${agent.name}` : "Not given to any agent",
          ],
          usedBy: [],
          supportFiles: [],
        };
      }
      const users = await usedBy(space, proposal.targetId);
      const files = (await getSkill(space, proposal.targetId))?.files;
      const supportFiles = Array.isArray(files) ? files.map((f: { path: string }) => f.path) : [];
      const lines = [`Change to skill "${was.data.name}"`];
      if (was.data.name !== payload.name) lines.push(`Name: ${was.data.name} → ${payload.name}`);
      if (was.data.description !== payload.description)
        lines.push(`Description: ${was.data.description} → ${payload.description}`);
      if (was.data.body !== payload.body) lines.push("Instructions (SKILL.md) edited");
      lines.push(
        users.length ? `Used by ${plural(users.length, "agent", "agents")}` : "No agent uses it yet",
      );
      return { summaryLines: lines, usedBy: users, supportFiles };
    },
    async asks(space, { targetId, payload }) {
      if (targetId === null)
        return payload.attachToSelf === false
          ? "Approving adds this skill (no agent has it yet)."
          : "Approving adds this skill and gives it to the agent that proposed it.";
      const n = (await usedBy(space, targetId)).length;
      return n
        ? `Approving changes this skill for ${plural(n, "agent", "agents")}: each uses the new text from its next run.`
        : "Approving changes this skill (no agent uses it yet).";
    },
    async apply(space, targetId, raw, by) {
      // The saved text is what was validated: the schema trims the name and description.
      const payload = { ...raw, ...skillInputSchema.parse(raw) };
      try {
        return await inAgentsTx(space, async (tx) => {
          if (targetId !== null) {
            const updated = await tx.updateSkill(targetId, {
              name: payload.name,
              description: payload.description,
              body: payload.body,
            });
            if (!updated) throw conflict("The target was deleted.", { reason: "target_missing" });
            await rehashSkill(tx, targetId);
            const saved = (await tx.getSkill(targetId))!;
            return { targetId, appliedVersion: skillContentHash(saved) };
          }
          const created = await tx.createSkill({
            name: payload.name,
            description: payload.description,
            body: payload.body,
          });
          const agent = by.proposerAgentId ? await tx.getAgent(by.proposerAgentId) : null;
          if (payload.attachToSelf !== false && agent && !agent.deletedAt) {
            const have = await tx.listAgentSkills(agent.id);
            await tx.setAgentSkills(agent.id, [...have.map((s) => s.id), created.id]);
            await rehashAgent(tx, agent.id);
          }
          return { targetId: created.id, appliedVersion: skillContentHash(created) };
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("A skill with that name exists already.", { reason: "name_taken" });
        throw err;
      }
    },
  };

  const refused = (message: string) => ({ ok: false as const, status: "refused" as const, message });
  handler.tools = [
    {
      name: "read_skill",
      description:
        "Read a skill you may change, by name or id: its text (SKILL.md body), description and the agents that use it. Skills attached to you; a lead can read any skill in the space. Secrets are hidden.",
      input: readInput,
      async call(input, { scope }) {
        const { skill: ref } = readInput.parse(input);
        const skill = await skillFor(scope.space, scope.agentId, ref);
        if (!skill) return refused(UNKNOWN);
        return {
          ok: true,
          output: deps.redactor.redactJson({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            body: skill.body,
            usedBy: await usedBy(scope.space, skill.id),
          }),
        };
      },
    },
    {
      name: "propose_skill_change",
      description:
        "Propose a new skill (no skill) or a change to one you may change (skill: name or id). Give only what changes. A new skill is given to you unless attachToSelf is false. Nothing is saved until the owner approves.",
      input: proposeInput,
      async call(input, { scope }) {
        const i = proposeInput.parse(input);
        try {
          let was: Skill | null = null;
          if (i.skill !== undefined) {
            was = await skillFor(scope.space, scope.agentId, i.skill);
            if (!was) return refused(UNKNOWN);
          } else {
            const agent = await getAgent(scope.space, scope.agentId);
            if (!agent || agent.deletedAt) return refused("Only a live agent can propose a skill.");
            if (i.name === undefined || i.description === undefined)
              return refused("A new skill needs a name and a description.");
          }
          const name = i.name ?? was?.name ?? "";
          const proposal = await deps.propose(
            scope.space,
            {
              kind: "skill",
              targetId: was?.id ?? null,
              title:
                i.title ?? `${was ? "Change skill" : "New skill:"} ${name}`.slice(0, CHANGE_PROPOSAL_TITLE_MAX),
              reason: i.reason,
              payload: {
                action: was ? "update" : "create",
                name,
                description: i.description ?? was?.description ?? "",
                body: i.body ?? was?.body ?? "",
                ...(was ? {} : { attachToSelf: i.attachToSelf ?? true }),
              },
              sourceThreadId: scope.threadId ?? undefined,
              supersedesId: i.supersedesId,
            },
            { proposerAgentId: scope.agentId, proposerRunId: scope.runId },
          );
          return { ok: true, output: { ...proposal, note: "Nothing changes until the owner approves." } };
        } catch (err) {
          // Neutral: the agent may not be allowed to see the skill that holds the name.
          if (err instanceof ApiError && (err.details as { reason?: string } | undefined)?.reason === "name_taken")
            return refused("That name can't be used. Pick another name.");
          if (err instanceof ApiError) return refused(err.message);
          throw err;
        }
      },
    } satisfies HostTool,
  ];
  return handler;
}
