import { asc, eq, isNull } from "drizzle-orm";

import type { TenantDb } from "../pool.js";
import { workspaces } from "../schema/tenant.js";
import type { NetworkPolicy, WorkspaceStatus } from "../schema/tenant.js";
import { defined, one } from "./util.js";

export type Workspace = typeof workspaces.$inferSelect;

export type WorkspaceCreate =
  | {
      name: string;
      sourceKind: "path";
      sourcePath: string;
      network?: NetworkPolicy;
      baseBranch?: string | null;
      remoteUrl?: string | null;
    }
  | {
      name: string;
      sourceKind: "clone";
      cloneUrl: string;
      network?: NetworkPolicy;
      baseBranch?: string | null;
      remoteUrl?: string | null;
      cloneCredentialId?: string | null;
      pushCredentialId?: string | null;
    };

export type WorkspacePatch = Partial<
  Pick<
    Workspace,
    "name" | "baseBranch" | "network" | "remoteUrl" | "cloneCredentialId" | "pushCredentialId"
  >
>;

/** Unique violation (23505) on a taken name. Starts `cloning`. */
export async function createWorkspace(db: TenantDb, input: WorkspaceCreate): Promise<Workspace> {
  return one(await db.insert(workspaces).values(input).returning(), "insert workspaces");
}

export async function getWorkspace(db: TenantDb, id: string): Promise<Workspace | null> {
  const [row] = await db.select().from(workspaces).where(eq(workspaces.id, id));
  return row ?? null;
}

export function listWorkspaces(
  db: TenantDb,
  opts: { includeArchived?: boolean } = {},
): Promise<Workspace[]> {
  return db
    .select()
    .from(workspaces)
    .where(opts.includeArchived ? undefined : isNull(workspaces.archivedAt))
    .orderBy(asc(workspaces.name));
}

export async function updateWorkspace(
  db: TenantDb,
  id: string,
  patch: WorkspacePatch,
): Promise<Workspace | null> {
  const [row] = await db
    .update(workspaces)
    .set({ ...defined(patch), updatedAt: new Date() })
    .where(eq(workspaces.id, id))
    .returning();
  return row ?? null;
}

export async function setWorkspaceStatus(
  db: TenantDb,
  id: string,
  status: WorkspaceStatus,
  detail: string | null = null,
): Promise<Workspace | null> {
  const [row] = await db
    .update(workspaces)
    .set({ status, statusDetail: detail, updatedAt: new Date() })
    .where(eq(workspaces.id, id))
    .returning();
  return row ?? null;
}

export async function setWorkspaceArchived(
  db: TenantDb,
  id: string,
  archived: boolean,
): Promise<Workspace | null> {
  const [row] = await db
    .update(workspaces)
    .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
    .where(eq(workspaces.id, id))
    .returning();
  return row ?? null;
}
