import { randomUUID } from "node:crypto";

import { nullable, ts } from "../codec.js";
import type { Db } from "../db.js";
import type { PageTarget } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { now, num, table } from "./table.js";
import { one } from "./util.js";

/**
 * Pages and their immutable deployments (section 13). Files live on disk
 * (`packages/pages`); these rows say which versions exist and which one is live.
 */

export interface Page {
  id: string;
  name: string;
  title: string;
  status: string;
  liveDeploymentId: string | null;
  workspaceId: string | null;
  sessionId: string | null;
  targetKind: string;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PageDeployment {
  id: string;
  pageId: string;
  version: number;
  checksum: string;
  sizeBytes: number;
  fileCount: number;
  status: string;
  previewTokenHash: string | null;
  previewExpiresAt: Date | null;
  createdByRunId: string | null;
  publishedAt: Date | null;
  createdAt: Date;
}

const P = table<Page>("pages", {
  id: "id",
  name: "name",
  title: "title",
  status: "status",
  liveDeploymentId: "live_deployment_id",
  workspaceId: "workspace_id",
  sessionId: "session_id",
  targetKind: "target_kind",
  publishedAt: ["published_at", nullable(ts)],
  createdAt: ["created_at", ts],
  updatedAt: ["updated_at", ts],
});

const D = table<PageDeployment>("page_deployments", {
  id: "id",
  pageId: "page_id",
  version: "version",
  checksum: "checksum",
  sizeBytes: ["size_bytes", num],
  fileCount: "file_count",
  status: "status",
  previewTokenHash: "preview_token_hash",
  previewExpiresAt: ["preview_expires_at", nullable(ts)],
  createdByRunId: "created_by_run_id",
  publishedAt: ["published_at", nullable(ts)],
  createdAt: ["created_at", ts],
});

export const createPage = spaceFn(
  async (
    db: Db,
    input: {
      name: string;
      title: string;
      workspaceId?: string | null;
      sessionId?: string | null;
      targetKind?: PageTarget;
    },
  ): Promise<Page> => {
    const at = now();
    const values = P.values(
      {
        ...input,
        id: randomUUID(),
        status: "draft",
        targetKind: input.targetKind ?? "local",
        createdAt: at,
        updatedAt: at,
      },
      db.kind,
    );
    return one(await P.all(db, sql`INSERT INTO ${P.ref} ${values} RETURNING *`), "insert pages");
  },
);

export const getPage = spaceFn(
  (db: Db, id: string): Promise<Page | null> =>
    P.one(db, sql`SELECT * FROM ${P.ref} WHERE id = ${id}`),
);

export const getPageByName = spaceFn(
  (db: Db, name: string): Promise<Page | null> =>
    P.one(db, sql`SELECT * FROM ${P.ref} WHERE name = ${name}`),
);

export const listPages = spaceFn(
  (db: Db): Promise<Page[]> => P.all(db, sql`SELECT * FROM ${P.ref} ORDER BY name ASC`),
);

export const updatePage = spaceFn(
  (
    db: Db,
    id: string,
    patch: Partial<Pick<Page, "title" | "workspaceId" | "sessionId" | "targetKind">>,
  ): Promise<Page | null> => {
    const { title, workspaceId, sessionId, targetKind } = patch;
    const set = P.set({ title, workspaceId, sessionId, targetKind, updatedAt: now() }, db.kind);
    return P.one(db, sql`UPDATE ${P.ref} SET ${sql.join(set)} WHERE id = ${id} RETURNING *`);
  },
);

export const deletePage = spaceFn(async (db: Db, id: string): Promise<boolean> => {
  // Clear the live pointer first: deployments cascade, and the pointer restricts.
  await db.run(
    sql`UPDATE ${P.ref} SET live_deployment_id = NULL, status = ${"unpublished"} WHERE id = ${id}`,
  );
  const { changes } = await db.run(sql`DELETE FROM ${P.ref} WHERE id = ${id}`);
  return changes > 0;
});

export interface DeploymentCreate {
  pageId: string;
  checksum: string;
  sizeBytes: number;
  fileCount: number;
  previewTokenHash?: string | null;
  previewExpiresAt?: Date | null;
  createdByRunId?: string | null;
}

/**
 * Records a deployment with the page's next version. The version comes from
 * `max(version) + 1` in the insert; a concurrent deploy that takes the same number makes
 * the insert do nothing and it retries (no error, so it is safe in a transaction).
 */
export const createDeployment = spaceFn(
  async (db: Db, input: DeploymentCreate): Promise<PageDeployment> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const version = sql`(SELECT coalesce(max(version), 0) + 1 FROM ${D.ref} WHERE page_id = ${input.pageId})`;
      const values = D.values(
        { ...input, id: randomUUID(), status: "ready", createdAt: now() },
        db.kind,
        { version },
      );
      const row = await D.one(
        db,
        sql`INSERT INTO ${D.ref} ${values} ON CONFLICT (page_id, version) DO NOTHING RETURNING *`,
      );
      if (row) return row;
    }
    throw new Error(`page ${input.pageId}: could not allocate a deployment version`);
  },
);

export const getDeployment = spaceFn(
  (db: Db, id: string): Promise<PageDeployment | null> =>
    D.one(db, sql`SELECT * FROM ${D.ref} WHERE id = ${id}`),
);

export const getDeploymentByVersion = spaceFn(
  (db: Db, pageId: string, version: number): Promise<PageDeployment | null> =>
    D.one(db, sql`SELECT * FROM ${D.ref} WHERE page_id = ${pageId} AND version = ${version}`),
);

export const getDeploymentByPreviewToken = spaceFn(
  (db: Db, tokenHash: string): Promise<PageDeployment | null> =>
    D.one(db, sql`SELECT * FROM ${D.ref} WHERE preview_token_hash = ${tokenHash}`),
);

/** Newest first. */
export const listDeployments = spaceFn(
  (db: Db, pageId: string): Promise<PageDeployment[]> =>
    D.all(db, sql`SELECT * FROM ${D.ref} WHERE page_id = ${pageId} ORDER BY version DESC`),
);

/**
 * Publish or roll back (PAGE-4, PAGE-5): the page goes live on `deploymentId`. The
 * deployment must belong to the page and be `ready`; null otherwise.
 */
export const setPageLive = spaceFn(
  async (db: Db, pageId: string, deploymentId: string): Promise<Page | null> => {
    const at = now();
    const dep = await db.one(
      sql`UPDATE ${D.ref} SET ${sql.join(D.set({ publishedAt: at }, db.kind))}
        WHERE id = ${deploymentId} AND page_id = ${pageId} AND status = ${"ready"}
        RETURNING id`,
    );
    if (!dep) return null;
    const set = P.set(
      { status: "live", liveDeploymentId: deploymentId, publishedAt: at, updatedAt: at },
      db.kind,
    );
    return P.one(db, sql`UPDATE ${P.ref} SET ${sql.join(set)} WHERE id = ${pageId} RETURNING *`);
  },
);

/** PAGE-9: no live version; deployments are kept. */
export const unpublishPage = spaceFn(
  (db: Db, pageId: string): Promise<Page | null> => {
    const set = P.set(
      { status: "unpublished", liveDeploymentId: null, updatedAt: now() },
      db.kind,
    );
    return P.one(db, sql`UPDATE ${P.ref} SET ${sql.join(set)} WHERE id = ${pageId} RETURNING *`);
  },
);
