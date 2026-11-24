import { and, asc, desc, eq, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { pageDeployments, pages } from "../schema/tenant.js";
import type { PageTarget } from "../schema/tenant.js";
import { defined, one } from "./util.js";

/**
 * Pages and their immutable deployments (section 13). Files live on disk
 * (`packages/pages`); these rows say which versions exist and which one is live.
 */

export type Page = typeof pages.$inferSelect;
export type PageDeployment = typeof pageDeployments.$inferSelect;

export async function createPage(
  db: TenantDb,
  input: {
    name: string;
    title: string;
    workspaceId?: string | null;
    sessionId?: string | null;
    targetKind?: PageTarget;
  },
): Promise<Page> {
  return one(await db.insert(pages).values(input).returning(), "insert pages");
}

export async function getPage(db: TenantDb, id: string): Promise<Page | null> {
  const [row] = await db.select().from(pages).where(eq(pages.id, id));
  return row ?? null;
}

export async function getPageByName(db: TenantDb, name: string): Promise<Page | null> {
  const [row] = await db.select().from(pages).where(eq(pages.name, name));
  return row ?? null;
}

export function listPages(db: TenantDb): Promise<Page[]> {
  return db.select().from(pages).orderBy(asc(pages.name));
}

export async function updatePage(
  db: TenantDb,
  id: string,
  patch: Partial<Pick<Page, "title" | "workspaceId" | "sessionId" | "targetKind">>,
): Promise<Page | null> {
  const [row] = await db
    .update(pages)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(pages.id, id))
    .returning();
  return row ?? null;
}

export async function deletePage(db: TenantDb, id: string): Promise<boolean> {
  // Clear the live pointer first: deployments cascade, and the pointer restricts.
  await db
    .update(pages)
    .set({ liveDeploymentId: null, status: "unpublished" })
    .where(eq(pages.id, id));
  const rows = await db.delete(pages).where(eq(pages.id, id)).returning({ id: pages.id });
  return rows.length > 0;
}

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
export async function createDeployment(
  db: TenantDb,
  input: DeploymentCreate,
): Promise<PageDeployment> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [row] = await db
      .insert(pageDeployments)
      .values({
        ...input,
        version: sql`(select coalesce(max(${pageDeployments.version}), 0) + 1 from ${pageDeployments} where ${pageDeployments.pageId} = ${input.pageId})`,
      })
      .onConflictDoNothing({ target: [pageDeployments.pageId, pageDeployments.version] })
      .returning();
    if (row) return row;
  }
  throw new Error(`page ${input.pageId}: could not allocate a deployment version`);
}

export async function getDeployment(db: TenantDb, id: string): Promise<PageDeployment | null> {
  const [row] = await db.select().from(pageDeployments).where(eq(pageDeployments.id, id));
  return row ?? null;
}

export async function getDeploymentByVersion(
  db: TenantDb,
  pageId: string,
  version: number,
): Promise<PageDeployment | null> {
  const [row] = await db
    .select()
    .from(pageDeployments)
    .where(and(eq(pageDeployments.pageId, pageId), eq(pageDeployments.version, version)));
  return row ?? null;
}

export async function getDeploymentByPreviewToken(
  db: TenantDb,
  tokenHash: string,
): Promise<PageDeployment | null> {
  const [row] = await db
    .select()
    .from(pageDeployments)
    .where(eq(pageDeployments.previewTokenHash, tokenHash));
  return row ?? null;
}

/** Newest first. */
export function listDeployments(db: TenantDb, pageId: string): Promise<PageDeployment[]> {
  return db
    .select()
    .from(pageDeployments)
    .where(eq(pageDeployments.pageId, pageId))
    .orderBy(desc(pageDeployments.version));
}

/**
 * Publish or roll back (PAGE-4, PAGE-5): the page goes live on `deploymentId`. The
 * deployment must belong to the page and be `ready`; null otherwise.
 */
export async function setPageLive(
  db: TenantDb,
  pageId: string,
  deploymentId: string,
): Promise<Page | null> {
  const [dep] = await db
    .update(pageDeployments)
    .set({ publishedAt: sql`now()` })
    .where(
      and(
        eq(pageDeployments.id, deploymentId),
        eq(pageDeployments.pageId, pageId),
        eq(pageDeployments.status, "ready"),
      ),
    )
    .returning({ id: pageDeployments.id });
  if (!dep) return null;
  const [row] = await db
    .update(pages)
    .set({
      status: "live",
      liveDeploymentId: deploymentId,
      publishedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(eq(pages.id, pageId))
    .returning();
  return row ?? null;
}

/** PAGE-9: no live version; deployments are kept. */
export async function unpublishPage(db: TenantDb, pageId: string): Promise<Page | null> {
  const [row] = await db
    .update(pages)
    .set({ status: "unpublished", liveDeploymentId: null, updatedAt: sql`now()` })
    .where(eq(pages.id, pageId))
    .returning();
  return row ?? null;
}
