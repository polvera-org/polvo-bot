import { chmodSync, closeSync, openSync, readFileSync, statSync, truncateSync } from "node:fs";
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

/** The lock file is neither a polvo lock nor an older polvo's pid file. */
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
  return take(path, false);
}

function take(path: string, legacyReplaced: boolean): () => void {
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
    if (code !== SQLITE_NOTADB) throw err;
    const legacy = legacyPid(path);
    if (legacy === undefined || legacyReplaced)
      throw new LockFileInvalidError(path, { cause: err });
    if (legacy !== process.pid && pidAlive(legacy))
      throw new DatabaseLockedError(path, legacy, { cause: err });
    // A pid file left by an older polvo whose process is gone: empty it in place (never delete,
    // see above); SQLite takes an empty file as a new database. Nothing in this process holds a
    // SQLite lock on it, since it was not a database, so the descriptor this opens drops none.
    truncateSync(path, 0);
    return take(path, true);
  }
  return () => {
    if (!conn.isOpen) return;
    if (conn.isTransaction) conn.exec("ROLLBACK");
    conn.close();
  };
}

/**
 * The pid in an older polvo's lock: a plain-text file holding only the owner's pid (written with
 * O_EXCL, never a SQLite database). `undefined` when the file is anything else.
 */
function legacyPid(path: string): number | undefined {
  if (statSync(path).size > 20) return undefined;
  const text = readFileSync(path, "utf8").trim();
  return /^[1-9]\d*$/.test(text) ? Number(text) : undefined;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (isErrno(err, "EPERM")) return true;
    if (isErrno(err, "ESRCH")) return false;
    throw err;
  }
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
