// The `agent_prompt` kind of the change-proposal path: an agent proposes an edit of its own system
// prompt (`agents.instructions`), the owner approves it as a diff, and only then is it saved. The
// target is always the proposing agent: no agent proposes for another's prompt. Every saved prompt
// goes into the agent's version history (`agent_prompt_versions`), so the owner can roll back.
import { promptHash } from "@polvo/db";
import { REDACTED } from "@polvo/engine";
import type { HostTool } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import {
  AGENT_INSTRUCTIONS_MAX,
  CHANGE_PROPOSAL_REASON_MAX,
  CHANGE_PROPOSAL_TITLE_MAX,
  changeProposalPayloads,
} from "@polvo/shared";
import { getAgent, inAgentsTx } from "@polvo/db";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import type { ApiDeps } from "../../deps.js";
import { ApiError, conflict, invalid } from "../../http/errors.js";
import { rehashAgent } from "../../market/hashes.js";
import type { ChangeProposalService } from "../index.js";
import type { ChangeProposalHandler, Target } from "../types.js";

export interface AgentPromptHandlerDeps {
  redactor: ApiDeps["redactor"];
  /** The service's `propose`, read when a tool is called (the service is built from the handlers). */
  propose: ChangeProposalService["propose"];
}

const snapshotSchema = z.object({ instructions: z.string() });

const proposeInput = z.object({
  instructions: z.string().max(AGENT_INSTRUCTIONS_MAX),
  reason: z.string().trim().min(1).max(CHANGE_PROPOSAL_REASON_MAX),
  title: z.string().trim().min(1).max(CHANGE_PROPOSAL_TITLE_MAX).optional(),
  supersedesId: z.uuid().optional(),
});

const lineCount = (text: string) => (text === "" ? 0 : text.split("\n").length);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function agentPromptHandler(deps: AgentPromptHandlerDeps): ChangeProposalHandler<"agent_prompt"> {
  const looksSecret = (value: string) => !isDeepStrictEqual(deps.redactor.redactJson(value), value);

  async function readTarget(space: SpaceRef, targetId: string | null): Promise<Target | null> {
    if (targetId === null) return null;
    const agent = await getAgent(space, targetId);
    if (!agent || agent.deletedAt) return null;
    return { hash: promptHash(agent.instructions), snapshot: { instructions: agent.instructions } };
  }

  const handler: ChangeProposalHandler<"agent_prompt"> = {
    kind: "agent_prompt",
    tools: [],
    async validate(space, targetId, payload) {
      if (targetId === null) throw invalid("A prompt change names the agent it is for.");
      const { instructions } = payload;
      if (!instructions.trim()) throw invalid("The prompt can't be empty.");
      if (instructions.length > AGENT_INSTRUCTIONS_MAX)
        throw invalid(`The prompt is too long: at most ${AGENT_INSTRUCTIONS_MAX} characters.`);
      const current = await readTarget(space, targetId);
      if (!current) throw conflict("The target was deleted.", { reason: "target_missing" });
      // The mark `get_my_prompt` shows in place of a secret: saving it would replace the real text.
      if (instructions.includes(REDACTED))
        throw invalid(
          `The prompt holds "${REDACTED}", the mark shown where a secret is hidden. Saving it would replace the real text. Leave that part as it is.`,
        );
      const saved = snapshotSchema.parse(current.snapshot).instructions;
      if (looksSecret(saved))
        throw invalid(
          "The saved prompt already holds what looks like a secret, so it can't be changed by proposal. Ask the owner to edit it in the agent's settings.",
        );
      if (looksSecret(instructions))
        throw invalid(
          "The prompt holds what looks like a secret (a key, token or password). Leave it out: the owner adds secrets in Settings, never in a prompt.",
        );
      if (current.hash === promptHash(instructions))
        throw conflict("This proposal changes nothing: the prompt already matches it.", {
          reason: "no_change",
        });
    },
    readTarget,
    async describe(space, proposal, current) {
      const payload = changeProposalPayloads.agent_prompt.parse(proposal.payload);
      // An open proposal reads against what is saved now, which is what approving would replace.
      const was = snapshotSchema.safeParse(
        proposal.state === "open" && current ? current.snapshot : proposal.beforeSnapshot,
      );
      const agent = proposal.targetId ? await getAgent(space, proposal.targetId) : null;
      const name = agent?.name;
      const lines = [name ? `Change to the system prompt of ${name}` : "Change to a system prompt"];
      if (was.success)
        lines.push(
          `${plural(lineCount(was.data.instructions), "line", "lines")} now, ${plural(lineCount(payload.instructions), "line", "lines")} after`,
        );
      return { summaryLines: lines, ...(name ? { agentName: name } : {}) };
    },
    async asks(space, { targetId }) {
      const agent = targetId ? await getAgent(space, targetId) : null;
      return `Approving replaces ${agent ? `the system prompt of ${agent.name}` : "this system prompt"}: it works from the new text from its next run. The old one stays in its history.`;
    },
    async apply(space, targetId, payload, by, proposal) {
      if (targetId === null) throw invalid("A prompt change names the agent it is for.");
      return inAgentsTx(space, async (tx) => {
        // Lock first: a write that commits between the read and ours would be replaced unseen.
        await tx.lockAgent(targetId);
        const agent = await tx.getAgent(targetId);
        if (!agent || agent.deletedAt) throw conflict("The target was deleted.", { reason: "target_missing" });
        // Read again in the transaction: what the owner reviewed must be what is replaced.
        if (promptHash(agent.instructions) !== proposal.expectedHash)
          throw conflict("The target changed.", { reason: "target_changed" });
        const version = await tx.recordPromptVersion({
          agentId: targetId,
          previousInstructions: agent.instructions,
          nextInstructions: payload.instructions,
          source: "proposal",
          proposalId: proposal.id,
          note: proposal.reason,
          createdBy: by.userId,
        });
        await tx.updateAgent(targetId, { instructions: payload.instructions });
        await rehashAgent(tx, targetId);
        return { targetId, appliedVersion: version.id };
      });
    },
  };

  const refused = (message: string) => ({ ok: false as const, status: "refused" as const, message });
  const tools: HostTool[] = [
    {
      name: "get_my_prompt",
      description:
        "Read your own saved system prompt (what the owner wrote or approved) and its content hash. It leaves out the context Polvo adds to each run, so you never copy that into your prompt. Secrets are hidden.",
      input: z.object({}),
      async call(_input, { scope }) {
        const agent = await getAgent(scope.space, scope.agentId);
        if (!agent || agent.deletedAt) return refused("Your agent no longer exists.");
        return {
          ok: true,
          output: deps.redactor.redactJson({
            instructions: agent.instructions,
            contentHash: promptHash(agent.instructions),
          }),
        };
      },
    },
    {
      name: "propose_prompt_change",
      description:
        "Propose a new version of your own system prompt (the whole text, from get_my_prompt with your edit). Use it for a recurring correction or rule. You can only propose for yourself. Nothing changes until the owner approves; the old prompt stays in your history.",
      input: proposeInput,
      async call(input, { scope }) {
        const parsed = proposeInput.safeParse(input);
        if (!parsed.success)
          return refused(
            `The proposal is not valid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}.`,
          );
        const i = parsed.data;
        // The owner reads the title and reason as written: a secret or a hidden-text mark in them is as bad as in the prompt.
        for (const [where, text] of [
          ["The reason", i.reason],
          ["The title", i.title ?? ""],
        ] as const) {
          if (text.includes(REDACTED))
            return refused(`${where} holds "${REDACTED}", the mark shown where a secret is hidden. Leave it out.`);
          if (looksSecret(text))
            return refused(
              `${where} holds what looks like a secret (a key, token or password). Leave it out: the owner adds secrets in Settings.`,
            );
        }
        try {
          const proposal = await deps.propose(
            scope.space,
            {
              kind: "agent_prompt",
              targetId: scope.agentId,
              title: i.title ?? "Change to my system prompt",
              reason: i.reason,
              payload: { instructions: i.instructions },
              sourceThreadId: scope.threadId ?? undefined,
              supersedesId: i.supersedesId,
            },
            { proposerAgentId: scope.agentId, proposerRunId: scope.runId },
          );
          return { ok: true, output: { ...proposal, note: "Nothing changes until the owner approves." } };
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
