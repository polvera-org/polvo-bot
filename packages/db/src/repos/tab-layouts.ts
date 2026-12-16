import { MAX_TAB_LAYOUT_BYTES } from "@polvo/shared";

import { json, ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import { one } from "./util.js";
import { stamp } from "./rows.js";

/**
 * Open tabs and panes per user and space (landlord, `tab_layouts`): one JSON document, replaced
 * whole on every save. Last write wins; `rev` counts the saves and is incremented by the
 * statement, so two writers cannot read the same value. The document is stored raw: the API
 * validates it against `tabLayoutSchema` before it gets here.
 */

export interface StoredTabLayout {
  /** The document as saved; the caller validates it (a stored document may predate the schema). */
  layout: unknown;
  rev: number;
  updatedAt: Date;
}

export interface SavedTabLayout {
  rev: number;
  updatedAt: Date;
}

const doc = json<unknown>();

export const getTabLayout = async (
  db: Db,
  userId: string,
  spaceId: string,
): Promise<StoredTabLayout | null> => {
  const row = await db.one(sql`
    SELECT layout, rev, updated_at FROM tab_layouts
    WHERE user_id = ${userId} AND space_id = ${spaceId}`);
  return row
    ? {
        layout: doc.dec(row.layout, db.kind),
        rev: Number(row.rev),
        updatedAt: ts.dec(row.updated_at, db.kind),
      }
    : null;
};

/**
 * Replaces the user's layout in the space and returns its new `rev` (1 on the first save). A
 * document over `MAX_TAB_LAYOUT_BYTES` (UTF-8 bytes of its JSON; a schema-valid one never is) is
 * refused with a `RangeError` before any write. The caller must validate first: text that
 * Postgres cannot hold in `jsonb` (NUL, a lone surrogate) is refused by `tabLayoutSchema`, not
 * here. Step 4: the route sets a `bodyLimit` of about `MAX_TAB_LAYOUT_BYTES` plus the `{ layout }`
 * wrapper and answers 400 for a `RangeError`.
 */
export const putTabLayout = async (
  db: Db,
  userId: string,
  spaceId: string,
  layout: unknown,
): Promise<SavedTabLayout> => {
  const text = doc.enc(layout, db.kind) as string | undefined;
  if (typeof text !== "string") throw new TypeError("tab layout is not JSON");
  if (Buffer.byteLength(text) > MAX_TAB_LAYOUT_BYTES) {
    throw new RangeError(`tab layout is over ${MAX_TAB_LAYOUT_BYTES} bytes`);
  }
  const now = stamp(db.kind);
  const value = db.kind === "pg" ? sql`${text}::jsonb` : sql`${text}`;
  const row = one(
    await db.all(sql`
      INSERT INTO tab_layouts (user_id, space_id, layout, rev, created_at, updated_at)
      VALUES (${userId}, ${spaceId}, ${value}, 1, ${now}, ${now})
      ON CONFLICT (user_id, space_id) DO UPDATE SET
        layout = excluded.layout,
        rev = tab_layouts.rev + 1,
        updated_at = excluded.updated_at
      RETURNING rev, updated_at`),
    "putTabLayout",
  );
  return { rev: Number(row.rev), updatedAt: ts.dec(row.updated_at, db.kind) };
};
