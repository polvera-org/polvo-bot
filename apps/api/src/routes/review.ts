// The owner's review queue (orchestration design 12.5, 12.6; one queue, pr-proposals design 2.9;
// GitHub's entries, github-autofix design 2.6): everything waiting for the owner, and the owner's
// decision on a review item. Behind the app's sign-in guard like every /api route, the same as
// `POST /api/approvals/:id/decision`: `by.userId` is the signed-in person, and only the space's
// owner decides (`requireSpaceOwner`; a plain member gets 403, review m3). A harness cannot reach
// the API (no session cookie, and the firewall rejects the port for pool users), so no agent
// decides an item, its own or another's.
import {
  OrchestrationService,
  approvalSource,
  childSource,
  createReviewQueue,
  githubSource,
  proposalSource,
  reviewItemSource,
  waitingCount,
} from "@polvo/engine";
import type { Orchestration, QueueEntry, ReviewView } from "@polvo/engine";
import { reviewDecisionInput, reviewDecisionResult, reviewListSchema } from "@polvo/shared";
import type { QueueEntryDto, ReviewItemDto } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { childDto } from "./children.js";
import { GitHubControl } from "../plugins/registry.js";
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

/** One entry of the queue, as the wire carries it. */
export function queueEntryDto(e: QueueEntry): QueueEntryDto {
  return {
    ...e,
    since: e.since.toISOString(),
    expiresAt: e.expiresAt ? e.expiresAt.toISOString() : null,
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

  // The one queue (design 2.9) and, until the web reads `entries` only, the item and ready lists
  // it had. Each source is read once: the old lists are cut from what the queue read.
  app.get("/api/review", { schema: { response: { 200: reviewListSchema } } }, async (req) => {
    const orch = service();
    const space = spaceOf(req);
    const items = orch.review.list(space);
    const waiting = orch.review.waiting(space);
    // Read even if a source below fails first, so no promise is left without a handler.
    void items.catch(() => undefined); // ignore: awaited below, where its error is thrown
    void waiting.catch(() => undefined); // ignore: awaited below, where its error is thrown
    const proposals = ctx.deps.engine.proposals;
    // What the GitHub plugin's review loop leaves on GitHub (github-autofix design 2.6). The
    // plugin off in this space: none.
    const github = ctx.deps.kernel.services.maybe(GitHubControl);
    const queue = createReviewQueue([
      approvalSource(ctx.deps.engine.approvals),
      reviewItemSource(orch.review, () => items),
      childSource(orch.review, () => waiting, proposals),
      proposalSource(proposals, ctx.deps.engine.approvals),
      ...(github ? [githubSource((s) => github.queue(s))] : []),
    ]);
    const entries = await queue.list(space);
    const count = waitingCount(entries);
    const ready = (await waiting).filter((w) => w.why === "merge").map((w) => childDto(w.view));
    return {
      entries: entries.map(queueEntryDto),
      count,
      items: (await items).map(reviewDto),
      ready,
      open: count,
    };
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
