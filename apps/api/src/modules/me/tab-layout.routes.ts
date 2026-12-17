// `/api/me/tab-layout`: the signed-in user's open tabs and panes, for the active space only
// (docs/plans/multiplexing-blueprint.md, section 2.8). User and space come from the session and
// the guard, never from the body. One document per user and space, replaced whole: last write
// wins, and `rev` counts the saves.
import { getTabLayout, putTabLayout } from "@polvo/db";
import {
  MAX_TAB_LAYOUT_BYTES,
  tabLayoutDtoSchema,
  tabLayoutPutSchema,
  tabLayoutSchema,
} from "@polvo/shared";
import type { TabLayoutDto } from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf, userOf } from "../../http/context.js";
import { invalid } from "../../http/errors.js";

/** The `{ "layout": … }` wrapper around the document, with room for whitespace. */
const WRAPPER_BYTES = 64;

const EMPTY: TabLayoutDto = { rev: 0, updatedAt: null, layout: null };

export function tabLayoutRoutes(app: ZApp, _ctx: RouteContext): void {
  app.get(
    "/api/me/tab-layout",
    { schema: { response: { 200: tabLayoutDtoSchema } } },
    async (req): Promise<TabLayoutDto> => {
      const row = await getTabLayout(userOf(req).id, spaceOf(req).id);
      if (!row) return EMPTY;
      // A stored document the schema no longer accepts reads as empty: the client pushes its own.
      const parsed = tabLayoutSchema.safeParse(row.layout);
      if (!parsed.success) return EMPTY;
      return { rev: row.rev, updatedAt: row.updatedAt.toISOString(), layout: parsed.data };
    },
  );

  app.put(
    "/api/me/tab-layout",
    {
      bodyLimit: MAX_TAB_LAYOUT_BYTES + WRAPPER_BYTES,
      schema: { body: tabLayoutPutSchema, response: { 200: tabLayoutDtoSchema } },
    },
    async (req): Promise<TabLayoutDto> => {
      const { layout } = req.body;
      try {
        const saved = await putTabLayout(userOf(req).id, spaceOf(req).id, layout);
        return { rev: saved.rev, updatedAt: saved.updatedAt.toISOString(), layout };
      } catch (err) {
        if (err instanceof RangeError) throw invalid("The layout is too large.");
        throw err;
      }
    },
  );
}
