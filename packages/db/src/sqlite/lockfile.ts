import { chmodSync, closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { isErrno } from "@polvo/base/node";

import { DbError } from "../db-error.js";

/** Another live process holds the directory's lock. */
export class DatabaseLockedError extends DbError<"database_locked"> {
  constructor(
    readonly path: string,
    /** The holder's pid, when it could be read. */
    readonly pid: number | undefined,
    options?: ErrorOptions,
  ) {
    super(
      "database_locked",
      `another polvo process${pid === undefined ? "" : ` (pid ${pid})`} is using this SQLite ` +
        `database (${path}). SQLite supports one polvo process; stop the other one first.`,
      options,
    );
    this.name = "DatabaseLockedError";
  }
}

/** The lock file is not a polvo lock. */
export class LockFileInvalidError extends DbError<"lock_file_invalid"> {
  constructor(
    readonly path: string,
    options?: ErrorOptions,
  ) {
    super(
      "lock_file_invalid",
      `${path} is not a polvo lock. If no polvo process is running, delete it and start again.`,
      options,
    );
    this.name = "LockFileInvalidError";
  }
}

/** SQLite's primary result code for "another connection holds the lock". */
const SQLITE_BUSY = 5;
const SQLITE_NOTADB = 26;
const resultCode = (err: unknown): number =>
  Number((err as { errcode?: unknown } | null)?.errcode) & 0xff;

/**
 * One polvo process per SQLite directory: locks, events and the per-file mutex are in-process.
 *
 * The lock is a kernel lock, so it dies with its process (a crash, `kill -9`, an OOM kill) and
 * nothing is ever stale: `polvo.db.lock` is a small SQLite database (mode 0600) in which the
 * holder keeps a write transaction (`BEGIN IMMEDIATE`, a RESERVED lock) open for its lifetime.
 * Another opener, in this process or another, gets SQLITE_BUSY at once. The holder's pid is
 * committed in the file first, only for the error message; it never decides anything.
 *
 * The file is never deleted (deleting a lock file lets two openers lock two different inodes),
 * and nothing opens it except through SQLite (closing any other descriptor on it would drop the
 * process's POSIX locks).
 */
export function acquireLock(path: string): () => void {
  create(path);
  const conn = new DatabaseSync(path); // timeout 0: a held lock fails at once
  try {
    conn.exec("CREATE TABLE IF NOT EXISTS owner (pid INTEGER NOT NULL)");
    conn.exec("BEGIN IMMEDIATE");
    conn.exec("DELETE FROM owner");
    conn.prepare("INSERT INTO owner (pid) VALUES (?)").run(process.pid);
    conn.exec("COMMIT");
    // Held until release or process exit. Another process may take the lock between COMMIT and
    // here; then this BEGIN is the one that fails, and exactly one of the two holds it.
    conn.exec("BEGIN IMMEDIATE");
  } catch (err) {
    const code = resultCode(err);
    const pid = code === SQLITE_BUSY ? holderPid(conn) : undefined;
    conn.close();
    if (code === SQLITE_BUSY) throw new DatabaseLockedError(path, pid, { cause: err });
    if (code === SQLITE_NOTADB) throw new LockFileInvalidError(path, { cause: err });
    throw err;
  }
  return () => {
    if (!conn.isOpen) return;
    if (conn.isTransaction) conn.exec("ROLLBACK");
    conn.close();
  };
}

/** Creates the lock file 0600 if it is missing; an existing one is left untouched. */
function create(path: string): void {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (err) {
    if (!isErrno(err, "EEXIST")) throw err;
  }
  chmodSync(path, 0o600);
}

/** The pid the holder committed. A RESERVED lock still lets readers in. */
function holderPid(conn: DatabaseSync): number | undefined {
  try {
    const row = conn.prepare("SELECT pid FROM owner").get() as { pid?: unknown } | undefined;
    return typeof row?.pid === "number" ? row.pid : undefined;
  } catch {
    // ignore: only for the message; a holder that has not committed its pid yet leaves no table
    return undefined;
  }
}
