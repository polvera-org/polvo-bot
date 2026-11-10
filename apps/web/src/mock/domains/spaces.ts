import { spaceCreateInput, spacePatchInput } from "@polvo/shared";

import { OWNER } from "../fixtures";
import { notFound, parse, route } from "../http";
import { T, type PluginStateRow, type SpaceRow } from "../types";
import { slugify } from "./util";

/** `/me` and `/spaces` (host-level: no `x-space-id`). */
export const routes = [
  route("GET", "/me", () => ({ user: OWNER })),

  route("GET", "/spaces", (ctx) => ({
    items: ctx.db
      .table<SpaceRow>(T.spaces)
      .all()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  })),

  route(
    "POST",
    "/spaces",
    (ctx) => {
      const { name } = parse(spaceCreateInput, ctx.body);
      const id = ctx.uuid();
      const space: SpaceRow = {
        id,
        name,
        slug: slugify(name),
        shortId: id.slice(0, 4),
        role: "owner",
        createdAt: ctx.now(),
      };
      ctx.db.table<SpaceRow>(T.spaces).insert(space);
      // A new space can chat right away: the Claude harness starts enabled.
      ctx.db.table<PluginStateRow>(T.pluginStates).insert({
        id: `${id}:claude`,
        spaceId: id,
        pluginId: "claude",
        enabled: true,
        enabledAt: ctx.now(),
        config: {},
      });
      return space;
    },
    201,
  ),

  route("PATCH", "/spaces/:id", (ctx) => {
    const { name } = parse(spacePatchInput, ctx.body);
    const updated = ctx.db.table<SpaceRow>(T.spaces).update(ctx.params.id ?? "", { name });
    if (!updated) throw notFound("Space");
    return updated;
  }),
];
