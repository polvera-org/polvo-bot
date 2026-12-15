// The lead's tools of this step (design 11.4): `spawn`, `children`, `message_child`, `stop_child`.
// `sync_child`, `merge_child` and `run_checks` are in `merge-tools.ts` (`mergeTools`).
//
// Every tool is offered and callable only in a lead's own chat (design 11.2: `leadOf`); every call
// that changes something runs inside `leadLocks` of the lead chat.
import { clip } from "@polvo/base";
import { countLiveChildren, getAgent, getSpaceSettings, getThread, listDelegates } from "@polvo/db";
import type { ChildState } from "@polvo/db";
import { z } from "zod";

import { billingQuery, describeRefusal } from "../budget/index.js";
import { isEngineError } from "../core/errors.js";
import { firstLine } from "../core/util.js";
import type { HostTool, HostToolContext, HostToolResult } from "../extension/index.js";
import type { RunScope } from "../tools/scope.js";
import { refuse, sentences } from "./refusals.js";
import { childOf, isClosed, leadOf, stateOf, stopChild } from "./service.js";
import type { Ctx } from "./service.js";
import { spawnCall } from "./spawn.js";
import { lineOf, listViews } from "./views.js";

const childField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("Which child: its id, the first 8 characters of its id, or its title.");

export const spawnInput = z.object({
  agent: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("Who does the work: yourself, or an agent on your team, by name, slug or id."),
  task: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .describe(
      "What the child must do, in plain words. It sees only this and the context, not your conversation.",
    ),
  context: z
    .string()
    .max(40_000)
    .optional()
    .describe("What the child needs to know: files, decisions already made, limits."),
  title: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe("A short name for the child. Default: the first line of the task."),
  base: z
    .enum(["lead", "branch"])
    .optional()
    .describe(
      '"lead" (default in your own folder): the child starts from your branch, with your unsaved work committed first. "branch": it starts from the folder\'s base branch.',
    ),
  folder: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'Another of your folders, by name or id, or "none" for a child with no folder (research, writing, anything that does not change a repository). Default: your own folder, or "none" when you have none. A child in another folder starts from its base branch.',
    ),
  pr: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Only with base: \"branch\" (an independent child). The number of one open pull request in the child's folder, when the child fixes it (\"fix PR #524\"). If its run can push, it may push commits on top of that pull request's branch (polvo/* branches only), besides its own branch, rebasing, never merging or forcing; otherwise its work stays on its own branch.",
    ),
});
export type SpawnInput = z.infer<typeof spawnInput>;

export const childrenInput = z.object({});

export const messageChildInput = z.object({
  child: childField,
  text: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .describe("What to tell the child. If it is working, it reads this after its current run."),
});
export type MessageChildInput = z.infer<typeof messageChildInput>;

export const stopChildInput = z.object({
  child: childField,
  discard: z
    .boolean()
    .optional()
    .describe(
      "Also close the child: its work stays on its branch, its copy and chat are removed. It does not count toward your limit any more.",
    ),
});
export type StopChildInput = z.infer<typeof stopChildInput>;

const HOW =
  'A child is a chat of its own with its own copy of the folder, or with no folder (folder: "none"), when its report is the result. It works in the background; you are woken with its report when it is done. Do not wait for it.';

/** The agents a lead may spawn: itself and its team. */
async function spawnable(scope: RunScope) {
  const self = await getAgent(scope.space, scope.agentId);
  const team = await listDelegates(scope.space, scope.agentId);
  return [...(self ? [self] : []), ...team.filter((a) => a.id !== scope.agentId)];
}

export function spawnTools(ctx: Ctx): HostTool[] {
  const available = async (scope: RunScope) => (await leadOf(scope)) !== null;
  const notLead = refuse("not_lead", sentences.notLead);

  /** The lead chat of a call, or the refusal. */
  async function leadThread(hctx: HostToolContext) {
    const lead = await leadOf(hctx.scope);
    return lead ? lead.thread.id : null;
  }

  const spawn: HostTool = {
    name: "spawn",
    description: `Starts a child: another agent (or you) works on a task in a copy of your folder, or with no folder. ${HOW}`,
    input: spawnInput,
    available,
    async describe(scope) {
      const who = await spawnable(scope);
      const list = who
        .map((a) => {
          const what = clip(a.description.trim().replace(/\s+/g, " "), 200);
          return `- ${a.name} (${a.slug})${a.id === scope.agentId ? " (you)" : ""}${what ? `: ${what}` : ""}`;
        })
        .join("\n");
      return `Starts a child that works on a task in a copy of your folder, or with no folder. You can spawn:\n${list}\n${HOW}`;
    },
    // Uncut: the run log redacts a summary whole, then cuts it.
    summarize: (input) => `Spawning: ${firstLine((input as SpawnInput).task, Infinity)}`,
    call: (input, hctx) => spawnCall(ctx, input as SpawnInput, hctx),
  };

  const children: HostTool = {
    name: "children",
    description:
      "Lists your children: their state, what they changed, how far behind your branch they are, their checks and their cost.",
    input: childrenInput,
    available,
    summarize: () => "Listing children",
    async call(_input, hctx): Promise<HostToolResult> {
      const leadThreadId = await leadThread(hctx);
      if (!leadThreadId) return notLead;
      const views = await listViews(ctx, hctx.scope.space, leadThreadId);
      const lines = views.map(lineOf);
      return {
        ok: true,
        output: { children: lines },
        summary: `${lines.filter((l) => !l.closed).length} open`,
      };
    },
  };

  const messageChild: HostTool = {
    name: "message_child",
    description:
      'Sends a message to one of your children. If it is working, it reads the message after its current run. A "done" child goes back to work on it.',
    input: messageChildInput,
    available,
    summarize: (input) => `Message to ${(input as MessageChildInput).child}`,
    async call(raw, hctx): Promise<HostToolResult> {
      const input = raw as MessageChildInput;
      const leadThreadId = await leadThread(hctx);
      if (!leadThreadId) return notLead;
      const { space } = hctx.scope;
      return ctx.leadLocks.run(leadThreadId, async () => {
        const child = await childOf(space, leadThreadId, input.child);
        if ("ok" in child) return child;
        if (isClosed(child)) return refuse("closed", sentences.closed(child.title));
        if (child.state === "in_review") return refuse("in_review", sentences.inReview);
        // A done child holds no place under the limit; waking it takes one back (review M3).
        if (child.state === "done") {
          const { max, live } = {
            max: (await getSpaceSettings(space)).maxChildren,
            live: await countLiveChildren(space, leadThreadId),
          };
          if (max <= 0) return refuse("limit", sentences.spawningOff);
          if (live >= max) return refuse("limit", sentences.limit(live));
        }
        const thread = await getThread(space, child.childThreadId);
        const agent = thread?.agentId ? await getAgent(space, thread.agentId) : null;
        if (agent?.pausedAt) return refuse("agent_paused", sentences.paused(agent.name));
        if (agent) {
          const plan = await ctx.deps.budget.planRun(space, {
            agentId: agent.id,
            ...billingQuery(ctx.deps.registry(space.id).harness(agent.harness ?? "")),
          });
          if (!plan.ok)
            return refuse(
              "budget",
              sentences.budget(agent.name, describeRefusal(plan, space.timezone)),
            );
        }
        try {
          const sent = await ctx.engine.threads.send(space, child.childThreadId, {
            text: input.text,
            origin: { kind: "delegation", parentRunId: hctx.scope.runId },
          });
          const state: ChildState = sent.kind === "started" ? "queued" : stateOf(child);
          return {
            ok: true,
            output: { state, queued: sent.kind === "queued" },
            summary: sent.kind === "queued" ? `${child.title}: queued` : `${child.title}: started`,
          };
        } catch (err) {
          if (isEngineError(err, "agent_unavailable"))
            return refuse("agent_paused", ctx.deps.redactor.redact(err.message));
          if (isEngineError(err))
            return refuse(
              "unavailable",
              sentences.unavailable(ctx.deps.redactor.redact(err.message)),
            );
          throw err;
        }
      });
    },
  };

  const stop: HostTool = {
    name: "stop_child",
    description:
      "Stops one of your children. With discard: true it is also closed: its work stays on its branch, its copy and chat are removed.",
    input: stopChildInput,
    available,
    summarize: (input) =>
      `${(input as StopChildInput).discard ? "Dropping" : "Stopping"} ${(input as StopChildInput).child}`,
    async call(raw, hctx): Promise<HostToolResult> {
      const input = raw as StopChildInput;
      const leadThreadId = await leadThread(hctx);
      if (!leadThreadId) return notLead;
      const { space, rt } = hctx.scope;
      return ctx.leadLocks.run(leadThreadId, async () => {
        const child = await childOf(space, leadThreadId, input.child);
        if ("ok" in child) return child;
        const result = await stopChild(ctx, space, child, {
          ...(input.discard ? { discard: true } : {}),
          by: { userId: rt.owner.userId },
        });
        if (!result.ok) return result;
        const closed = isClosed(result.child);
        return {
          ok: true,
          output: { state: stateOf(result.child), closed },
          summary: `${child.title}: ${closed ? "dropped" : result.child.state}`,
        };
      });
    },
  };

  return [spawn, children, messageChild, stop];
}
