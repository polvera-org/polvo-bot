// Spaces (host-level: no `x-space-id`). v1 has one owner, a member of every space.
import { getMembership, getSpace, listSpacesForUser, setSpaceArchived, updateSpace, withLandlordDb } from "@polvo/db";
import { spaceCreateInput, spacePatchInput, spaceSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { spaceDto } from "../dto/map.js";
import { userOf } from "../http/context.js";
import { ApiError, conflict, notFound } from "../http/errors.js";
import { createSpace } from "./instance.js";

const idParam = z.object({ id: z.uuid() });

export function spaceRoutes(app: ZApp, ctx: RouteContext): void {
  const none = { space: "none" } as const;

  app.get("/api/spaces", { config: none, schema: { response: { 200: z.object({ items: z.array(spaceSchema) }) } } }, async (req) => {
    const user = userOf(req);
    const rows = await withLandlordDb((db) => listSpacesForUser(db, user.id));
    return { items: rows.map((s) => spaceDto(s, s.ownerUserId === user.id ? "owner" : "member")) };
  });

  app.post("/api/spaces", { config: none, schema: { body: spaceCreateInput, response: { 201: spaceSchema } } }, async (req, reply) => {
    const user = userOf(req);
    const space = await createSpace(ctx, { name: req.body.name, ownerUserId: user.id, timeZone: req.body.timeZone });
    return reply.code(201).send(spaceDto(space, "owner"));
  });

  app.patch(
    "/api/spaces/:id",
    { config: none, schema: { params: idParam, body: spacePatchInput, response: { 200: spaceSchema } } },
    async (req) => {
      const user = userOf(req);
      const member = await withLandlordDb((db) => getMembership(db, req.params.id, user.id));
      if (!member) throw notFound("That space");
      const updated = await withLandlordDb((db) => updateSpace(db, req.params.id, { name: req.body.name }));
      const space = updated ?? (await withLandlordDb((db) => getSpace(db, req.params.id)));
      if (!space) throw notFound("That space");
      return spaceDto(space, member.role === "owner" ? "owner" : "member");
    },
  );

  /**
   * Archives a space: it leaves `GET /spaces`, its requests answer `space_forbidden`, and it is
   * closed in every package (no schedules fire). Its data stays. The last active space is refused.
   */
  app.post(
    "/api/spaces/:id/archive",
    { config: none, schema: { params: idParam, body: z.unknown().optional(), response: { 204: z.null() } } },
    async (req, reply) => {
      const user = userOf(req);
      const member = await withLandlordDb((db) => getMembership(db, req.params.id, user.id));
      const space = member ? await withLandlordDb((db) => getSpace(db, req.params.id)) : null;
      if (!member || !space || space.archivedAt) throw notFound("That space");
      if (member.role !== "owner") throw new ApiError("forbidden", "Only the space's owner can archive it.");
      const active = await withLandlordDb((db) => listSpacesForUser(db, user.id));
      if (active.length <= 1)
        throw conflict("This is your only space. Make another one before archiving this one.", { reason: "last_space" });
      await withLandlordDb((db) => setSpaceArchived(db, space.id, true));
      await ctx.deps.spaces.close(space.id).catch((err: unknown) => {
        req.log.warn({ spaceId: space.id, err }, "spaces: archived, but closing it failed");
      });
      return reply.code(204).send(null);
    },
  );
}
