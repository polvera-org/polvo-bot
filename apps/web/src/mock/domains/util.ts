import type { MockContext } from "../http";
import { notFound } from "../http";
import { strip } from "../types";

/** Rows of `table` in the active space. */
export function inSpace<R extends { spaceId: string; id: string }>(
  ctx: MockContext,
  table: string,
): R[] {
  const space = ctx.space();
  return ctx.db.table<R>(table).where((r) => r.spaceId === space);
}

/** One row of the active space, or 404 (rows of other spaces are invisible, like the API). */
export function getInSpace<R extends { spaceId: string; id: string }>(
  ctx: MockContext,
  table: string,
  id: string,
  what: string,
): R {
  const row = ctx.db.table<R>(table).get(id);
  if (!row || row.spaceId !== ctx.space()) throw notFound(what);
  return row;
}

/** List response shape every collection endpoint uses. */
export const items = <R extends { spaceId: string }>(rows: R[]) => ({ items: rows.map(strip) });

export const byNewest = <R extends { updatedAt?: string; createdAt: string }>(a: R, b: R) =>
  (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt);

export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return /^[a-z]/.test(slug) && slug.length >= 2 ? slug : `a-${slug || "agent"}`.slice(0, 40);
}
