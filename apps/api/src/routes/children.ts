// A lead chat's children (orchestration design 11.8): the list the chat shows, and the owner's
// stop. `merge-review` adds the owner's merge here.
import { OrchestrationService } from "@polvo/engine";
import type { ChildView, Orchestration } from "@polvo/engine";
import { getThread } from "@polvo/db";
import { childListSchema, childSchema, childStopInput } from "@polvo/shared";
import type { ChildDto } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { inSpace, spaceOf, userOf } from "../http/context.js";
import { ApiError, notFound } from "../http/errors.js";

const idParam = z.object({ id: z.uuid() });

/** The engine's view of a child, as the wire carries it. */
export function childDto(v: ChildView): ChildDto {
  return {
    ...v,
    reportedAt: v.reportedAt ? v.reportedAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

export function childrenRoutes(app: ZApp, ctx: RouteContext): void {
  const service = (): Orchestration => {
    const o = ctx.deps.kernel.services.maybe(OrchestrationService);
    if (!o) throw new ApiError("service_unavailable", "Children are not available on this server.");
    return o;
  };
  const mustChat = async (req: FastifyRequest, id: string) => {
    const t = await inSpace(req, (db) => getThread(db, id));
    if (!t) throw notFound("That chat");
    return t;
  };

  app.get(
    "/api/threads/:id/children",
    { schema: { params: idParam, response: { 200: childListSchema } } },
    async (req) => {
      const orch = service();
      const t = await mustChat(req, req.params.id);
      const views = await orch.children(spaceOf(req), t.id);
      return { items: views.map(childDto) };
    },
  );

  app.post(
    "/api/children/:id/stop",
    { schema: { params: idParam, body: childStopInput, response: { 200: childSchema } } },
    async (req) => {
      const orch = service();
      const view = await orch.stop(spaceOf(req), req.params.id, {
        discard: req.body.discard,
        by: { userId: userOf(req).id },
      });
      return childDto(view);
    },
  );
}
