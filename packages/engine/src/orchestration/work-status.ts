// `work_status` (daily loop design 2.1): one read an automation can branch on, and a lead can ask,
// before a new batch of work starts. Is the space idle, is it inside the active hours, how many
// children may still start today, and how much waits on the owner. A pure read: no side effect,
// so a repeat is harmless.
//
// Two doors, one answer: a kernel tool registered under `core` (`workStatusHost`), which
// `core.call_tool` reaches on the automation surface, and a lead's host tool of the same name
// (`workStatusTool`), offered in a lead's own chat like `children`. The counts come from
// `readWorkCounts` in `@polvo/db`; the clock is the space's time zone. The goals come from
// `work-loop.md` in the space's shared memory folder (work-goals.ts), through a reader the caller
// injects, so no path code lives here; with `requireGoals` the hour starts nothing without them.
// With `requireLead` it starts nothing while the agent it would wake cannot lead: an automation's
// own run names that agent in its `core.prompt_agent` step; an agent asking is asked about itself.
// Without Can lead that agent has no `work_status`, children or spawn tools, so a woken round could
// only say so, every hour.
import { defineTool } from "@polvo/kernel";
import type { HostContribution, Origin, SpaceRef } from "@polvo/kernel";
import { MAIN_AGENT_REF } from "@polvo/base";
import { dayStart, getAgent, getAutomationRun, getMainAgent, readWorkCounts } from "@polvo/db";
import type { WorkCounts } from "@polvo/db";
import { z } from "zod";

import type { HostTool, HostToolResult } from "../extension/index.js";
import { refuse, sentences } from "./refusals.js";
import { leadOf } from "./service.js";
import { WORK_GOAL_STATES, readNoteGoals } from "./work-goals.js";
import type { ReadSharedNote, WorkGoalState } from "./work-goals.js";

export const WORK_STATUS_TOOL = "work_status";

export const workStatusInput = z
  .strictObject({
    dailyChildCap: z
      .number()
      .int()
      .min(0)
      .max(50)
      .default(8)
      .describe("Children that may start per local day, space-wide. Default 8."),
    awaitingOwnerCap: z
      .number()
      .int()
      .min(0)
      .max(100)
      .default(6)
      .describe(
        "No new work while this many things wait on the owner (review items, approvals, pull request proposals, open pull requests agents opened). Default 6.",
      ),
    fromHour: z
      .number()
      .int()
      .min(0)
      .max(23)
      .default(6)
      .describe("First hour new work may start, in the space's time zone (inclusive). Default 6."),
    toHour: z
      .number()
      .int()
      .min(1)
      .max(24)
      .default(22)
      .describe(
        "Hour new work stops starting, in the space's time zone (exclusive). Default 22. Below fromHour, the hours run past midnight.",
      ),
    requireGoals: z
      .boolean()
      .default(false)
      .describe("When true, go is false until work-loop.md in shared memory holds goals. Default false."),
    requireLead: z
      .boolean()
      .default(false)
      .describe(
        "When true, go is false while the agent to wake cannot lead (Can lead is off, or it is gone): the agent of the routine's prompt step, or you. Default false.",
      ),
  })
  .refine((v) => v.fromHour !== v.toHour, {
    message: "fromHour and toHour must differ. For the whole day use 0 and 24.",
    path: ["toHour"],
  });
export type WorkStatusInput = z.output<typeof workStatusInput>;

/**
 * Whether the agent to wake can lead. `unchecked`: `requireLead` was off, so it was not read.
 * `missing`: the agent is gone, or there is none to name.
 */
export const WORK_LEAD_STATES = ["unchecked", "can_lead", "cannot_lead", "missing"] as const;
export type WorkLeadState = (typeof WORK_LEAD_STATES)[number];
/**
 * The agent to wake: its state, and its name for `why` (null when it is not known). `noMain`: it is
 * `missing` because the step asks the main agent by reference and the space has none (no agent is
 * gone).
 */
export interface WorkLead {
  state: WorkLeadState;
  name: string | null;
  noMain?: boolean;
}
const UNCHECKED: WorkLead = { state: "unchecked", name: null };

export const workStatusOutput = z.strictObject({
  go: z.boolean(),
  why: z.string(),
  localDate: z.string(),
  localHour: z.number(),
  idle: z.boolean(),
  runsActive: z.number(),
  runsQueued: z.number(),
  childrenWorking: z.number(),
  childrenStuck: z.number(),
  childrenStartedToday: z.number(),
  childrenLeftToday: z.number(),
  awaitingOwner: z.number(),
  goals: z.enum(WORK_GOAL_STATES),
  goalCount: z.number(),
  lead: z.enum(WORK_LEAD_STATES),
});
export type WorkStatus = z.infer<typeof workStatusOutput>;

const DESCRIPTION =
  "Says whether to start a new batch of work now: go is true when nothing runs or waits for a slot and no child is working, it is inside the active hours, today's child cap is not reached and less than the cap waits on the owner. why says the first reason in one sentence. goals says whether work-loop.md in shared memory holds goals (set, missing, empty, placeholder, unreadable); with requireGoals true, go is false until it is set. With requireLead true, go is false while the agent to wake cannot lead (lead says which). Counts are space-wide; your own run is not counted. Reads only.";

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

/** `fromHour` inclusive, `toHour` exclusive; a window with `toHour` below `fromHour` wraps midnight. */
export function inHours(hour: number, fromHour: number, toHour: number): boolean {
  return fromHour < toHour ? hour >= fromHour && hour < toHour : hour >= fromHour || hour < toHour;
}

const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why nothing starts, by goal state, when `requireGoals` is on and the goals are not set. */
const NO_GOALS: Record<Exclude<WorkGoalState, "set">, string> = {
  missing: "No goals yet: work-loop.md is not in shared memory.",
  empty: "No goals yet: work-loop.md lists none.",
  placeholder: "No goals yet: work-loop.md still holds the template's placeholders.",
  unreadable: "Could not read work-loop.md in shared memory, so nothing starts.",
};

/** Why nothing starts when `requireLead` is on and the agent to wake cannot lead. */
const NO_LEAD = {
  cannot_lead: (name: string | null) =>
    `${name ?? "Your main agent"} can't lead: Can lead is off in its settings, so nothing starts.`,
  missing: () => "The agent this routine asks is gone, so nothing starts.",
  noMain: () =>
    "This space has no main agent, so nothing starts. Open an agent in Agents and choose Make main agent.",
};

/**
 * The answer from the counts, the clock, the goals and the lead. `go` is (the agent can lead, when
 * `requireLead`) && (goals set, when `requireGoals`) && idle && in hours && children left today &&
 * less than the cap waiting on the owner; `why` names the first of those that fails, in that
 * order. The goals are always reported; the lead when `requireLead` read it.
 */
export function decideWorkStatus(
  input: WorkStatusInput,
  counts: WorkCounts,
  clock: { localDate: string; localHour: number },
  goals: { state: WorkGoalState; count: number },
  lead: WorkLead = UNCHECKED,
): WorkStatus {
  const leadOk = !input.requireLead || lead.state === "can_lead";
  const goalsOk = !input.requireGoals || goals.state === "set";
  const idle = counts.runsActive === 0 && counts.runsQueued === 0 && counts.childrenWorking === 0;
  const hours = inHours(clock.localHour, input.fromHour, input.toHour);
  const left = Math.max(0, input.dailyChildCap - counts.childrenStartedToday);
  const ownerFree = counts.awaitingOwner < input.awaitingOwnerCap;
  let why: string;
  if (!leadOk) {
    why =
      lead.state === "cannot_lead"
        ? NO_LEAD.cannot_lead(lead.name)
        : lead.noMain
          ? NO_LEAD.noMain()
          : NO_LEAD.missing();
  } else if (goals.state !== "set" && input.requireGoals) {
    why = NO_GOALS[goals.state];
  } else if (!idle) {
    const busy = [
      counts.runsActive > 0 && `${plural(counts.runsActive, "run")} active`,
      counts.runsQueued > 0 && `${plural(counts.runsQueued, "run")} waiting for a slot`,
      counts.childrenWorking > 0 && `${plural(counts.childrenWorking, "child", "children")} working`,
    ].filter(Boolean);
    why = `Busy: ${busy.join(", ")}.`;
  } else if (!hours) {
    why = `Outside the active hours (${hh(input.fromHour)} to ${hh(input.toHour)}); it is ${hh(clock.localHour)} here.`;
  } else if (left === 0) {
    why = `Today's cap is reached: ${counts.childrenStartedToday} of ${input.dailyChildCap} children started.`;
  } else if (!ownerFree) {
    why = `${plural(counts.awaitingOwner, "thing")} ${counts.awaitingOwner === 1 ? "waits" : "wait"} on the owner (cap ${input.awaitingOwnerCap}).`;
  } else {
    why = `Idle; ${left} more ${left === 1 ? "child" : "children"} allowed today.`;
  }
  return {
    go: leadOk && goalsOk && idle && hours && left > 0 && ownerFree,
    why,
    ...clock,
    idle,
    ...counts,
    childrenLeftToday: left,
    goals: goals.state,
    goalCount: goals.state === "set" ? goals.count : 0,
    lead: lead.state,
  };
}

/** Who asks: an agent's run asks about itself; an automation's run about its prompt step's agent. */
export interface WorkAsker {
  agentId?: string | null;
  automationRunId?: string | null;
}

/** The agent of the first `core.prompt_agent` step in a run's graph snapshot, or null. */
function askedAgentId(graph: unknown): string | null {
  const nodes = (graph as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return null;
  const ask = nodes.find(
    (n): n is { config?: { agentId?: unknown } } =>
      typeof n === "object" && n !== null && (n as { type?: unknown }).type === "core.prompt_agent",
  );
  const id = ask?.config?.agentId;
  return typeof id === "string" && id !== "" ? id : null;
}

const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The agent to wake and whether it can lead. The automation's run is read, not the automation: the
 * run's graph is the copy that runs, and its prompt step holds the agent's id, or `MAIN_AGENT_REF`
 * for the space's main agent now (bundled routines). A key left unswapped (`core/lead` in a copy
 * installed before the reference), a deleted agent, no main agent or no prompt step is `missing`;
 * no main agent also carries `noMain`, so `why` says the space has none rather than that one is gone.
 */
export async function readWorkLead(space: SpaceRef, asker: WorkAsker): Promise<WorkLead> {
  let agentId = asker.agentId ?? null;
  if (!agentId && asker.automationRunId) {
    const run = await getAutomationRun(space, asker.automationRunId);
    agentId = askedAgentId(run?.graph);
    if (agentId === MAIN_AGENT_REF) {
      const main = await getMainAgent(space);
      if (!main) return { state: "missing", name: null, noMain: true };
      return { state: main.canLead ? "can_lead" : "cannot_lead", name: main.name };
    }
  }
  // An unswapped key (`core/lead`) is not an id: Postgres refuses it as a uuid, so never ask.
  if (!agentId || !AGENT_ID.test(agentId)) return { state: "missing", name: null };
  const agent = await getAgent(space, agentId);
  if (!agent || agent.deletedAt) return { state: "missing", name: null };
  return { state: agent.canLead ? "can_lead" : "cannot_lead", name: agent.name };
}

/** Who asks a kernel tool call: the calling agent, or else the automation run that called it. */
export function askerOf(o: {
  origin: Origin;
  run?: { agentId: string } | undefined;
  call?: { agentId: string } | undefined;
}): WorkAsker {
  return {
    agentId: o.run?.agentId ?? o.call?.agentId ?? null,
    automationRunId: o.origin.kind === "automation" ? o.origin.automationRunId : null,
  };
}

/** What the doors need besides the database: the reader of the space's shared notes. */
export interface WorkStatusDeps {
  readNote: ReadSharedNote;
}

/** The answer for `space` now. `exceptRunId`: the calling run, left out of the run counts. */
export async function readWorkStatus(
  deps: WorkStatusDeps,
  space: SpaceRef,
  input: WorkStatusInput,
  o: { at?: Date; exceptRunId?: string | null; asker?: WorkAsker } = {},
): Promise<WorkStatus> {
  const at = o.at ?? new Date();
  const [counts, goals, lead] = await Promise.all([
    readWorkCounts(space, { since: dayStart(space.timezone, at), exceptRunId: o.exceptRunId ?? null }),
    readNoteGoals(deps.readNote, space),
    // Read only when it gates: no other caller needs it.
    input.requireLead ? readWorkLead(space, o.asker ?? {}) : UNCHECKED,
  ]);
  return decideWorkStatus(
    input,
    counts,
    localClock(at, space.timezone),
    { state: goals.state, count: goals.goals.length },
    lead,
  );
}

/** The kernel tool: what `core.call_tool` runs, and any agent the owner grants it to. */
export function workStatusKernelTool(deps: WorkStatusDeps) {
  return defineTool({
    name: WORK_STATUS_TOOL,
    title: "Work status",
    description: DESCRIPTION,
    input: workStatusInput,
    output: workStatusOutput,
    effect: "read",
    surface: ["automation", "agent"],
    async execute(input, ctx) {
      const status = await readWorkStatus(deps, ctx.space, input, {
        exceptRunId: ctx.run?.runId ?? null,
        asker: askerOf(ctx),
      });
      return { output: status };
    },
  });
}

/** Registers the kernel tool under `core` in every space (`createKernel({ host })`). */
export function workStatusHost(deps: WorkStatusDeps): HostContribution {
  return {
    enable(ctx) {
      ctx.register.tool(workStatusKernelTool(deps));
    },
  };
}

/** The lead's door: offered in a lead's own chat, like `children`, with no grant to list. */
export function workStatusTool(deps: WorkStatusDeps): HostTool {
  return {
    name: WORK_STATUS_TOOL,
    description: DESCRIPTION,
    input: workStatusInput,
    available: async (scope) => (await leadOf(scope)) !== null,
    summarize: () => "Reading the work status",
    async call(raw, hctx): Promise<HostToolResult> {
      if (!(await leadOf(hctx.scope))) return refuse("not_lead", sentences.notLead);
      const status = await readWorkStatus(deps, hctx.scope.space, raw as WorkStatusInput, {
        exceptRunId: hctx.scope.runId,
        asker: { agentId: hctx.scope.agentId },
      });
      return { ok: true, output: status, summary: status.why };
    },
  };
}
