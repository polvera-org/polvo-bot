import type { Db } from "../db.js";
import type { NetworkPolicy, WorkspaceStatus } from "../types.js";
import { bool } from "../codec.js";
import { sql } from "../sql.js";
import { at, atN, flag, insertValues, newId, setList, stamp, strN } from "./rows.js";
import type { Raw } from "./rows.js";
import { one } from "./util.js";

export interface Workspace {
  id: string;
  name: string;
  sourceKind: string;
  sourcePath: string | null;
  cloneUrl: string | null;
  remoteUrl: string | null;
  baseBranch: string | null;
  network: string;
  cloneCredentialId: string | null;
  pushCredentialId: string | null;
  status: string;
  statusDetail: string | null;
  archivedAt: Date | null;
  managedByPlugin: string | null;
  managedKey: string | null;
  checkCommand: string | null;
  /**
   * "Open pull requests without asking": a pull request proposed from this folder by a run that
   * works without asking, or by the owner's own button, is approved by the host at once instead of
   * waiting on the owner's card (the engine's `unaskedAllowed`). Owner-written only. Default off.
   */
  openPrsUnasked: boolean;
  createdAt: Date;
  updatedAt: Date;
}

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
    | "openPrsUnasked"
  >
>;

const toWorkspace = (r: Raw): Workspace => ({
  id: r.id as string,
  name: r.name as string,
  sourceKind: r.source_kind as string,
  sourcePath: strN(r.source_path),
  cloneUrl: strN(r.clone_url),
  remoteUrl: strN(r.remote_url),
  baseBranch: strN(r.base_branch),
  network: r.network as string,
  cloneCredentialId: strN(r.clone_credential_id),
  pushCredentialId: strN(r.push_credential_id),
  status: r.status as string,
  statusDetail: strN(r.status_detail),
  archivedAt: atN(r.archived_at),
  managedByPlugin: strN(r.managed_by_plugin),
  managedKey: strN(r.managed_key),
  checkCommand: strN(r.check_command),
  openPrsUnasked: flag(r.open_prs_unasked),
  createdAt: at(r.created_at),
  updatedAt: at(r.updated_at),
});

/** Columns of a create or patch; `undefined` keys are left out. */
type WorkspaceFields = WorkspacePatch & {
  sourceKind?: string;
  sourcePath?: string;
  cloneUrl?: string;
  managedByPlugin?: string;
  managedKey?: string;
};
const workspaceColumns = (db: Db, w: WorkspaceFields): Raw => ({
  name: w.name,
  source_kind: w.sourceKind,
  source_path: w.sourcePath,
  clone_url: w.cloneUrl,
  remote_url: w.remoteUrl,
  base_branch: w.baseBranch,
  network: w.network,
  clone_credential_id: w.cloneCredentialId,
  push_credential_id: w.pushCredentialId,
  check_command: w.checkCommand,
  open_prs_unasked: w.openPrsUnasked === undefined ? undefined : bool.enc(w.openPrsUnasked, db.kind),
  managed_by_plugin: w.managedByPlugin,
  managed_key: w.managedKey,
});

function insertWorkspace(db: Db, w: WorkspaceFields) {
  const t = stamp(db.kind);
  return insertValues({ id: newId(), ...workspaceColumns(db, w), created_at: t, updated_at: t });
}

/** Unique violation (23505) on a taken name. Starts `cloning`. */
export async function createWorkspace(db: Db, input: WorkspaceCreate): Promise<Workspace> {
  return toWorkspace(
    one(
      await db.all(sql`INSERT INTO workspaces ${insertWorkspace(db, input)} RETURNING *`),
      "insert workspaces",
    ),
  );
}

export async function getWorkspace(db: Db, id: string): Promise<Workspace | null> {
  const row = await db.one(sql`SELECT * FROM workspaces WHERE id = ${id}`);
  return row ? toWorkspace(row) : null;
}

export async function listWorkspaces(
  db: Db,
  opts: { includeArchived?: boolean } = {},
): Promise<Workspace[]> {
  const where = opts.includeArchived ? sql`` : sql`WHERE archived_at IS NULL`;
  return (await db.all(sql`SELECT * FROM workspaces ${where} ORDER BY name`)).map(toWorkspace);
}

/** `UPDATE workspaces SET <set>, updated_at WHERE id RETURNING *`. */
async function updateRow(db: Db, id: string, set: Raw): Promise<Workspace | null> {
  const list = setList({ ...set, updated_at: stamp(db.kind) });
  const row = await db.one(sql`UPDATE workspaces SET ${list} WHERE id = ${id} RETURNING *`);
  return row ? toWorkspace(row) : null;
}

export async function updateWorkspace(
  db: Db,
  id: string,
  patch: WorkspacePatch,
): Promise<Workspace | null> {
  return updateRow(db, id, workspaceColumns(db, patch));
}

export async function setWorkspaceStatus(
  db: Db,
  id: string,
  status: WorkspaceStatus,
  detail: string | null = null,
): Promise<Workspace | null> {
  return updateRow(db, id, { status, status_detail: detail });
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
  db: Db,
  pluginId: string,
  key: string,
): Promise<Workspace | null> {
  const row = await db.one(
    sql`SELECT * FROM workspaces WHERE managed_by_plugin = ${pluginId} AND managed_key = ${key}`,
  );
  return row ? toWorkspace(row) : null;
}

/**
 * Inserts the plugin's workspace, or returns null when one already exists for (pluginId, key)
 * (`workspaces_managed_uq`): read it with `findManagedWorkspace`. A taken `name` is still a
 * unique violation (23505). Starts `cloning`.
 */
export async function insertManagedWorkspace(
  db: Db,
  input: ManagedWorkspaceCreate,
): Promise<Workspace | null> {
  const { pluginId, key, ...rest } = input;
  const values = insertWorkspace(db, {
    ...rest,
    sourceKind: "clone",
    network: input.network ?? "off",
    managedByPlugin: pluginId,
    managedKey: key,
  });
  const row = await db.one(
    sql`INSERT INTO workspaces ${values}
        ON CONFLICT (managed_by_plugin, managed_key) WHERE managed_by_plugin IS NOT NULL DO NOTHING
        RETURNING *`,
  );
  return row ? toWorkspace(row) : null;
}

export async function setWorkspaceArchived(
  db: Db,
  id: string,
  archived: boolean,
): Promise<Workspace | null> {
  return updateRow(db, id, { archived_at: archived ? stamp(db.kind) : null });
}
