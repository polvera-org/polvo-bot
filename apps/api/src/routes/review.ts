// The owner's review queue (orchestration design 12.5, 12.6): the items waiting for the owner and
// the owner's decision. Behind the app's sign-in guard like every /api route, the same as
// `POST /api/approvals/:id/decision`: `by.userId` is the signed-in person, and only the space's
// owner decides (`requireSpaceOwner`; a plain member gets 403, review m3). A harness cannot reach
// the API (no session cookie, and the firewall rejects the port for pool users), so no agent
// decides an item, its own or another's.
import { OrchestrationService } from "@polvo/engine";
import type { Orchestration, ReviewView } from "@polvo/engine";
import { reviewDecisionInput, reviewDecisionResult, reviewListSchema } from "@polvo/shared";
import type { ReviewItemDto } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { childDto } from "./children.js";
import { requireSpaceOwner, spaceOf, userOf } from "../http/context.js";
import { ApiError } from "../http/errors.js";

const idParam = z.object({ id: z.uuid() });

/** The engine's view of an item, as the wire carries it. */
export function reviewDto(v: ReviewView): ReviewItemDto {
  return {
    ...v,
    reasons: v.reasons as ReviewItemDto["reasons"],
    createdAt: v.createdAt.toISOString(),
    decidedAt: v.decidedAt ? v.decidedAt.toISOString() : null,
  };
}

export function reviewRoutes(app: ZApp, ctx: RouteContext): void {
  const service = (): Orchestration => {
    const o = ctx.deps.kernel.services.maybe(OrchestrationService);
    if (!o)
      throw new ApiError(
        "service_unavailable",
        "The review queue is not available on this server.",
      );
    return o;
  };

  app.get("/api/review", { schema: { response: { 200: reviewListSchema } } }, async (req) => {
    const orch = service();
    const space = spaceOf(req);
    const [items, open, ready] = await Promise.all([
      orch.review.list(space),
      orch.review.count(space),
      orch.review.ready(space),
    ]);
    // The badge counts what the page lists as waiting: open items and ready children.
    return { items: items.map(reviewDto), ready: ready.map(childDto), open: open + ready.length };
  });

  app.post(
    "/api/review/:id/decision",
    {
      schema: {
        params: idParam,
        body: reviewDecisionInput,
        response: { 200: reviewDecisionResult },
      },
    },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can decide a review item.");
      const orch = service();
      const r = await orch.review.decide(spaceOf(req), req.params.id, {
        decision: req.body.decision,
        ...(req.body.note ? { note: req.body.note } : {}),
        by: { userId: userOf(req).id },
      });
      return { item: reviewDto(r.item), outcome: r.outcome };
    },
  );
}
