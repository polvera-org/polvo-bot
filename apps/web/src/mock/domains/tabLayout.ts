import { tabLayoutPutSchema, tabLayoutSchema, type TabLayoutDto } from "@polvo/shared";

import { parse, route } from "../http";

/**
 * `/api/me/tab-layout` in the demo: one row per space (the demo has one user), replaced whole on
 * every PUT (last write wins), `rev` counted from 1, and the same 400 for a document the shared
 * schema refuses. No row reads as `rev: 0` and no layout.
 */

export const TAB_LAYOUT_TABLE = "tabLayout";

type Row = TabLayoutDto & { id: string };

export const routes = [
  route("GET", "/me/tab-layout", (ctx): TabLayoutDto => {
    const row = ctx.db.table<Row>(TAB_LAYOUT_TABLE).get(ctx.space());
    // A stored document the schema no longer accepts reads as empty, as the server does.
    if (!row || !tabLayoutSchema.safeParse(row.layout).success) {
      return { rev: 0, updatedAt: null, layout: null };
    }
    const { id: _id, ...dto } = row;
    return dto;
  }),

  route("PUT", "/me/tab-layout", (ctx): TabLayoutDto => {
    const space = ctx.space();
    const { layout } = parse(tabLayoutPutSchema, ctx.body);
    const table = ctx.db.table<Row>(TAB_LAYOUT_TABLE);
    const before = table.get(space);
    const next: Row = { id: space, rev: (before?.rev ?? 0) + 1, updatedAt: ctx.now(), layout };
    if (before) table.update(space, next);
    else table.insert(next);
    const { id: _id, ...dto } = next;
    return dto;
  }),
];
