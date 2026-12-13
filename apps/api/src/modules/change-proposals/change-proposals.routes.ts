import {
  changeProposalDecisionInput,
  changeProposalDecisionResult,
  changeProposalDetailSchema,
  changeProposalEditInput,
  changeProposalListQuery,
  changeProposalSummarySchema,
} from "@polvo/shared";
import { z } from "zod";
import type { RouteContext, ZApp } from "../../app.js";
import { requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";

export function changeProposalRoutes(app: ZApp, ctx: RouteContext) {
  const params = z.object({ id: z.uuid() });
  app.get(
    "/api/change-proposals",
    {
      schema: {
        querystring: changeProposalListQuery,
        response: { 200: z.array(changeProposalSummarySchema) },
      },
    },
    (req) =>
      ctx.deps.changeProposals.list(spaceOf(req), {
        ...(req.query.state ? { states: [req.query.state] } : {}),
        limit: req.query.limit,
      }),
  );
  app.get(
    "/api/change-proposals/:id",
    { schema: { params, response: { 200: changeProposalDetailSchema } } },
    (req) => ctx.deps.changeProposals.get(spaceOf(req), req.params.id),
  );
  app.post(
    "/api/change-proposals/:id/decision",
    {
      schema: {
        params,
        body: changeProposalDecisionInput,
        response: { 200: changeProposalDecisionResult },
      },
    },
    async (req) => {
      await requireSpaceOwner(req, "Only the space owner can decide a change proposal.");
      return {
        proposal: await ctx.deps.changeProposals.decide(
          spaceOf(req),
          req.params.id,
          req.body,
          userOf(req).id,
        ),
      };
    },
  );
  app.patch(
    "/api/change-proposals/:id",
    {
      schema: {
        params,
        body: changeProposalEditInput,
        response: { 200: changeProposalDetailSchema },
      },
    },
    async (req) => {
      await requireSpaceOwner(req, "Only the space owner can edit a change proposal.");
      return ctx.deps.changeProposals.edit(spaceOf(req), req.params.id, req.body, userOf(req).id);
    },
  );
}
