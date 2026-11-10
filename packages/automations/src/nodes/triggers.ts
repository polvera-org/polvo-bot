// The two core triggers: `core.schedule` and `core.manual` (architecture 9.2, 9.5).
import { defineNode } from "@polvo/kernel";
import { z } from "zod";

import {
  SCHEDULE_HELP,
  describeSchedule,
  isSchedule,
  nextSlot,
  parseAt,
} from "../schedule/slots.js";
import type { ScheduleHub } from "../triggers/schedule-hub.js";
import type { NodeWithExtras } from "./extras.js";

const scheduleConfig = z.strictObject({
  at: z
    .string()
    .trim()
    .refine(isSchedule, { error: SCHEDULE_HELP })
    .meta({
      title: "When",
      description: `In the space's time zone. ${SCHEDULE_HELP}`,
      widget: "schedule",
      examples: ["daily 08:00", "mon,wed,fri 09:30", "every 6h"],
    }),
});

const scheduleOutput = z.object({
  scheduledFor: z.string().meta({ description: "The time this run was scheduled for (ISO)." }),
  firedAt: z.string().meta({ description: "When it actually started (ISO)." }),
  by: z.string().optional().meta({ description: "Who started it, when it was run by hand." }),
  note: z.string().optional().meta({ description: "The note typed with a run by hand." }),
});

export function scheduleNode(hub: ScheduleHub): NodeWithExtras {
  const node = defineNode({
    type: "core.schedule",
    kind: "trigger",
    label: "Schedule",
    description: "Starts the automation at set times, in the space's time zone.",
    config: scheduleConfig,
    output: scheduleOutput,
    summarize: (c) => describeSchedule(c.at),
    arm: (ctx) => {
      parseAt(ctx.config.at); // a schedule that cannot be read must not arm silently
      return hub.add({
        space: ctx.space,
        automationId: ctx.automation.id,
        at: ctx.config.at,
        // The runtime's `fire` also understands `skip` and `quiet`; any other receiver ignores them.
        fire: (e) => ctx.fire(e),
      });
    },
  });
  const extras: NodeWithExtras = {
    ...(node as NodeWithExtras),
    category: "trigger",
    manualPayload: (_config, now) => ({
      scheduledFor: now.toISOString(),
      firedAt: now.toISOString(),
    }),
    nextFire: (config, now, timezone) =>
      typeof config.at === "string" && isSchedule(config.at)
        ? nextSlot(config.at, now, timezone)
        : null,
  };
  return extras;
}

const manualOutput = z.object({
  by: z.string().meta({ description: "Who pressed Run now." }),
  note: z.string().optional().meta({ description: "The note typed with the run, if any." }),
  text: z.string().meta({ description: "The same note, or empty text." }),
  firedAt: z.string().meta({ description: "When it started (ISO)." }),
});

export function manualNode(): NodeWithExtras {
  const node = defineNode({
    type: "core.manual",
    kind: "trigger",
    label: "Run by hand",
    description: "Starts only when someone presses Run now. Good for trying an automation out.",
    config: z.strictObject({}),
    output: manualOutput,
    summarize: () => "Runs when started by hand",
    // Nothing to listen to: "Run now" goes straight to the trigger manager.
    arm: () => Promise.resolve({ dispose: () => undefined }),
  });
  return { ...(node as NodeWithExtras), category: "trigger" };
}
