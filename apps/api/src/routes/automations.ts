// Automations, through `@polvo/automations`. A graph with errors saves while switched off and is
// refused (400 with the issues) when switched on or run.
import type { Automations } from "@polvo/automations";
import type { SpaceRef } from "@polvo/kernel";
import { automationNodeTypeSchema, automationRunSchema } from "@polvo/shared";
import type { AutomationRunDto } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { automationDto, graphFromDto, graphToDto } from "../dto/automation.js";
import type { NodeKindOf } from "../dto/automation.js";
import { automationRunDto } from "../dto/map.js";
import { automationInputExt, automationPatchExt } from "../dto/pending.js";
import { spaceOf, userOf } from "../http/context.js";
import { notFound } from "../http/errors.js";

const idParam = z.object({ id: z.uuid() });

export function kindsOf(automations: Automations, space: SpaceRef): NodeKindOf {
  const kinds = new Map(automations.catalog(space).nodeTypes.map((t) => [t.type, t.kind]));
  return (type) => kinds.get(type) ?? "action";
}

async function runDtoOf(automations: Automations, space: SpaceRef, runId: string): Promise<AutomationRunDto> {
  const d = await automations.getRun(space, runId);
  if (!d) throw notFound("That run");
  return automationRunDto(d.run, d.nodes);
}

export function automationRoutes(app: ZApp, ctx: RouteContext): void {
  const { automations } = ctx.deps;

  const one = async (space: SpaceRef, id: string) => {
    const v = await automations.get(space, id);
    if (!v) throw notFound("That automation");
    return automationDto(v, kindsOf(automations, space));
  };

  app.get("/api/automations", async (req) => {
    const space = spaceOf(req);
    const kindOf = kindsOf(automations, space);
    return { items: (await automations.list(space)).map((v) => automationDto(v, kindOf)) };
  });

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

  app.post("/api/automations", { schema: { body: automationInputExt } }, async (req, reply) => {
    const space = spaceOf(req);
    const b = req.body;
    const v = await automations.create(space, {
      name: b.name,
      description: b.description,
      graph: graphFromDto({ nodes: b.nodes, edges: b.edges }),
      enabled: b.enabled,
      ...(b.dailyCapMicrousd !== undefined ? { dailyCapMicrousd: b.dailyCapMicrousd } : {}),
    });
    return reply.code(201).send(automationDto(v, kindsOf(automations, space)));
  });

  app.get("/api/automations/:id", { schema: { params: idParam } }, (req) => one(spaceOf(req), req.params.id));

  app.patch("/api/automations/:id", { schema: { params: idParam, body: automationPatchExt } }, async (req) => {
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
    });
    return automationDto(v, kindsOf(automations, space));
  });

  app.delete("/api/automations/:id", { schema: { params: idParam } }, async (req, reply) => {
    const gone = await automations.remove(spaceOf(req), req.params.id, { userId: userOf(req).id });
    if (!gone) throw notFound("That automation");
    return reply.code(204).send();
  });

  app.post("/api/automations/:id/run", { schema: { params: idParam, response: { 201: automationRunSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const run = await automations.runNow(space, req.params.id, { userId: userOf(req).id });
    return reply.code(201).send(await runDtoOf(automations, space, run.id));
  });

  app.get(
    "/api/automations/:id/runs",
    { schema: { params: idParam, response: { 200: z.object({ items: z.array(automationRunSchema) }) } } },
    async (req) => {
      const space = spaceOf(req);
      if (!(await automations.get(space, req.params.id))) throw notFound("That automation");
      const runs = await automations.listRuns(space, req.params.id, 50);
      const items = [];
      for (const r of runs) items.push(await runDtoOf(automations, space, r.id));
      return { items };
    },
  );

  app.get("/api/automation-runs/:id", { schema: { params: idParam, response: { 200: automationRunSchema } } }, (req) =>
    runDtoOf(automations, spaceOf(req), req.params.id),
  );

  app.post("/api/automation-runs/:id/cancel", { schema: { params: idParam, response: { 200: automationRunSchema } } }, async (req) => {
    const space = spaceOf(req);
    const run = await automations.cancelRun(space, req.params.id, { userId: userOf(req).id });
    return runDtoOf(automations, space, run.id);
  });

  app.post("/api/automation-runs/:id/retry", { schema: { params: idParam, response: { 201: automationRunSchema } } }, async (req, reply) => {
    const space = spaceOf(req);
    const run = await automations.retryRun(space, req.params.id, { userId: userOf(req).id });
    return reply.code(201).send(await runDtoOf(automations, space, run.id));
  });
}
