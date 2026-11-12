// A lead chat's children (orchestration design 11.8, 12.6): the list the chat shows, and the
// owner's stop and merge.
import { OrchestrationService } from "@polvo/engine";
import type { ChildView, Orchestration } from "@polvo/engine";
import { getThread } from "@polvo/db";
import { childListSchema, childMergeResult, childSchema, childStopInput } from "@polvo/shared";
import type { ChildDto } from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { inSpace, requireSpaceOwner, spaceOf, userOf } from "../http/context.js";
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

  // The owner's merge (design 12.5, 12.6). The same limits as the lead's `merge_child`: a child
  // over a limit gets an open review item and the answer `in_review`; the web links to /review.
  app.post(
    "/api/children/:id/merge",
    { schema: { params: idParam, response: { 200: childMergeResult } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can merge a child.");
      const orch = service();
      const r = await orch.merge(spaceOf(req), req.params.id, { by: { userId: userOf(req).id } });
      return { child: childDto(r.child), outcome: r.outcome };
    },
  );

  app.post(
    "/api/children/:id/stop",
    { schema: { params: idParam, body: childStopInput, response: { 200: childSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can stop a child.");
      const orch = service();
      const view = await orch.stop(spaceOf(req), req.params.id, {
        discard: req.body.discard,
        by: { userId: userOf(req).id },
      });
      return childDto(view);
    },
  );
}
