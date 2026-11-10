import { automationInput, automationPatch, type AutomationNodeType } from "@polvo/shared";

import { coreNodeTypes, pluginManifests } from "../fixtures/plugins";
import { parse, route, type MockContext } from "../http";
import { strip, T, type AutomationRow, type AutomationRunRow } from "../types";
import { enabledPlugins } from "./plugins";
import { byNewest, getInSpace, inSpace, items } from "./util";

const SUMMARIES: Record<string, string> = {
  "core.schedule": "Started on schedule",
  "core.manual": "Started by hand",
  "core.agent_prompt": "Agent answered",
  "research.gather": "16 stories from 6 feeds",
  "research.digest": "5 kept, 11 dropped",
  "slack.message": "Message received",
  "slack.post": "Posted to channel",
};

/** Walk the nodes in order, one every ~0.9s, then finish the run. */
function simulate(ctx: MockContext, runId: string, automationId: string) {
  const runs = ctx.db.table<AutomationRunRow>(T.automationRuns);
  const step = (i: number) => {
    const run = runs.get(runId);
    if (!run) return;
    const nodes = run.nodes.map((n, j) =>
      j === i
        ? {
            ...n,
            status: "succeeded" as const,
            finishedAt: ctx.now(),
            summary: SUMMARIES[n.nodeId] ?? n.summary ?? "Done",
          }
        : j === i + 1
          ? { ...n, status: "running" as const, startedAt: ctx.now() }
          : n,
    );
    const done = i >= nodes.length - 1;
    runs.update(runId, {
      nodes,
      ...(done ? { status: "succeeded" as const, finishedAt: ctx.now() } : {}),
    });
    if (done) {
      ctx.db
        .table<AutomationRow>(T.automations)
        .update(automationId, { lastRunAt: ctx.now(), lastRunStatus: "succeeded" });
    } else ctx.later(900, () => step(i + 1));
  };
  ctx.later(900, () => step(0));
}

export const routes = [
  route("GET", "/automations", (ctx) =>
    items(inSpace<AutomationRow>(ctx, T.automations).sort(byNewest)),
  ),

  route("GET", "/automations/node-types", (ctx) => {
    const on = enabledPlugins(ctx);
    const types: AutomationNodeType[] = [...coreNodeTypes];
    for (const m of pluginManifests) if (on.has(m.id)) types.push(...m.contributes.automationNodes);
    return { items: types };
  }),

  route("GET", "/automations/:id", (ctx) =>
    strip(getInSpace<AutomationRow>(ctx, T.automations, ctx.params.id ?? "", "Automation")),
  ),

  route(
    "POST",
    "/automations",
    (ctx) => {
      const v = parse(automationInput, ctx.body);
      const now = ctx.now();
      return strip(
        ctx.db.table<AutomationRow>(T.automations).insert({
          ...v,
          id: ctx.uuid(),
          spaceId: ctx.space(),
          installedBy: null,
          marketEntryId: null,
          lastRunAt: null,
          lastRunStatus: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    },
    201,
  ),

  route("PATCH", "/automations/:id", (ctx) => {
    const a = getInSpace<AutomationRow>(ctx, T.automations, ctx.params.id ?? "", "Automation");
    const v = parse(automationPatch, ctx.body);
    return strip(
      ctx.db.table<AutomationRow>(T.automations).update(a.id, { ...v, updatedAt: ctx.now() }) ?? a,
    );
  }),

  route("DELETE", "/automations/:id", (ctx) => {
    const a = getInSpace<AutomationRow>(ctx, T.automations, ctx.params.id ?? "", "Automation");
    ctx.db.table<AutomationRow>(T.automations).remove(a.id);
    ctx.db.table<AutomationRunRow>(T.automationRuns).removeWhere((r) => r.automationId === a.id);
    return undefined;
  }),

  route(
    "POST",
    "/automations/:id/run",
    (ctx) => {
      const a = getInSpace<AutomationRow>(ctx, T.automations, ctx.params.id ?? "", "Automation");
      const now = ctx.now();
      const run: AutomationRunRow = {
        id: ctx.uuid(),
        spaceId: a.spaceId,
        automationId: a.id,
        status: "running",
        trigger: "manual",
        startedAt: now,
        finishedAt: null,
        nodes: a.nodes.map((n, i) => ({
          nodeId: n.id,
          status: i === 0 ? "running" : "pending",
          startedAt: i === 0 ? now : null,
          finishedAt: null,
          summary: null,
          error: null,
          sessionId: null,
        })),
      };
      ctx.db.table<AutomationRunRow>(T.automationRuns).insert(run);
      ctx.db
        .table<AutomationRow>(T.automations)
        .update(a.id, { lastRunAt: now, lastRunStatus: "running" });
      if (run.nodes.length > 0) simulate(ctx, run.id, a.id);
      else
        ctx.db
          .table<AutomationRunRow>(T.automationRuns)
          .update(run.id, { status: "succeeded", finishedAt: now });
      return strip(run);
    },
    201,
  ),

  route("GET", "/automations/:id/runs", (ctx) => {
    const a = getInSpace<AutomationRow>(ctx, T.automations, ctx.params.id ?? "", "Automation");
    return items(
      inSpace<AutomationRunRow>(ctx, T.automationRuns)
        .filter((r) => r.automationId === a.id)
        .sort((x, y) => y.startedAt.localeCompare(x.startedAt)),
    );
  }),

  route("GET", "/automation-runs/:id", (ctx) =>
    strip(
      getInSpace<AutomationRunRow>(ctx, T.automationRuns, ctx.params.id ?? "", "Automation run"),
    ),
  ),
];
