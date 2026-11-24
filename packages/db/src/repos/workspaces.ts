import { and, asc, eq, isNull, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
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
    | "name"
    | "baseBranch"
    | "network"
    | "remoteUrl"
    | "cloneCredentialId"
    | "pushCredentialId"
    | "checkCommand"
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

// ── Managed workspaces (contract G3) ───────────────────────────────────────

/** A workspace a plugin owns: always a clone, network off by default. */
export interface ManagedWorkspaceCreate {
  pluginId: string;
  /** Unique per plugin, e.g. "owner/repo". */
  key: string;
  name: string;
  cloneUrl: string;
  remoteUrl?: string | null;
  baseBranch?: string | null;
  network?: NetworkPolicy;
  cloneCredentialId?: string | null;
  pushCredentialId?: string | null;
}

export async function findManagedWorkspace(
  db: TenantDb,
  pluginId: string,
  key: string,
): Promise<Workspace | null> {
  const [row] = await db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.managedByPlugin, pluginId), eq(workspaces.managedKey, key)));
  return row ?? null;
}

/**
 * Inserts the plugin's workspace, or returns null when one already exists for (pluginId, key)
 * (`workspaces_managed_uq`): read it with `findManagedWorkspace`. A taken `name` is still a
 * unique violation (23505). Starts `cloning`.
 */
export async function insertManagedWorkspace(
  db: TenantDb,
  input: ManagedWorkspaceCreate,
): Promise<Workspace | null> {
  const { pluginId, key, ...rest } = input;
  const [row] = await db
    .insert(workspaces)
    .values({
      ...rest,
      sourceKind: "clone",
      network: input.network ?? "off",
      managedByPlugin: pluginId,
      managedKey: key,
    })
    .onConflictDoNothing({
      target: [workspaces.managedByPlugin, workspaces.managedKey],
      where: sql`${workspaces.managedByPlugin} is not null`,
    })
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
