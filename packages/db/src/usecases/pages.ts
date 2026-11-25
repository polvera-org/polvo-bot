/**
 * Multi-statement and transactional operations for `packages/pages`: one named function
 * per former handle-holding block, each on one connection (`onSpace`) or one transaction
 * (`inSpaceTx`).
 *
 * The page service interleaves file-system steps (commit a deploy, switch the live link) with
 * its row writes, so it gets a set of page operations bound to one connection or one locked
 * transaction rather than one function per block. No `Db` crosses the boundary.
 */
import { nullable, ts } from "../codec.js";
import type { Db, SpaceRef } from "../db.js";
import {
  createDeployment,
  createPage,
  deletePage,
  getDeployment,
  getDeploymentByPreviewToken,
  getDeploymentByVersion,
  getPage,
  getPageByName,
  listDeployments,
  listPages,
  setPageLive,
  unpublishPage,
  updatePage,
  type DeploymentCreate,
  type Page,
  type PageDeployment,
} from "../repos/pages.js";
import { inSpaceTx, onSpace } from "../scope.js";
import { sql } from "../sql.js";

/** Everything the page service does to page rows, on one connection (or one locked transaction). */
export interface PageRowOps {
  listPages(): Promise<Page[]>;
  getPage(id: string): Promise<Page | null>;
  getPageByName(name: string): Promise<Page | null>;
  createPage(input: { name: string; title: string; sessionId?: string | null }): Promise<Page>;
  updateTitle(id: string, title: string): Promise<Page | null>;
  deletePage(id: string): Promise<boolean>;
  createDeployment(input: DeploymentCreate): Promise<PageDeployment>;
  getDeployment(id: string): Promise<PageDeployment | null>;
  getDeploymentByVersion(pageId: string, version: number): Promise<PageDeployment | null>;
  getDeploymentByPreviewHash(hash: string): Promise<PageDeployment | null>;
  /** Newest first. */
  listDeployments(pageId: string): Promise<PageDeployment[]>;
  setPreview(deploymentId: string, hash: string | null, expiresAt: Date | null): Promise<void>;
  setLive(pageId: string, deploymentId: string): Promise<Page | null>;
  unpublish(pageId: string): Promise<Page | null>;
}

function pageRowOps(db: Db): PageRowOps {
  return {
    listPages: () => listPages(db),
    getPage: (id) => getPage(db, id),
    getPageByName: (name) => getPageByName(db, name),
    createPage: (input) =>
      createPage(db, { name: input.name, title: input.title, sessionId: input.sessionId ?? null }),
    updateTitle: (id, title) => updatePage(db, id, { title }),
    deletePage: (id) => deletePage(db, id),
    createDeployment: (input) => createDeployment(db, input),
    getDeployment: (id) => getDeployment(db, id),
    getDeploymentByVersion: (pageId, version) => getDeploymentByVersion(db, pageId, version),
    getDeploymentByPreviewHash: (hash) => getDeploymentByPreviewToken(db, hash),
    listDeployments: (pageId) => listDeployments(db, pageId),
    async setPreview(deploymentId, hash, expiresAt) {
      await db.run(
        sql`UPDATE page_deployments
          SET preview_token_hash = ${hash}, preview_expires_at = ${nullable(ts).enc(expiresAt, db.kind)}
          WHERE id = ${deploymentId}`,
      );
    },
    setLive: (pageId, deploymentId) => setPageLive(db, pageId, deploymentId),
    unpublish: (pageId) => unpublishPage(db, pageId),
  };
}

/** Page reads (and single-statement writes) on one connection. */
export function withPageRows<T>(space: SpaceRef, fn: (ops: PageRowOps) => Promise<T>): Promise<T> {
  return onSpace(space, (db) => fn(pageRowOps(db)));
}

/**
 * One transaction holding the lock of page `pageName` (names never change): two deploys,
 * publishes or rollbacks of one page never interleave across processes. A throw rolls back.
 */
export function withLockedPage<T>(
  space: SpaceRef,
  pageName: string,
  fn: (ops: PageRowOps) => Promise<T>,
): Promise<T> {
  return inSpaceTx(space, async (db) => {
    await db.lock(`polvo-page:${space.schemaName}:${pageName}`);
    return fn(pageRowOps(db));
  });
}
