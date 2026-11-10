/**
 * Page rows, behind a small interface so the service runs on Postgres in the app and on memory
 * in other packages' tests (`@polvo/pages/testing`). The Postgres side uses the `@polvo/db`
 * repositories; the two statements they do not have (preview token, page lock) are plain SQL on
 * the same tenant client.
 */
import {
  createDeployment,
  createPage,
  deletePage,
  getDeployment,
  getDeploymentByPreviewToken,
  getDeploymentByVersion,
  getPage,
  getPageByName,
  getSpace,
  getSpaceBySlug,
  listDeployments,
  listPages,
  setPageLive,
  unpublishPage,
  updatePage,
  withLandlordDb,
  withSpaceDb,
  withSpaceTx,
  type DeploymentCreate,
  type Page,
  type PageDeployment,
  type Space,
  type TenantDb,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

export type PageRow = Page;
export type DeploymentRow = PageDeployment;

/** Everything the service does to page rows, inside one connection (and transaction when locked). */
export interface PageOps {
  listPages(): Promise<PageRow[]>;
  getPage(id: string): Promise<PageRow | null>;
  getPageByName(name: string): Promise<PageRow | null>;
  createPage(input: { name: string; title: string; sessionId?: string | null }): Promise<PageRow>;
  updateTitle(id: string, title: string): Promise<PageRow | null>;
  deletePage(id: string): Promise<boolean>;
  createDeployment(input: DeploymentCreate): Promise<DeploymentRow>;
  getDeployment(id: string): Promise<DeploymentRow | null>;
  getDeploymentByVersion(pageId: string, version: number): Promise<DeploymentRow | null>;
  getDeploymentByPreviewHash(hash: string): Promise<DeploymentRow | null>;
  /** Newest first. */
  listDeployments(pageId: string): Promise<DeploymentRow[]>;
  setPreview(deploymentId: string, hash: string | null, expiresAt: Date | null): Promise<void>;
  setLive(pageId: string, deploymentId: string): Promise<PageRow | null>;
  unpublish(pageId: string): Promise<PageRow | null>;
}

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

// --- Postgres ------------------------------------------------------------------------------

/** The subset of `pg.PoolClient` used here. */
interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

const tenant = (space: SpaceRef) => ({ spaceId: space.id, schemaName: space.schemaName });

function dbOps(db: TenantDb, client: SqlClient): PageOps {
  return {
    listPages: () => listPages(db),
    getPage: (id) => getPage(db, id),
    getPageByName: (name) => getPageByName(db, name),
    createPage: (input) => createPage(db, { name: input.name, title: input.title, sessionId: input.sessionId ?? null }),
    updateTitle: (id, title) => updatePage(db, id, { title }),
    deletePage: (id) => deletePage(db, id),
    createDeployment: (input) => createDeployment(db, input),
    getDeployment: (id) => getDeployment(db, id),
    getDeploymentByVersion: (pageId, version) => getDeploymentByVersion(db, pageId, version),
    getDeploymentByPreviewHash: (hash) => getDeploymentByPreviewToken(db, hash),
    listDeployments: (pageId) => listDeployments(db, pageId),
    async setPreview(deploymentId, hash, expiresAt) {
      await client.query("UPDATE page_deployments SET preview_token_hash = $2, preview_expires_at = $3 WHERE id = $1", [
        deploymentId,
        hash,
        expiresAt,
      ]);
    },
    setLive: (pageId, deploymentId) => setPageLive(db, pageId, deploymentId),
    unpublish: (pageId) => unpublishPage(db, pageId),
  };
}

const toSpaceRef = (s: Space | null): SpaceRef | null =>
  s && !s.archivedAt ? { id: s.id, schemaName: s.schemaName, slug: s.slug, timezone: s.timezone } : null;

/** In-process serialisation in front of the Postgres lock, so one process does not queue connections. */
function keyedMutex() {
  const tails = new Map<string, Promise<unknown>>();
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = tails.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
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

/** Page rows in the space schemas of the pool `@polvo/db` holds (`createPool` first). */
export function createDbPagesRepo(): PagesRepo {
  const mutex = keyedMutex();
  return {
    read: (space, fn) => withSpaceDb(tenant(space), (db, client) => fn(dbOps(db, client))),
    locked: (space, pageName, fn) =>
      mutex(`${space.id}:${pageName}`, () =>
        withSpaceTx(tenant(space), async (db, client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`polvo-page:${space.schemaName}:${pageName}`]);
          return fn(dbOps(db, client));
        }),
      ),
  };
}

export function createDbSpaceResolver(): SpaceResolver {
  return {
    bySlug: async (slug) => toSpaceRef(await withLandlordDb((db) => getSpaceBySlug(db, slug))),
    byId: async (id) => toSpaceRef(await withLandlordDb((db) => getSpace(db, id))),
  };
}

export { keyedMutex };
