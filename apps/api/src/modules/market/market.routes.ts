// The marketplace. Ids are catalog keys (`core/juno`), percent-encoded by the client.
import {
  marketEntryDetail,
  marketEntrySchema,
  marketExtras,
  marketInstallResult,
  marketRemoveResult,
  marketTeamInput,
  marketTeamResult,
  marketUndoInput,
  marketUpdateInput,
  marketUpdateResult,
} from "@polvo/shared";
import { z } from "zod";

import { creatorOf } from "../../agent-autonomy.js";
import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf, userOf } from "../../http/context.js";

const keyParam = z.object({ id: z.string().min(1).max(100) });

export function marketRoutes(app: ZApp, ctx: RouteContext): void {
  const { market } = ctx;

  app.get("/api/market", { schema: { response: { 200: z.object({ items: z.array(marketEntrySchema) }) } } }, async (req) => ({
    items: await market.list(spaceOf(req)),
  }));

  app.get("/api/market/extras", { schema: { response: { 200: marketExtras } } }, () => market.extras());

  app.post("/api/market/team", { schema: { body: marketTeamInput, response: { 200: marketTeamResult } } }, async (req) => ({
    added: await market.team(spaceOf(req), req.body.entryIds),
  }));

  app.get("/api/market/:id", { schema: { params: keyParam, response: { 200: marketEntryDetail } } }, (req) =>
    market.detail(spaceOf(req), req.params.id),
  );

  app.post("/api/market/:id/install", { schema: { params: keyParam, response: { 201: marketInstallResult } } }, async (req, reply) => {
    const r = await market.install(spaceOf(req), req.params.id, { by: await creatorOf(req) });
    // Added chat agents get their thread now, so they show in the chat list.
    for (const a of r.added) if (a.kind === "agent" && !a.alreadyHad) await ctx.deps.engine.threads.open(spaceOf(req), a.id);
    return reply.code(201).send({ entry: r.entry, kind: r.entry.kind, id: r.id, added: r.added });
  });

  app.post("/api/market/:id/undo", { schema: { params: keyParam, body: marketUndoInput } }, async (req, reply) => {
    await market.undo(spaceOf(req), req.params.id, req.body.ids, { userId: userOf(req).id });
    return reply.code(204).send();
  });

  app.post("/api/market/:id/update", { schema: { params: keyParam, body: marketUpdateInput, response: { 200: marketUpdateResult } } }, async (req) =>
    market.update(spaceOf(req), req.params.id, { keepCopy: req.body.keepCopy, by: await creatorOf(req) }),
  );

  app.delete("/api/market/:id", { schema: { params: keyParam, response: { 200: marketRemoveResult } } }, (req) =>
    market.remove(spaceOf(req), req.params.id, { userId: userOf(req).id }),
  );
}
