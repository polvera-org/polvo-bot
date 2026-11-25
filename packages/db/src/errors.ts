import { DbError } from "./db-error.js";
import { sqliteUniqueMatches } from "./sqlite/constraints.js";

export { DbError } from "./db-error.js";
export type { DbErrorCode } from "./db-error.js";

/**
 * The driver's error behind `err`: the first error with a `code` along its `cause` chain, past
 * this package's own errors (a {@link DbError}'s code is not the driver's).
 * node:sqlite errors carry `code: "ERR_SQLITE_ERROR"` and the SQLite result code in `errcode`.
 */
function driverError(
  err: unknown,
): { code: string; errcode?: unknown; constraint?: unknown; message?: unknown } | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && typeof cur === "object" && cur !== null; depth++) {
    const { code, cause } = cur as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && !(cur instanceof DbError)) return cur as { code: string };
    cur = cause;
  }
  return undefined;
}

/** SQLite extended result codes for a unique violation: UNIQUE and PRIMARY KEY constraints. */
const SQLITE_UNIQUE_CODES = new Set([2067, 1555]);

/** SQLite extended result codes of the other constraint failures → their Postgres codes. */
const SQLITE_PG_CODES = new Map<number, string>([
  [2067, "23505"], // UNIQUE
  [1555, "23505"], // PRIMARY KEY
  [787, "23503"], // FOREIGN KEY
  [275, "23514"], // CHECK
  [1299, "23502"], // NOT NULL
]);

/**
 * Postgres error code of a thrown error, if any (e.g. `23505` unique violation). SQLite
 * constraint failures (unique, foreign key, check, not null) map to the same codes, so callers
 * branch once.
 */
export function pgErrorCode(err: unknown): string | undefined {
  const e = driverError(err);
  if (e?.code === "ERR_SQLITE_ERROR") return SQLITE_PG_CODES.get(Number(e.errcode));
  return e?.code;
}

/**
 * True for a unique violation; `constraint` narrows it to one index or constraint name.
 * SQLite reports columns, not names: there the name is looked up in the SQLite migrations, and
 * a `table.col` substring of the message matches too.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = driverError(err);
  if (e?.code === "ERR_SQLITE_ERROR") {
    if (!SQLITE_UNIQUE_CODES.has(Number(e.errcode))) return false;
    if (constraint === undefined) return true;
    if (typeof e.message !== "string") return false;
    return e.message.includes(constraint) || sqliteUniqueMatches(e.message, constraint);
  }
  if (e?.code !== "23505") return false;
  if (constraint === undefined) return true;
  return e.constraint === constraint;
}

/**
 * A space's storage is gone or never existed: its SQLite file (purged, destroyed, or a schema
 * name no space was provisioned with). Postgres fails the same call on the missing schema.
 */
export class SpaceNotFoundError extends DbError<"space_not_found"> {
  constructor(readonly schemaName: string) {
    super("space_not_found", `space ${schemaName} does not exist: it was never provisioned, or it was purged`);
    this.name = "SpaceNotFoundError";
  }
}
