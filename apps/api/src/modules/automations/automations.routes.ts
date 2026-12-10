// Automations, through `@polvo/automations`, answering the shapes of `packages/shared/src/automations.ts`.
// A graph with errors saves while switched off and is refused (400, `details.reason` `invalid_graph`
// with the issues) when switched on, run, or saved while on.
import { bundledAutomations, isParamSlot } from "@polvo/automations";
import type { AutomationView, Automations } from "@polvo/automations";
import { getThreadByAutomation, listActiveAutomationRuns, listAutomationRuns, listNodeRuns } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import {
  applyUpdateInput,
  automationGraphSchema,
  automationInput,
  automationNodeTypeSchema,
  automationPatch,
  automationRunSchema,
  automationSchema,
  automationUpdatePreviewSchema,
  bundledAutomationSchema,
  editorCatalogSchema,
  graphIssueSchema,
  installBundledInput,
  runNowInput,
  stepDecisionInput,
} from "@polvo/shared";
import type { AutomationDto, AutomationRunDto, BundledAutomationDto, EditorCatalog } from "@polvo/shared";
import { z } from "zod";

import { creatorOf } from "../../agent-autonomy.js";
import type { RouteContext, ZApp } from "../../app.js";
import { automationDto, automationRunDto, graphFromDto, graphToDto } from "../../dto/automation.js";
import type { AutomationFacts, NodeKindOf } from "../../dto/automation.js";
import { spaceOf, userOf } from "../../http/context.js";
import { conflict, notFound } from "../../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const stepParam = z.object({ id: z.uuid(), nodeId: z.string().min(1).max(64) });

export function kindsOf(automations: Automations, space: SpaceRef): NodeKindOf {
  const kinds = new Map(automations.catalog(space).nodeTypes.map((t) => [t.type, t.kind]));
  return (type) => kinds.get(type) ?? "action";
}

export function automationRoutes(app: ZApp, ctx: RouteContext): void {
  const { automations, kernel, engine, catalog: market } = ctx.deps;

  /** What every automation of the space shares: kinds, plugin names and states, the time zone. */
  function spaceFacts(space: SpaceRef): Omit<AutomationFacts, "lastRun" | "waitingRunId" | "threadId"> {
    const names = new Map(kernel.manifests().map((m) => [m.id, m.name]));
    const on = new Set(kernel.status(space.id).filter((s) => s.enabled && !s.error).map((s) => s.pluginId));
    return {
      kindOf: kindsOf(automations, space),
      timeZone: space.timezone,
      pluginName: (id) => names.get(id),
      pluginOn: (id) => on.has(id),
    };
  }

  /** The newest run, a run waiting for the owner, and the routine's thread: read from the rows. */
  async function runFacts(space: SpaceRef, automationId: string) {
    const [last] = await listAutomationRuns(space, automationId, 1);
    const lastRun = last ? automationRunDto(last, await listNodeRuns(space, last.id), space.timezone) : null;
    let waitingRunId: string | null = null;
    for (const run of await listActiveAutomationRuns(space, automationId)) {
      const nodes = await listNodeRuns(space, run.id);
      if (nodes.some((n) => n.status === "waiting" && n.waitKind === "approval")) {
        waitingRunId = run.id;
        break;
      }
    }
    const thread = await getThreadByAutomation(space, automationId);
    return { lastRun, waitingRunId, threadId: thread?.id ?? null };
  }

  async function dtoOf(space: SpaceRef, v: AutomationView, base = spaceFacts(space)): Promise<AutomationDto> {
    return automationDto(v, { ...base, ...(await runFacts(space, v.automation.id)) });
  }

  const one = async (space: SpaceRef, id: string) => {
    const v = await automations.get(space, id);
    if (!v) throw notFound("That automation");
    return dtoOf(space, v);
  };

  async function runDtoOf(space: SpaceRef, runId: string): Promise<AutomationRunDto> {
    const d = await automations.getRun(space, runId);
    if (!d) throw notFound("That run");
    return automationRunDto(d.run, d.nodes, space.timezone);
  }

  /** The catalog, plus the space's time zone and the plugins whose steps are off here. */
  function catalogOf(space: SpaceRef): EditorCatalog {
    const c = automations.catalog(space);
    const on = new Set(kernel.status(space.id).filter((s) => s.enabled && !s.error).map((s) => s.pluginId));
    const withNodes = new Set(c.nodeTypes.map((t) => t.pluginId));
    const unavailable = kernel
      .manifests()
      .filter((m) => m.provides.includes("automation_node") && !withNodes.has(m.id))
      .map((m) => ({
        pluginId: m.id,
        pluginName: m.name,
        reason: on.has(m.id)
          ? `${m.name} is switched on but is not working right now. Open it in Settings, under Plugins, to see why.`
          : `Switch ${m.name} on in Settings, under Plugins, to use its steps.`,
      }));
    return { ...c, branchOps: [...c.branchOps], timeZone: space.timezone, unavailable };
  }

  /** Ready-made automations of the plugins switched on here, with the graph they ship. */
  /** Whether any config value in the graph is a `{ "$param": name }` slot. */
  const hasParamSlot = (value: unknown): boolean =>
    isParamSlot(value) ||
    (value !== null && typeof value === "object" && Object.values(value).some(hasParamSlot));

  async function bundledOf(space: SpaceRef): Promise<BundledAutomationDto[]> {
    const kindOf = kindsOf(automations, space);
    const views = await automations.bundled(space);
    const entries = bundledAutomations(kernel.registry(space.id).bundles());
    return views.map((v) => {
      const entry = entries.find((e) => e.pluginId === v.pluginId && e.entry.key === v.key)?.entry;
      const g = graphToDto(entry?.graph, kindOf);
      return {
        pluginId: v.pluginId,
        key: v.key,
        version: v.version,
        name: v.name,
        summary: v.summary,
        whenOn: (v.pluginId === "bundles" ? market.listing(v.key)?.whenOn : undefined) ?? v.summary,
        installedId: v.installedId,
        needsSetup: (entry?.graph.nodes ?? []).some((n) => hasParamSlot(n.config)),
        tags: v.tags,
        nodes: g.nodes,
        edges: g.edges,
      };
    });
  }

  app.get("/api/automations", { schema: { response: { 200: z.object({ items: z.array(automationSchema) }) } } }, async (req) => {
    const space = spaceOf(req);
    const base = spaceFacts(space);
    const items: AutomationDto[] = [];
    for (const v of await automations.list(space)) items.push(await dtoOf(space, v, base));
    return { items };
  });

  /** The older, simpler list of step types (kept for the plugin screens). */
  app.get(
    "/api/automations/node-types",
    { schema: { response: { 200: z.object({ items: z.array(automationNodeTypeSchema) }) } } },
    (req) => ({
      items: automations.catalog(spaceOf(req)).nodeTypes.map((t) => ({
        type: t.type,
        kind: t.kind,
        label: t.label,
        description: t.description,
        pluginId: t.pluginId === "core" ? null : t.pluginId,
      })),
    }),
  );

  app.get("/api/automations/catalog", { schema: { response: { 200: editorCatalogSchema } } }, (req) => catalogOf(spaceOf(req)));

  app.post(
    "/api/automations/validate",
    { schema: { body: automationGraphSchema, response: { 200: z.object({ issues: z.array(graphIssueSchema) }) } } },
    async (req) => ({ issues: await automations.validate(spaceOf(req), graphFromDto(req.body)) }),
  );

  app.get("/api/automations/bundled", { schema: { response: { 200: z.object({ items: z.array(bundledAutomationSchema) }) } } }, async (req) => ({
    items: await bundledOf(spaceOf(req)),
  }));

  app.post(
    "/api/automations/bundled/install",
    { schema: { body: installBundledInput, response: { 201: automationSchema } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const offered = (await automations.bundled(space)).filter(
        (b) => b.key === req.body.key && (req.body.pluginId === undefined || b.pluginId === req.body.pluginId),
      );
      if (offered.length === 0) throw notFound("That ready-made automation");
      if (offered.length > 1) throw conflict("Two plugins offer an automation with that key. Say which plugin.", { reason: "ambiguous" });
      const entry = bundledAutomations(kernel.registry(space.id).bundles()).find(
        (e) => e.pluginId === offered[0]!.pluginId && e.entry.key === offered[0]!.key,
      )?.entry;
      if ((entry?.graph.nodes ?? []).some((n) => hasParamSlot(n.config)))
        throw conflict("This one is set up per repository. Switch it on for a repository in the plugin's settings.", {
          reason: "needs_setup",
        });
      // Installs the agents and skills it needs too (`bundleDeps`), and the copy switched off. The
      // agents it adds follow the installing person's rule for working without asking (#390).
      const v = await automations.install(space, offered[0]!.pluginId, offered[0]!.key, { by: await creatorOf(req) });
      return reply.code(201).send(await dtoOf(space, v));
    },
  );

  app.post("/api/automations", { schema: { body: automationInput, response: { 201: automationSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const b = req.body;
    const v = await automations.create(space, {
      name: b.name,
      description: b.description,
      graph: graphFromDto({ nodes: b.nodes, edges: b.edges }),
      enabled: b.enabled,
      ...(b.dailyCapMicrousd !== undefined ? { dailyCapMicrousd: b.dailyCapMicrousd } : {}),
      by: { userId: userOf(req).id },
    });
    return reply.code(201).send(await dtoOf(space, v));
  });

  app.get("/api/automations/:id", { schema: { params: idParam, response: { 200: automationSchema } } }, (req) => one(spaceOf(req), req.params.id));

  app.patch("/api/automations/:id", { schema: { params: idParam, body: automationPatch, response: { 200: automationSchema } } }, async (req) => {
    const space = spaceOf(req);
    const b = req.body;
    let graph: ReturnType<typeof graphFromDto> | undefined;
    if (b.nodes !== undefined || b.edges !== undefined) {
      const current = await automations.get(space, req.params.id);
      if (!current) throw notFound("That automation");
      const was = graphToDto(current.automation.graph, kindsOf(automations, space));
      graph = graphFromDto({ nodes: b.nodes ?? was.nodes, edges: b.edges ?? was.edges });
    }
    const v = await automations.update(space, req.params.id, {
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.description !== undefined ? { description: b.description } : {}),
      ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
      ...(graph ? { graph } : {}),
      ...(b.dailyCapMicrousd !== undefined ? { dailyCapMicrousd: b.dailyCapMicrousd } : {}),
      by: { userId: userOf(req).id },
    });
    return dtoOf(space, v);
  });

  app.delete("/api/automations/:id", { schema: { params: idParam } }, async (req, reply) => {
    const gone = await automations.remove(spaceOf(req), req.params.id, { userId: userOf(req).id });
    if (!gone) throw notFound("That automation");
    return reply.code(204).send();
  });

  /** A copy, switched off, made by hand (it no longer follows a plugin's version). */
  app.post("/api/automations/:id/duplicate", { schema: { params: idParam, response: { 201: automationSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const from = await automations.get(space, req.params.id);
    if (!from) throw notFound("That automation");
    const a = from.automation;
    const v = await automations.create(space, {
      name: `${a.name} (copy)`.slice(0, 120),
      description: a.description,
      graph: a.graph,
      enabled: false,
      dailyCapMicrousd: a.dailyCapMicrousd,
      by: { userId: userOf(req).id },
    });
    return reply.code(201).send(await dtoOf(space, v));
  });

  app.get(
    "/api/automations/:id/update-preview",
    { schema: { params: idParam, response: { 200: automationUpdatePreviewSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const kindOf = kindsOf(automations, space);
      const p = await automations.previewUpdate(space, req.params.id);
      return {
        source: p.source,
        current: { name: p.current.name, description: p.current.description, ...graphToDto(p.current.graph, kindOf) },
        incoming: { name: p.incoming.name, description: p.incoming.description, ...graphToDto(p.incoming.graph, kindOf) },
        diff: p.diff,
      };
    },
  );

  /** Takes the plugin's version. An edited copy needs `force` (409 `edited` otherwise). On stays on only if it can run. */
  app.post(
    "/api/automations/:id/update",
    { schema: { params: idParam, body: applyUpdateInput.nullish(), response: { 200: automationSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const v = await automations.updateFromSource(space, req.params.id, {
        force: req.body?.force === true,
        // An agent the update brings back follows the updating person's rule (#390).
        by: await creatorOf(req),
      });
      return dtoOf(space, v);
    },
  );

  app.post(
    "/api/automations/:id/run",
    { schema: { params: idParam, body: runNowInput.nullish(), response: { 201: automationRunSchema } } },
    async (req, reply) => {
      const space = spaceOf(req);
      const note = req.body?.note?.trim();
      const run = await automations.runNow(space, req.params.id, { userId: userOf(req).id, ...(note ? { note } : {}) });
      return reply.code(201).send(await runDtoOf(space, run.id));
    },
  );

  app.get(
    "/api/automations/:id/runs",
    {
      schema: {
        params: idParam,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }),
        response: { 200: z.object({ items: z.array(automationRunSchema) }) },
      },
    },
    async (req) => {
      const space = spaceOf(req);
      if (!(await automations.get(space, req.params.id))) throw notFound("That automation");
      const runs = await automations.listRuns(space, req.params.id, req.query.limit ?? 50);
      const items: AutomationRunDto[] = [];
      for (const r of runs) items.push(automationRunDto(r, await listNodeRuns(space, r.id), space.timezone));
      return { items };
    },
  );

  app.get("/api/automation-runs/:id", { schema: { params: idParam, response: { 200: automationRunSchema } } }, (req) =>
    runDtoOf(spaceOf(req), req.params.id),
  );

  /** The owner's yes or no to a step waiting for their OK ("Wait for my OK", or a step that goes out). */
  app.post(
    "/api/automation-runs/:id/steps/:nodeId/decision",
    { schema: { params: stepParam, body: stepDecisionInput, response: { 200: automationRunSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const d = await automations.getRun(space, req.params.id);
      if (!d) throw notFound("That run");
      const wait = d.waitingOn.find((w) => w.nodeId === req.params.nodeId && w.kind === "approval");
      if (!wait) throw conflict("That step is not waiting for you any more.", { reason: "not_waiting" });
      const current = await engine.approvals.view(space, wait.ref);
      if (current.status !== "pending") throw conflict("That was answered already.", { reason: "not_waiting", status: current.status });
      // The runner wakes on `approval.resolved`; the run moves on in the background.
      await engine.approvals.decide(space, wait.ref, req.body.decision, { userId: userOf(req).id, via: "app" });
      return runDtoOf(space, req.params.id);
    },
  );

  app.post("/api/automation-runs/:id/cancel", { schema: { params: idParam, response: { 200: automationRunSchema } } }, async (req) => {
    const space = spaceOf(req);
    const run = await automations.cancelRun(space, req.params.id, { userId: userOf(req).id });
    return runDtoOf(space, run.id);
  });

  app.post("/api/automation-runs/:id/retry", { schema: { params: idParam, response: { 201: automationRunSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const run = await automations.retryRun(space, req.params.id, { userId: userOf(req).id });
    return reply.code(201).send(await runDtoOf(space, run.id));
  });
}
