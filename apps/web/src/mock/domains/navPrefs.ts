import { EMPTY_NAV_PREFS, navPrefsPutSchema, type NavPrefsDto } from "@polvo/shared";

import { parse, route } from "../http";

/**
 * `/api/me/nav-prefs` in the demo: one row per space (the demo has one user), the same merge on
 * PUT (a list that is sent replaces the stored one; one that is left out stays) and the same 400
 * for a bad body. Only the fixture agents' ids exist, so no agent filtering beyond the schema.
 */

export const NAV_PREFS_TABLE = "navPrefs";

type Row = NavPrefsDto & { id: string };

export const routes = [
  route("GET", "/me/nav-prefs", (ctx): NavPrefsDto => {
    const row = ctx.db.table<Row>(NAV_PREFS_TABLE).get(ctx.space());
    if (!row) return { ...EMPTY_NAV_PREFS };
    const { id: _id, ...dto } = row;
    return dto;
  }),

  route("PUT", "/me/nav-prefs", (ctx): NavPrefsDto => {
    const space = ctx.space();
    const patch = parse(navPrefsPutSchema, ctx.body);
    const table = ctx.db.table<Row>(NAV_PREFS_TABLE);
    const before = table.get(space);
    const next: Row = {
      ...EMPTY_NAV_PREFS,
      ...before,
      ...patch,
      id: space,
      updatedAt: ctx.now(),
    };
    if (before) table.update(space, next);
    else table.insert(next);
    const { id: _id, ...dto } = next;
    return dto;
  }),
];
