/**
 * Page rows, behind a small interface so the service runs on the database in the app and on
 * memory in other packages' tests (`@polvo/pages/testing`). The database side is the
 * `@polvo/db` pages usecases: row operations on one connection, or in one transaction holding
 * the page's lock.
 */
import {
  getSpace,
  getSpaceBySlug,
  withLockedPage,
  withPageRows,
  type Page,
  type PageDeployment,
  type PageRowOps,
  type Space,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

export type PageRow = Page;
export type DeploymentRow = PageDeployment;

/** Everything the service does to page rows, inside one connection (and transaction when locked). */
export type PageOps = PageRowOps;

export interface PagesRepo {
  /** Reads (and single-statement writes) on one connection. */
  read<T>(space: SpaceRef, fn: (ops: PageOps) => Promise<T>): Promise<T>;
  /**
   * One transaction holding the page's lock, keyed by page name (names never change). Two
   * deploys, publishes or rollbacks of one page never interleave, in this process or across
   * processes. A throw rolls back.
   */
  locked<T>(space: SpaceRef, pageName: string, fn: (ops: PageOps) => Promise<T>): Promise<T>;
}

/** Space lookups for the file server. Archived spaces resolve to null. */
export interface SpaceResolver {
  bySlug(slug: string): Promise<SpaceRef | null>;
  byId(id: string): Promise<SpaceRef | null>;
}

// --- Database ------------------------------------------------------------------------------

const toSpaceRef = (s: Space | null): SpaceRef | null =>
  s && !s.archivedAt ? { id: s.id, schemaName: s.schemaName, slug: s.slug, timezone: s.timezone } : null;

/** In-process serialisation in front of the database lock, so one process does not queue connections. */
function keyedMutex() {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = tails.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    // ignore: the tail only orders the next caller; this caller awaits `run` and sees the failure
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}

/** Page rows in the spaces of the database `@polvo/db` opened. */
export function createDbPagesRepo(): PagesRepo {
  const mutex = keyedMutex();
  return {
    read: (space, fn) => withPageRows(space, fn),
    locked: (space, pageName, fn) => mutex(`${space.id}:${pageName}`, () => withLockedPage(space, pageName, fn)),
  };
}

export function createDbSpaceResolver(): SpaceResolver {
  return {
    bySlug: async (slug) => toSpaceRef(await getSpaceBySlug(slug)),
    byId: async (id) => toSpaceRef(await getSpace(id)),
  };
}

export { keyedMutex };
