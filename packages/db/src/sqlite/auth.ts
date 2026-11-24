import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import { Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler } from "kysely";
import type {
  CompiledQuery,
  DatabaseConnection,
  Dialect,
  Driver,
  QueryResult,
  Transaction,
  TransactionBuilder,
} from "kysely";

/**
 * BetterAuth on the SQLite landlord. BetterAuth handed a bare `DatabaseSync` would serialize the
 * connection through a mutex of its own, which polvo's transactions know nothing about: its
 * statements would land inside polvo's open transaction (and roll back with it), and the two
 * `BEGIN`s would collide. Instead it gets a Kysely instance whose driver goes through the
 * landlord file's own mutex, and whose transactions are polvo landlord transactions:
 *
 * - A lone statement takes the mutex for that statement, or joins the transaction its async
 *   context already holds (a BetterAuth hook that calls polvo inside a BetterAuth transaction).
 * - `transaction().execute(cb)` runs `cb` inside `inTx` (BEGIN IMMEDIATE, or a savepoint when the
 *   context already holds the landlord), so polvo code `cb` reaches joins it instead of waiting.
 *
 * The landlord's mutex is the only lock. Kysely's `SqliteAdapter` reports a single connection, so
 * Kysely would put a mutex of its own around every `acquireConnection`: a lone statement would take
 * Kysely's then polvo's, a transaction polvo's (inTx) then Kysely's, and one of each at once would
 * wait on each other for good. {@link LandlordSqliteAdapter} turns Kysely's off.
 */

/** What the landlord file lends BetterAuth (sqlite/adapter.ts). */
export interface LandlordAccess {
  readonly conn: DatabaseSync;
  /** True when the current async context holds the landlord's transaction. */
  held(): boolean;
  /** Takes the landlord's mutex; resolves to its release. */
  lock(): Promise<() => void>;
  /** One landlord transaction (a savepoint inside one this context holds). */
  inTx<T>(fn: () => Promise<T>): Promise<T>;
}

class LandlordConnection implements DatabaseConnection {
  constructor(
    private readonly conn: DatabaseSync,
    /** Set when this connection took the mutex (a lone statement), unset when it joined. */
    readonly release?: () => void,
  ) {}

  executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    return new Promise((resolve) => {
      const stmt = this.conn.prepare(q.sql);
      const params = q.parameters as SQLInputValue[];
      if (stmt.columns().length > 0) {
        resolve({ rows: stmt.all(...params) as R[] });
        return;
      }
      const { changes, lastInsertRowid } = stmt.run(...params);
      resolve({ rows: [], numAffectedRows: BigInt(changes), insertId: BigInt(lastInsertRowid) });
    });
  }

  // eslint-disable-next-line require-yield -- the interface wants a generator; SQLite cannot stream
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    await Promise.resolve();
    throw new Error("streaming is not supported on the SQLite landlord");
  }
}

function driver(access: LandlordAccess): Driver {
  const joined = (c: DatabaseConnection): Promise<void> =>
    (c as LandlordConnection).release
      ? Promise.reject(new Error("a BetterAuth transaction must run through the landlord's inTx"))
      : Promise.resolve();
  return {
    init: () => Promise.resolve(),
    acquireConnection: async () =>
      access.held()
        ? new LandlordConnection(access.conn)
        : new LandlordConnection(access.conn, await access.lock()),
    // `transaction()` already opened the transaction (inTx), and closes it when `cb` settles.
    beginTransaction: joined,
    commitTransaction: joined,
    rollbackTransaction: joined,
    releaseConnection: (c) => {
      (c as LandlordConnection).release?.();
      return Promise.resolve();
    },
    // The landlord file owns the connection and closes it.
    destroy: () => Promise.resolve(),
  };
}

/** SQLite's adapter without Kysely's connection mutex: polvo's landlord mutex serializes. */
class LandlordSqliteAdapter extends SqliteAdapter {
  override get supportsMultipleConnections(): boolean {
    return true;
  }
}

/** Kysely whose transactions are landlord transactions (see the top of this file). */
class LandlordKysely extends Kysely<unknown> {
  constructor(private readonly access: LandlordAccess) {
    const dialect: Dialect = {
      createAdapter: () => new LandlordSqliteAdapter(),
      createDriver: () => driver(access),
      createQueryCompiler: () => new SqliteQueryCompiler(),
      createIntrospector: (db) => new SqliteIntrospector(db),
    };
    super({ dialect });
  }

  override transaction(): TransactionBuilder<unknown> {
    const builder = super.transaction();
    const execute = builder.execute.bind(builder);
    return Object.assign(builder, {
      execute: <T>(cb: (trx: Transaction<unknown>) => Promise<T>): Promise<T> =>
        this.access.inTx(() => execute(cb)),
    });
  }
}

/**
 * The value for BetterAuth's `database` option on SQLite. BetterAuth takes `{ db, type }` as a
 * ready Kysely instance; `transaction: true` lets it run its multi-statement writes in one.
 */
export function landlordAuthDatabase(access: LandlordAccess): unknown {
  return { db: new LandlordKysely(access), type: "sqlite", transaction: true };
}
