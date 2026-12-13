import { diagnosticUsageTotals, getRun, listRunEvents, listRuns } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { isRecord } from "@polvo/base";
import { z } from "zod";

import { agentIdOf, runFilters, runUsage } from "./runs.js";
import { DiagnosticMissing } from "./tools.js";

export const usageInput = runFilters.extend({ runId: z.uuid().optional() });
const REQUEST_LIMIT = 150;

export async function readUsage(space: SpaceRef, o: z.output<typeof usageInput>) {
  const agentId = await agentIdOf(space, o);
  if (!o.runId) {
    const [runs, spaceTotals] = await Promise.all([
      listRuns(space, { agentId, since: o.since, limit: o.limit }),
      diagnosticUsageTotals(space, o.since),
    ]);
    return {
      items: runs.map((run) => ({
        runId: run.id,
        agentId: run.agentId,
        createdAt: run.createdAt,
        ...runUsage(run),
      })),
      spaceTotals,
    };
  }
  const run = await getRun(space, o.runId);
  if (!run || (agentId && run.agentId !== agentId))
    throw new DiagnosticMissing("No matching run in this space.");
  const events = await listRunEvents(space, run.id, {
    types: ["usage.request"],
    limit: REQUEST_LIMIT + 1,
  });
  // Preserve the harness accounting mode. A total is cumulative for its attempt. Request price
  // is API-equivalent on subscriptions, while the run's own cost is the amount charged.
  const requests = events.slice(0, REQUEST_LIMIT).flatMap((row) => {
    if (!isRecord(row.data)) return [];
    const {
      requestIndex,
      mode,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      costMicrousd,
      estimated,
      contextTokens,
    } = row.data;
    return [
      {
        seq: row.seq,
        at: row.createdAt,
        requestIndex,
        mode,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        costMicrousd,
        estimated,
        contextTokens,
      },
    ];
  });
  const totals = runUsage(run);
  const hasTotals =
    run.inputTokens > 0 ||
    run.outputTokens > 0 ||
    run.costMicrousd > 0 ||
    run.apiEquivMicrousd !== null ||
    (await listRunEvents(space, run.id, { types: ["usage"], limit: 1 })).length > 0;
  return {
    runId: run.id,
    totals,
    requests,
    truncated: events.length > REQUEST_LIMIT,
    granularity: requests.length ? "per_request" : hasTotals ? "run_total_only" : "none",
    requestCostBasis: "api_equivalent",
  };
}
