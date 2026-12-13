import { agentScorecardInput } from "@polvo/shared";
import { scorecardDto } from "../dto/scorecard.js";
import { createScorecard } from "../scorecard/index.js";
import type { EngineExtension } from "@polvo/engine";
import { z } from "zod";

import type { ApiDeps } from "../deps.js";
import { automationsInput, readAutomations } from "./automations.js";
import { date, readRun, readRuns, runInput, runsInput, short } from "./runs.js";
import { readSystem, systemInput } from "./system.js";
import { boundedPage, diagnosticTool } from "./tools.js";
import { readUsage, usageInput } from "./usage.js";

const logsInput = z
  .strictObject({
    since: date.optional(),
    until: date.optional(),
    minLevel: z.enum(["debug", "info", "warn", "error", "fatal"]).optional(),
    query: short.optional(),
    area: short.optional(),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .refine((o) => !o.since || !o.until || o.since <= o.until, {
    message: "since must be at or before until.",
  });

export function createDiagnosticsExtension(
  deps: ApiDeps & Required<Pick<ApiDeps, "logStore">>,
  startedAt: Date,
): EngineExtension {
  const { logStore, redactor } = deps;
  const scorecard = deps.scorecard ?? createScorecard();
  const audit = { redactor, log: deps.log.child({ area: "diagnostics" }, { level: "info" }) };
  return {
    name: "diagnostics",
    hostTools: [
      diagnosticTool(audit, {
        name: "read_my_scorecard",
        resource: "scorecard",
        description: "Read your own merged pull request scorecard for up to 90 days.",
        input: agentScorecardInput,
        selfScoped: true,
        read: async (space, input, agentId) =>
          scorecardDto(await scorecard.read(space, agentId, input), redactor),
      }),
      diagnosticTool(audit, {
        name: "diagnostics_logs",
        resource: "server_log",
        description: "Read a bounded snapshot of server logs visible to this space.",
        input: logsInput,
        read: (space, o) => {
          const snapshot = logStore.query({
            spaceId: space.id,
            spaceSlug: space.slug,
            redactor,
            limit: o.limit,
            ...(o.since ? { since: o.since.getTime() } : {}),
            ...(o.until ? { until: o.until.getTime() } : {}),
            ...(o.minLevel ? { minLevel: o.minLevel } : {}),
            ...(o.query ? { query: o.query } : {}),
            ...(o.area ? { area: o.area } : {}),
          });
          // Keep the newest entries and reserve room for the snapshot envelope.
          const entries = boundedPage(
            [...snapshot.entries].reverse(),
            o.limit,
            59 * 1024,
          ).reverse();
          return {
            ...snapshot,
            entries,
            truncated: snapshot.truncated || entries.length < snapshot.entries.length,
          };
        },
      }),
      diagnosticTool(audit, {
        name: "diagnostics_runs",
        resource: "runs",
        description: "List recent runs in this space.",
        input: runsInput,
        targetId: (o) => o.threadId ?? o.sessionId ?? o.agentId,
        read: (space, o) => readRuns(space, o, redactor),
      }),
      diagnosticTool(audit, {
        name: "diagnostics_run",
        resource: "runs",
        description: "Read one run and pages of its events and transcript.",
        input: runInput,
        targetId: (o) => o.runId ?? o.threadId,
        read: (space, o) => readRun(space, o, redactor),
      }),
      diagnosticTool(audit, {
        name: "diagnostics_automations",
        resource: "automations",
        description: "Read automation runs, GitHub runs and repository poll summaries.",
        input: automationsInput,
        targetId: (o) => o.automationRunId ?? o.ghRunId ?? o.automationId,
        read: (space, o) => readAutomations(space, o, redactor),
      }),
      diagnosticTool(audit, {
        name: "diagnostics_system",
        resource: "system_state",
        description: "Read server status and this space's recorded plugin health.",
        input: systemInput,
        read: (space, o) => readSystem(deps, startedAt, space, o.refreshHealth),
      }),
      diagnosticTool(audit, {
        name: "diagnostics_usage",
        resource: "usage",
        description:
          "Read run usage and request estimates. Total-mode requests are cumulative. Request prices are API-equivalent.",
        input: usageInput,
        targetId: (o) => o.runId ?? o.agentId,
        read: readUsage,
      }),
    ],
  };
}
