import { AsyncLocalStorage } from "node:async_hooks";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Db, SpaceRef } from "../db.js";
import { DbError } from "../db-error.js";
import { SpaceNotFoundError } from "../errors.js";
import type { Adapter } from "../scope.js";
import { SCHEMA_NAME_RE } from "../tenant.js";
import { landlordAuthDatabase } from "./auth.js";
import { sqliteDb } from "./db.js";
import { acquireLock } from "./lockfile.js";
import { SQLITE_LANDLORD_MIGRATIONS, SQLITE_SPACE_MIGRATIONS, migrateSqlite } from "./migrate.js";
import { ensureVecTables, loadVec } from "./vec.js";

/**
 * SQLite backend: `<dir>/polvo.db` is the landlord, `<dir>/spaces/<schema_name>.db` one file
 * per space. Each file has one connection, opened (and migrated) on first use and cached.
 *
 * `DatabaseSync` is synchronous but transaction bodies `await`, so each file has a FIFO mutex:
 * a transaction holds it from `BEGIN IMMEDIATE` to `COMMIT`/`ROLLBACK`, a lone statement holds
 * it for that statement. Code already inside a transaction on a file (tracked per async context)
 * joins it instead of waiting on itself; a nested transaction is a SAVEPOINT.
 *
 * Inside a transaction callback, use only the `db` it is handed (or functions that take it).
 * A public `SpaceRef` function called there joins the transaction on SQLite, but on Postgres it
 * takes a second connection outside it, which can wait on the outer transaction's row locks.
 */

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async lock(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    return release;
  }
}

interface File {
  readonly path: string;
  readonly conn: DatabaseSync;
  readonly mutex: Mutex;
  /** Port for statements outside a transaction: each takes the mutex. */
  readonly db: Db;
  /** Port inside a transaction this async context holds. */
  readonly txDb: Db;
}

export interface SqliteDatabase {
  readonly dir: string;
  readonly adapter: Adapter;
  /**
   * Creates (or brings up to date) a space's file. Idempotent. The only way a space file comes
   * to exist: `onSpace`/`inSpaceTx` on a space without one throw {@link SpaceNotFoundError}.
   */
  migrateSpace(schemaName: string): void;
  /** Closes a space's connection and deletes its file, `-wal` and `-shm`. Irreversible. */
  destroySpace(schemaName: string): Promise<void>;
  /**
   * BetterAuth's `database` option (useAuthDatabase): a Kysely instance over the landlord
   * connection that queues on the landlord's mutex like polvo's own statements (sqlite/auth.ts).
   */
  authDatabase(): unknown;
  /** Closes every space connection and deletes every space file; the landlord stays (purgeInstance). Irreversible. */
  destroySpaceFiles(): Promise<void>;
  /** Closes everything and deletes every file in the directory. Irreversible. */
  destroyAll(): Promise<void>;
  /** Path of a space's file. */
  spacePath(schemaName: string): string;
  close(): Promise<void>;
}

export const LANDLORD_FILE = "polvo.db";
export const LOCK_FILE = "polvo.db.lock";

let active: SqliteDatabase | undefined;

/** The SQLite database `openDatabase` opened, for space provisioning (`migrateSpace`, `destroySpace`). */
export function activeSqlite(): SqliteDatabase {
  if (!active) throw new DbError("config", "no SQLite database is open");
  return active;
}

/** Set by `openDatabase`. */
export function setActiveSqlite(db: SqliteDatabase | undefined): void {
  active = db;
}

let spaceTemplate: string | undefined;

/**
 * Tests only (`@polvo/db/testing`): a migrated space file that a new space's file starts as a
 * copy of, instead of running every migration again. `undefined` turns it off.
 */
export function useSpaceTemplate(path: string | undefined): void {
  spaceTemplate = path;
}

/**
 * Files whose transaction (or savepoint) the current async context holds. A tx ends by flipping
 * `open`, so work spawned inside it and still running afterwards queues on the mutex again
 * instead of slipping into someone else's transaction. `nested` serializes the savepoints opened
 * directly inside this one: two sibling nested transactions run one after the other, each in its
 * own savepoint, so one's rollback never lands on the other's. While one is open (`child`), a
 * statement on this transaction's own `db` waits on `nested` too: run at once, it would land in the
 * child's savepoint and roll back with it.
 */
interface Hold {
  open: boolean;
  child: boolean;
  readonly nested: Mutex;
}

/** Savepoint names are unique per process, so a RELEASE or ROLLBACK TO names exactly its own. */
let savepoints = 0;
const held = new AsyncLocalStorage<Map<File, Hold>>();
const holding = (file: File): Hold | undefined => {
  const h = held.getStore()?.get(file);
  return h?.open ? h : undefined;
};

/**
 * `x REGEXP 'p'` in CHECKs: SQLite calls `regexp(p, x)`. NULL in, NULL out (CHECK passes). Every
 * connection to a polvo file needs it (sqlite/backup.ts too: a copy re-creates the CHECKs).
 */
export function regexp(pattern: unknown, value: unknown): number | null {
  if (typeof pattern !== "string" || typeof value !== "string") return null;
  return new RegExp(pattern).test(value) ? 1 : 0;
}

/**
 * A statement inside the transaction this context holds on `file`: now, or once the nested
 * transaction open in it ends (and any sibling queued before this statement).
 */
const inHold = async <T>(file: File, fn: () => T): Promise<T> => {
  const hold = holding(file);
  if (!hold?.child) return fn();
  const release = await hold.nested.lock();
  try {
    return fn();
  } finally {
    release();
  }
};

const run = <T>(file: File, fn: (db: Db) => Promise<T>): Promise<T> =>
  fn(holding(file) ? file.txDb : file.db);

/** One transaction on `file` (a savepoint when this context already holds one). */
const tx = async <T>(file: File, fn: (db: Db) => Promise<T>): Promise<T> => {
  const outer = held.getStore();
  const parent = holding(file);
  if (parent) return savepoint(file, parent, fn);
  const release = await file.mutex.lock();
  const hold: Hold = { open: true, child: false, nested: new Mutex() };
  try {
    file.conn.exec("BEGIN IMMEDIATE");
    try {
      const out = await held.run(new Map(outer ?? []).set(file, hold), () => fn(file.txDb));
      file.conn.exec("COMMIT");
      return out;
    } catch (err) {
      if (file.conn.isTransaction) file.conn.exec("ROLLBACK");
      throw err;
    }
  } finally {
    hold.open = false;
    release();
  }
};

/** A nested transaction: a savepoint inside the one this context holds, after its siblings. */
const savepoint = async <T>(file: File, parent: Hold, fn: (db: Db) => Promise<T>): Promise<T> => {
  const release = await parent.nested.lock();
  if (!parent.open) {
    // The enclosing transaction ended while this one queued: run as a transaction of its own.
    release();
    return tx(file, fn);
  }
  const name = `sp_${++savepoints}`;
  const hold: Hold = { open: true, child: false, nested: new Mutex() };
  try {
    file.conn.exec(`SAVEPOINT ${name}`);
    parent.child = true;
    try {
      const out = await held.run(new Map(held.getStore()).set(file, hold), () => fn(file.txDb));
      file.conn.exec(`RELEASE ${name}`);
      return out;
    } catch (err) {
      file.conn.exec(`ROLLBACK TO ${name}`);
      file.conn.exec(`RELEASE ${name}`);
      throw err;
    }
  } finally {
    hold.open = false;
    parent.child = false;
    release();
  }
};

/**
 * Opens the SQLite directory for this process: checks sqlite-vec loads, takes the lockfile,
 * opens and migrates the landlord. Space files open on first use. Every file is `0600` (its
 * `-wal` and `-shm` take the same mode).
 */
export function openSqlite(dir: string): SqliteDatabase {
  const probe = new DatabaseSync(":memory:", { allowExtension: true });
  try {
    loadVec(probe);
  } finally {
    probe.close();
  }
  mkdirSync(join(dir, "spaces"), { recursive: true, mode: 0o700 });
  const unlock = acquireLock(join(dir, LOCK_FILE));
  const files = new Map<string, File>();

  const openFile = (path: string, folder: string, space: boolean): File => {
    if (space && spaceTemplate && !existsSync(path)) copyFileSync(spaceTemplate, path);
    closeSync(openSync(path, "a", 0o600));
    chmodSync(path, 0o600);
    const conn = new DatabaseSync(path, { allowExtension: space, timeout: 5000 });
    try {
      conn.exec("PRAGMA journal_mode = WAL");
      conn.exec("PRAGMA synchronous = NORMAL");
      conn.exec("PRAGMA foreign_keys = ON");
      conn.function("regexp", { deterministic: true }, regexp);
      migrateSqlite(conn, folder);
      if (space) {
        loadVec(conn);
        ensureVecTables(conn);
      }
    } catch (err) {
      conn.close();
      throw err;
    }
    const mutex = new Mutex();
    const file: File = {
      path,
      conn,
      mutex,
      txDb: sqliteDb(conn, (fn) => inHold(file, fn)),
      db: sqliteDb(conn, async (fn) => {
        if (holding(file)) return inHold(file, fn);
        const release = await mutex.lock();
        try {
          return fn();
        } finally {
          release();
        }
      }),
    };
    return file;
  };

  let landlord: File | undefined;
  try {
    landlord = openFile(join(dir, LANDLORD_FILE), SQLITE_LANDLORD_MIGRATIONS, false);
  } catch (err) {
    unlock();
    throw err;
  }
  let closed = false;

  const spacePath = (schemaName: string): string => {
    if (!SCHEMA_NAME_RE.test(schemaName))
      throw new DbError("invalid", `invalid space schema name: ${schemaName}`);
    return join(dir, "spaces", `${schemaName}.db`);
  };

  /** A space's file. Only `create` (migrateSpace) makes a missing one; else a purged or unknown space throws. */
  const spaceFile = (schemaName: string, create = false): File => {
    if (closed) throw new DbError("config", "the SQLite database is closed");
    let file = files.get(schemaName);
    if (!file) {
      const path = spacePath(schemaName);
      if (!create && !existsSync(path)) throw new SpaceNotFoundError(schemaName);
      file = openFile(path, SQLITE_SPACE_MIGRATIONS, true);
      files.set(schemaName, file);
    }
    return file;
  };

  const landlordFile = (): File => {
    if (closed || !landlord) throw new DbError("config", "the SQLite database is closed");
    return landlord;
  };

  const closeFile = async (file: File): Promise<void> => {
    const release = await file.mutex.lock();
    try {
      file.conn.close();
    } finally {
      release();
    }
  };

  const adapter: Adapter = {
    onSpace: async (space: SpaceRef, fn) => run(spaceFile(space.schemaName), fn),
    inSpaceTx: async (space: SpaceRef, fn) => tx(spaceFile(space.schemaName), fn),
    onLandlord: async (fn) => run(landlordFile(), fn),
    inLandlordTx: async (fn) => tx(landlordFile(), fn),
  };

  let auth: unknown;

  return {
    dir,
    adapter,
    spacePath,
    migrateSpace: (schemaName) => void spaceFile(schemaName, true),
    destroySpace: async (schemaName) => {
      const path = spacePath(schemaName);
      const file = files.get(schemaName);
      if (file) {
        files.delete(schemaName);
        await closeFile(file);
      }
      for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
    },
    authDatabase: () =>
      (auth ??= landlordAuthDatabase({
        conn: landlordFile().conn,
        held: () => holding(landlordFile()) !== undefined,
        lock: () => landlordFile().mutex.lock(),
        inTx: (fn) => tx(landlordFile(), () => fn()),
        run: (fn) => inHold(landlordFile(), fn),
      })),
    destroySpaceFiles: async () => {
      for (const file of files.values()) await closeFile(file);
      files.clear();
      rmSync(join(dir, "spaces"), { recursive: true, force: true });
      mkdirSync(join(dir, "spaces"), { recursive: true, mode: 0o700 });
    },
    destroyAll: async () => {
      await close();
      for (const name of [LANDLORD_FILE, `${LANDLORD_FILE}-wal`, `${LANDLORD_FILE}-shm`])
        rmSync(join(dir, name), { force: true });
      rmSync(join(dir, "spaces"), { recursive: true, force: true });
    },
    close: () => close(),
  };

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const file of files.values()) await closeFile(file);
    files.clear();
    if (landlord) await closeFile(landlord);
    landlord = undefined;
    unlock();
  }
}
