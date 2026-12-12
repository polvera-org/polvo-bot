import { getAutomationRun, listNodeRuns, listRecentAutomationRuns } from "@polvo/db";
import type { AutomationRun } from "@polvo/db";
import { getGhRun, listGhRepos, listGhRuns } from "@polvo/db/github";
import type { Redactor, SpaceRef } from "@polvo/kernel";
import { z } from "zod";

import { date, short, statuses } from "./runs.js";
import { boundedPage, boundValue, DiagnosticMissing } from "./tools.js";

export const automationsInput = z
  .strictObject({
    kind: z.enum(["automation", "github", "both"]).default("both"),
    automationId: z.uuid().optional(),
    automationRunId: z.uuid().optional(),
    ghRunId: z.uuid().optional(),
    repo: short.optional(),
    prNumber: z.number().int().positive().max(2147483647).optional(),
    status: statuses.optional(),
    since: date.optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .refine((o) => !(o.automationRunId && o.ghRunId), { message: "Pass just one detail ID." });

function automationSummary(run: AutomationRun) {
  const {
    id,
    automationId,
    automationVersion,
    status,
    skipReason,
    triggerType,
    costMicrousd,
    startedAt,
    finishedAt,
    createdAt,
  } = run;
  return {
    id,
    automationId,
    automationVersion,
    status,
    skipReason,
    triggerType,
    costMicrousd,
    startedAt,
    finishedAt,
    createdAt,
  };
}

export async function readAutomations(
  space: SpaceRef,
  o: z.output<typeof automationsInput>,
  redactor: Redactor,
) {
  const bounded = (value: unknown, max: number) => boundValue(redactor.redactJson(value), max);
  if (o.automationRunId) {
    const run = await getAutomationRun(space, o.automationRunId);
    if (!run || (o.automationId && o.automationId !== run.automationId))
      throw new DiagnosticMissing("No matching automation run in this space.");
    const steps = (await listNodeRuns(space, run.id)).map((s) => ({
      nodeId: s.nodeId,
      attempt: s.attempt,
      status: s.status,
      error: s.error,
      errorReason: s.errorReason,
      waitKind: s.waitKind,
      agentRunId: s.agentRunId,
      costMicrousd: s.costMicrousd,
      input: bounded(s.input, 2048),
      output: bounded(s.output, 2048),
    }));
    const displayed = boundedPage(redactor.redactJson(steps), steps.length, 50 * 1024);
    return {
      automation: automationSummary(run),
      steps: displayed,
      truncated: displayed.length < steps.length,
    };
  }
  if (o.ghRunId) {
    const run = await getGhRun(space, o.ghRunId);
    if (!run || (o.repo && run.fullName !== o.repo) || (o.prNumber && run.prNumber !== o.prNumber))
      throw new DiagnosticMissing("No matching GitHub run in this space.");
    return {
      github: {
        ...run,
        findings: bounded(run.findings, 24000),
        checks: bounded(run.checks, 24000),
      },
    };
  }
  return recentAutomations(space, o, redactor);
}

async function recentAutomations(
  space: SpaceRef,
  o: z.output<typeof automationsInput>,
  redactor: Redactor,
) {
  const [automations, github, repos] = await Promise.all([
    o.kind === "github"
      ? []
      : listRecentAutomationRuns(space, {
          ...(o.automationId ? { automationId: o.automationId } : {}),
          ...(o.status ? { status: o.status } : {}),
          ...(o.since ? { since: o.since } : {}),
          limit: o.limit,
        }),
    o.kind === "automation"
      ? []
      : listGhRuns(space, {
          ...(o.repo ? { fullName: o.repo } : {}),
          ...(o.prNumber ? { prNumber: o.prNumber } : {}),
          ...(o.status ? { state: o.status } : {}),
          ...(o.since ? { since: o.since } : {}),
          limit: o.limit,
        }),
    o.kind === "automation" ? [] : listGhRepos(space),
  ]);
  const page = <T>(rows: T[]) => boundedPage(redactor.redactJson(rows), o.limit, 17 * 1024);
  return {
    automations: page(automations.map(automationSummary)),
    github: page(github.map(({ findings: _findings, checks: _checks, ...run }) => run)),
    repos: page(
      repos
        .filter((r) => !o.repo || r.fullName === o.repo)
        .map((r) => ({
          fullName: r.fullName,
          paused: r.paused,
          lastPollAt: r.lastPollAt,
          lastPollOutcome: r.lastPollOutcome,
          lastPollMessage: r.lastPollMessage,
          lastPollOpenPrs: r.lastPollOpenPrs,
          nextPollAt: r.nextPollAt,
        })),
    ),
  };
}
