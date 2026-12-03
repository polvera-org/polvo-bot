// `work_status` (daily loop design 2.1): one read an automation can branch on, and a lead can ask,
// before a new batch of work starts. Is the space idle, is it inside the active hours, how many
// children may still start today, and how much waits on the owner. A pure read: no side effect,
// so a repeat is harmless.
//
// Two doors, one answer: a kernel tool registered under `core` (`workStatusHost`), which
// `core.call_tool` reaches on the automation surface, and a lead's host tool of the same name
// (`workStatusTool`), offered in a lead's own chat like `children`. The counts come from
// `readWorkCounts` in `@polvo/db`; the clock is the space's time zone.
import { defineTool } from "@polvo/kernel";
import type { HostContribution, SpaceRef } from "@polvo/kernel";
import { dayStart, readWorkCounts } from "@polvo/db";
import type { WorkCounts } from "@polvo/db";
import { z } from "zod";

import type { HostTool, HostToolResult } from "../extension/index.js";
import { refuse, sentences } from "./refusals.js";
import { leadOf } from "./service.js";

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
        "No new work while this many things wait on the owner (review items, approvals, open pull requests of children). Default 6.",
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
  })
  .refine((v) => v.fromHour !== v.toHour, {
    message: "fromHour and toHour must differ. For the whole day use 0 and 24.",
    path: ["toHour"],
  });
export type WorkStatusInput = z.output<typeof workStatusInput>;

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
});
export type WorkStatus = z.infer<typeof workStatusOutput>;

const DESCRIPTION =
  "Says whether to start a new batch of work now: go is true when nothing runs or waits for a slot and no child is working, it is inside the active hours, today's child cap is not reached and less than the cap waits on the owner. why says the first reason in one sentence. Counts are space-wide; your own run is not counted. Reads only.";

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

/**
 * The answer from the counts and the clock. `go` is idle && in hours && children left today &&
 * less than the cap waiting on the owner; `why` names the first of those that fails, in that order.
 */
export function decideWorkStatus(
  input: WorkStatusInput,
  counts: WorkCounts,
  clock: { localDate: string; localHour: number },
): WorkStatus {
  const idle = counts.runsActive === 0 && counts.runsQueued === 0 && counts.childrenWorking === 0;
  const hours = inHours(clock.localHour, input.fromHour, input.toHour);
  const left = Math.max(0, input.dailyChildCap - counts.childrenStartedToday);
  const ownerFree = counts.awaitingOwner < input.awaitingOwnerCap;
  let why: string;
  if (!idle) {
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
    go: idle && hours && left > 0 && ownerFree,
    why,
    ...clock,
    idle,
    ...counts,
    childrenLeftToday: left,
  };
}

/** The answer for `space` now. `exceptRunId`: the calling run, left out of the run counts. */
export async function readWorkStatus(
  space: SpaceRef,
  input: WorkStatusInput,
  o: { at?: Date; exceptRunId?: string | null } = {},
): Promise<WorkStatus> {
  const at = o.at ?? new Date();
  const counts = await readWorkCounts(space, {
    since: dayStart(space.timezone, at),
    exceptRunId: o.exceptRunId ?? null,
  });
  return decideWorkStatus(input, counts, localClock(at, space.timezone));
}

/** The kernel tool: what `core.call_tool` runs, and any agent the owner grants it to. */
export function workStatusKernelTool() {
  return defineTool({
    name: WORK_STATUS_TOOL,
    title: "Work status",
    description: DESCRIPTION,
    input: workStatusInput,
    output: workStatusOutput,
    effect: "read",
    surface: ["automation", "agent"],
    async execute(input, ctx) {
      const status = await readWorkStatus(ctx.space, input, { exceptRunId: ctx.run?.runId ?? null });
      return { output: status };
    },
  });
}

/** Registers the kernel tool under `core` in every space (`createKernel({ host })`). */
export function workStatusHost(): HostContribution {
  return {
    enable(ctx) {
      ctx.register.tool(workStatusKernelTool());
    },
  };
}

/** The lead's door: offered in a lead's own chat, like `children`, with no grant to list. */
export function workStatusTool(): HostTool {
  return {
    name: WORK_STATUS_TOOL,
    description: DESCRIPTION,
    input: workStatusInput,
    available: async (scope) => (await leadOf(scope)) !== null,
    summarize: () => "Reading the work status",
    async call(raw, hctx): Promise<HostToolResult> {
      if (!(await leadOf(hctx.scope))) return refuse("not_lead", sentences.notLead);
      const status = await readWorkStatus(hctx.scope.space, raw as WorkStatusInput, {
        exceptRunId: hctx.scope.runId,
      });
      return { ok: true, output: status, summary: status.why };
    },
  };
}
