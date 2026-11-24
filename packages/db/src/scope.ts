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
export const inLandlordTx = <T>(fn: (db: Db) => Promise<T>): Promise<T> => adapter.inLandlordTx(fn);

type Repo = (db: Db, ...args: never[]) => Promise<unknown>;
type Params<F> = F extends (db: Db, ...args: infer A) => Promise<unknown> ? A : never;
type Result<F> = F extends (db: Db, ...args: never[]) => Promise<infer R> ? R : never;

/** The public form of a space repository function `(db, …)`: `(space, …)`. */
export type OnSpace<F> = (space: SpaceRef, ...args: Params<F>) => Promise<Result<F>>;
/** The public form of a landlord repository function `(db, …)`: `(…)`. */
export type OnLandlord<F> = (...args: Params<F>) => Promise<Result<F>>;

function wrapAll<M extends object, W>(mod: M, wrap: (fn: Repo) => W): Record<string, W> {
  const out: Record<string, W> = {};
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value === "function") out[name] = wrap(value as Repo);
  }
  return out;
}

/**
 * The public forms of a space repository module's `(db, …)` functions: each takes a `SpaceRef`
 * and borrows one connection for the call. The package index destructures the ones it exports;
 * usecases import the `(db, …)` forms from the module and compose them in one transaction.
 */
export function spaceFns<M extends object>(mod: M): { [K in keyof M]: OnSpace<M[K]> } {
  return wrapAll(
    mod,
    (fn) =>
      (space: SpaceRef, ...args: never[]) =>
        onSpace(space, (db) => fn(db, ...args)),
  ) as unknown as { [K in keyof M]: OnSpace<M[K]> };
}

/** Like {@link spaceFns}, but each call runs in one transaction: for functions of several statements. */
export function spaceTxFns<M extends object>(mod: M): { [K in keyof M]: OnSpace<M[K]> } {
  return wrapAll(
    mod,
    (fn) =>
      (space: SpaceRef, ...args: never[]) =>
        inSpaceTx(space, (db) => fn(db, ...args)),
  ) as unknown as { [K in keyof M]: OnSpace<M[K]> };
}

/** The public forms of a landlord repository module's `(db, …)` functions: no handle argument. */
export function landlordFns<M extends object>(mod: M): { [K in keyof M]: OnLandlord<M[K]> } {
  return wrapAll(
    mod,
    (fn) =>
      (...args: never[]) =>
        onLandlord((db) => fn(db, ...args)),
  ) as unknown as {
    [K in keyof M]: OnLandlord<M[K]>;
  };
}
