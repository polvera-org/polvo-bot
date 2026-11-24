import { isDb } from "./db.js";
import type { Db, SpaceRef } from "./db.js";
import { pgAdapter } from "./pg/adapter.js";

/**
 * Where a repository gets its connection. Each helper borrows one connection (or opens one
 * transaction) on the active backend for the length of `fn`. Internal: repositories and
 * usecases call these; nothing outside `@polvo/db` sees a `Db`.
 */
export interface Adapter {
  onSpace<T>(space: SpaceRef, fn: (db: Db) => Promise<T>): Promise<T>;
  inSpaceTx<T>(space: SpaceRef, fn: (db: Db) => Promise<T>): Promise<T>;
  onLandlord<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  inLandlordTx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

let adapter: Adapter = pgAdapter;

/** Switches the backend. `openDatabase` calls it; Postgres is the default. */
export function useAdapter(next: Adapter): void {
  adapter = next;
}

export const onSpace = <T>(space: SpaceRef, fn: (db: Db) => Promise<T>): Promise<T> =>
  adapter.onSpace(space, fn);
/** One transaction on the space; `fn` must not BEGIN / COMMIT itself. */
export const inSpaceTx = <T>(space: SpaceRef, fn: (db: Db) => Promise<T>): Promise<T> =>
  adapter.inSpaceTx(space, fn);
export const onLandlord = <T>(fn: (db: Db) => Promise<T>): Promise<T> => adapter.onLandlord(fn);
export const inLandlordTx = <T>(fn: (db: Db) => Promise<T>): Promise<T> =>
  adapter.inLandlordTx(fn);

/**
 * The public form of a space repository function written as `(db, …args)`. The first argument
 * is a `SpaceRef` (borrows a connection) or, until s5 removes the shim, a handle the caller
 * already holds (joins its connection and transaction). Usecases call the internal form.
 */
export function spaceFn<A extends unknown[], R>(
  fn: (db: Db, ...args: A) => Promise<R>,
): (target: SpaceRef | Db, ...args: A) => Promise<R> {
  return (target, ...args) =>
    isDb(target) ? fn(target, ...args) : onSpace(target, (db) => fn(db, ...args));
}

/**
 * The public form of a landlord repository function. `undefined` borrows a connection; a handle
 * joins the caller's (shim, until s5 drops the argument).
 */
export function landlordFn<A extends unknown[], R>(
  fn: (db: Db, ...args: A) => Promise<R>,
): (target: Db | undefined, ...args: A) => Promise<R> {
  return (target, ...args) =>
    target ? fn(target, ...args) : onLandlord((db) => fn(db, ...args));
}
