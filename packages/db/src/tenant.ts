import { DbError } from "./db-error.js";

/**
 * Guards `schemaName` before it is interpolated into `SET search_path` (identifiers cannot
 * be parameterized): `space_` + uuid without dashes.
 */
export const SCHEMA_NAME_RE = /^space_[0-9a-f]{32}$/;

/** `space_` + uuid without dashes. Asserts the result matches {@link SCHEMA_NAME_RE}. */
export function schemaNameForSpace(spaceId: string): string {
  const name = `space_${spaceId.replace(/-/g, "").toLowerCase()}`;
  if (!SCHEMA_NAME_RE.test(name)) {
    throw new DbError("invalid", `invalid space id, cannot derive schema name: ${spaceId}`);
  }
  return name;
}
