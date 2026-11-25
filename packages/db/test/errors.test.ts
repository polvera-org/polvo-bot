// The package's error base: every named error is a DbError (and a CodedError) and keeps the name,
// code and fields callers read; pgErrorCode looks through a DbError to the driver error it wraps.
import { CodedError } from "@polvo/base";
import { describe, expect, it } from "vitest";

import {
  DatabaseLockedError,
  DbError,
  LockFileInvalidError,
  SettingsTransferError,
  SpaceNotFoundError,
  SqliteBackupError,
  pgErrorCode,
} from "../src/index.js";
import { SpaceMigrationError } from "../src/pg/migrate.js";

const SCHEMA = `space_${"a".repeat(32)}`;

describe("DbError", () => {
  it("is the base of every named error, which keeps its name, code and fields", () => {
    const cause = new Error("driver said no");
    const cases: [DbError<string>, string, string, Record<string, unknown>][] = [
      [new SpaceNotFoundError(SCHEMA), "SpaceNotFoundError", "space_not_found", { schemaName: SCHEMA }],
      [new DatabaseLockedError("/d/polvo.db.lock", 42), "DatabaseLockedError", "database_locked", { pid: 42 }],
      [new LockFileInvalidError("/d/polvo.db.lock", { cause }), "LockFileInvalidError", "lock_file_invalid", { cause }],
      [new SqliteBackupError("copy_failed", "copying failed", { cause }), "SqliteBackupError", "copy_failed", { cause }],
      [new SettingsTransferError("bundle_invalid", "not a bundle"), "SettingsTransferError", "bundle_invalid", {}],
      [new SpaceMigrationError("id-1", SCHEMA, cause), "SpaceMigrationError", "migration", { spaceId: "id-1", cause }],
      [new DbError("config", "no database"), "DbError", "config", {}],
    ];
    for (const [err, name, code, fields] of cases) {
      expect(err).toBeInstanceOf(DbError);
      expect(err).toBeInstanceOf(CodedError);
      expect(err).toMatchObject({ name, code, ...fields });
    }
  });

  it("does not hide the driver's code from pgErrorCode", () => {
    const driver = Object.assign(new Error("duplicate key"), { code: "23505" });
    expect(pgErrorCode(new SpaceMigrationError("id-1", SCHEMA, driver))).toBe("23505");
    expect(pgErrorCode(new DbError("migration", "failed", { cause: driver }))).toBe("23505");
    expect(pgErrorCode(new DbError("invalid", "bad name"))).toBeUndefined();
  });
});
