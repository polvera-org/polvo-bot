// The three core read steps (#643): what the space's agents did today, who is working now, and
// what waits on the owner. Each is a pure read of the space's records: no side effect, no cost, so
// a repeat is harmless. An automation decides on them with `core.branch`, and passes them on to an
// agent's prompt with templates; nothing here knows any one routine.
import {
  dayStart,
  readAgentsWorking,
  readRunsSince,
  readWaitingOnOwner,
  type AgentsWorking,
  type RunsSince,
} from "@polvo/db";
import { DEFAULT_NODE_POLICY, defineNode, type SpaceRef } from "@polvo/kernel";
import { z } from "zod";

import type { NodeWithExtras } from "./extras.js";

/** Where the read steps read from. The default is the space's database (`@polvo/db`). */
export interface WorkReads {
  runsSince(space: SpaceRef, since: Date): Promise<RunsSince>;
  agentsWorking(space: SpaceRef): Promise<AgentsWorking>;
  waitingOnOwner(space: SpaceRef): Promise<number>;
}

export const dbWorkReads: WorkReads = {
  runsSince: (space, since) => readRunsSince(space, since),
  agentsWorking: (space) => readAgentsWorking(space),
  waitingOnOwner: (space) => readWaitingOnOwner(space),
};

/** The wall clock in `timezone`: the date as YYYY-MM-DD and the hour, 0 to 23. */
export function localClock(at: Date, timezone: string): { localDate: string; localHour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  ) as Record<Intl.DateTimeFormatPartTypes, string>;
  return {
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    localHour: Number(parts.hour) % 24,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const count = (description: string) => z.number().int().nonnegative().meta({ description });

/** Read steps change nothing, cost nothing and may run again after a restart. */
const readExtras = {
  category: "logic",
  paid: () => false,
  repeatable: () => true,
  policyFor: () => ({ retries: 2 }),
} as const;

// ---------- core.read_agent_runs ----------

const runsOutput = z.strictObject({
  localDate: z.string().meta({ description: "Today in the space's time zone, as YYYY-MM-DD." }),
  localHour: z
    .number()
    .int()
    .min(0)
    .max(23)
    .meta({ description: "The hour now in the space's time zone, 0 to 23." }),
  started: count("Agent runs started today, whatever their state."),
  queued: count("Of those, waiting for a slot."),
  running: count("Of those, running now."),
  succeeded: count("Of those, finished well."),
  failed: count("Of those, failed."),
  cancelled: count("Of those, stopped by someone."),
  capped: count("Of those, stopped by a spending or turn limit."),
  timedOut: count("Of those, stopped for taking too long."),
  childrenStarted: count("Child chats leads started today, closed ones included."),
});

export function agentRunsNode(o: { reads: WorkReads; now: () => Date }): NodeWithExtras {
  const node = defineNode({
    type: "core.read_agent_runs",
    kind: "action",
    label: "Agent runs today",
    description:
      "Counts the agent runs started today in the space's time zone, by state, and the child chats leads started. Also gives today's date and the hour.",
    config: z.strictObject({}),
    output: runsOutput,
    policy: DEFAULT_NODE_POLICY,
    summarize: () => "Count today's agent runs",
    async run(ctx) {
      const at = o.now();
      const counts = await o.reads.runsSince(ctx.space, dayStart(ctx.space.timezone, at));
      return {
        status: "succeeded",
        output: { ...localClock(at, ctx.space.timezone), ...counts },
        summary: `${plural(counts.started, "run")} today, ${plural(counts.childrenStarted, "child", "children")} started.`,
      };
    },
  });
  return { ...(node as NodeWithExtras), ...readExtras };
}

// ---------- core.read_agents_working ----------

const workingOutput = z.strictObject({
  idle: z.boolean().meta({
    description: "True when no run is running or waiting for a slot and no child is working.",
  }),
  runsActive: count("Agent runs running now."),
  runsQueued: count("Agent runs waiting for a slot."),
  agents: z
    .array(z.string())
    .meta({ description: "The names of the agents with a run going or waiting." }),
  childrenWorking: count("Open child chats at work: queued, running or waiting."),
  childrenStuck: count("Open child chats that failed, are in conflict or were stopped."),
});

export function agentsWorkingNode(o: { reads: WorkReads }): NodeWithExtras {
  const node = defineNode({
    type: "core.read_agents_working",
    kind: "action",
    label: "Agents working now",
    description:
      "Says who is working now: agent runs going or waiting for a slot, and child chats at work or stuck.",
    config: z.strictObject({}),
    output: workingOutput,
    policy: DEFAULT_NODE_POLICY,
    summarize: () => "See who is working now",
    async run(ctx) {
      const w = await o.reads.agentsWorking(ctx.space);
      const idle = w.runsActive === 0 && w.runsQueued === 0 && w.childrenWorking === 0;
      const busy = [
        w.runsActive > 0 && `${plural(w.runsActive, "run")} going`,
        w.runsQueued > 0 && `${plural(w.runsQueued, "run")} waiting for a slot`,
        w.childrenWorking > 0 && `${plural(w.childrenWorking, "child", "children")} working`,
      ].filter(Boolean);
      return {
        status: "succeeded",
        output: { idle, ...w },
        summary: idle ? "Nobody is working." : `${busy.join(", ")}.`,
      };
    },
  });
  return { ...(node as NodeWithExtras), ...readExtras };
}

// ---------- core.read_waiting_on_owner ----------

export function waitingOnOwnerNode(o: { reads: WorkReads }): NodeWithExtras {
  const node = defineNode({
    type: "core.read_waiting_on_owner",
    kind: "action",
    label: "Waiting on you",
    description:
      "Counts what waits on you: open review items, approvals, proposals to decide and open pull requests your agents opened (drafts left out).",
    config: z.strictObject({}),
    output: z.strictObject({ count: count("How many things wait on you, each once.") }),
    policy: DEFAULT_NODE_POLICY,
    summarize: () => "Count what waits on you",
    async run(ctx) {
      const n = await o.reads.waitingOnOwner(ctx.space);
      return {
        status: "succeeded",
        output: { count: n },
        summary: `${plural(n, "thing")} ${n === 1 ? "waits" : "wait"} on you.`,
      };
    },
  });
  return { ...(node as NodeWithExtras), ...readExtras };
}
