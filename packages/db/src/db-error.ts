import { CodedError } from "@polvo/base";
import type { CodedErrorOptions } from "@polvo/base";

/**
 * The codes a plain {@link DbError} carries. The named subclasses keep the codes they always had
 * (`database_locked`, `lock_file_invalid`, `space_not_found`, `SqliteBackupErrorCode`,
 * `SettingsErrorCode`, `migration` for `SpaceMigrationError`).
 */
export type DbErrorCode =
  /** The database settings are wrong, or it is not open (or no longer open) for this call. */
  | "config"
  /** A migration could not run, or the database is newer than this code. */
  | "migration"
  /** The backend or the platform cannot do this. */
  | "unsupported"
  /** A name or value that must not reach SQL: a schema or database name, an identifier, a template. */
  | "invalid";

/**
 * The base of every error this package throws on purpose. Kept apart from `./errors.ts`, which
 * reads the SQLite migrations (so `./sqlite/migrate.ts` importing it would be a module cycle).
 */
export class DbError<Code extends string = DbErrorCode> extends CodedError<Code> {
  constructor(code: Code, message: string, options?: CodedErrorOptions<Record<string, unknown> | undefined>) {
    super(code, message, options);
    this.name = "DbError";
  }
}
