// The composer's branch list for one folder (workspace-composer plan S3): its mirror's branches,
// fetched first on request, never `agent/*`. A plain folder has no branches; one still being
// cloned has none yet.
import type { SpaceRef } from "@polvo/kernel";
import { getWorkspace } from "@polvo/db";
import type { Workspace } from "@polvo/db";
import { remoteFailureCause } from "@polvo/workspaces";

import { EngineError } from "../../core/errors.js";
import type { SessionActionsCtx } from "./ctx.js";
import { fetchBase, fetchBaseError } from "./folders.js";

export interface WorkspaceBranches {
  defaultBranch: string | null;
  items: { name: string; sha: string; committedAt: string | null }[];
  /** When the folder last fetched its remote in this process; null before the first fetch. */
  fetchedAt: string | null;
}

/** A git folder that is ready, or the refusal the client reads (not_found, not_git, not_ready). */
export async function gitFolder(space: SpaceRef, workspaceId: string): Promise<Workspace> {
  const workspace = await getWorkspace(space, workspaceId);
  if (!workspace || workspace.archivedAt)
    throw new EngineError("not_found", "That workspace does not exist.");
  // `reason` overrides the API's default (the code), so the client reads not_git / not_ready.
  if (!workspace.baseBranch)
    throw new EngineError("workspace_unavailable", "That folder is not a git repository.", {
      reason: "not_git",
    });
  if (workspace.status !== "ready")
    throw new EngineError("workspace_unavailable", "That folder is not ready yet.", {
      reason: "not_ready",
    });
  return workspace;
}

export async function workspaceBranches(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  o: { q?: string; limit?: number; refresh?: boolean } = {},
): Promise<WorkspaceBranches> {
  const workspace = await gitFolder(space, workspaceId);
  const rt = await c.spaces.resolve(space);
  // A failed fetch is logged by fetchBase; the list then comes from the mirror, with the old time.
  if (o.refresh) await fetchBase(c, space, rt, workspace);
  const items = await c.workspaces.listBranches({
    mirrorPath: c.spaces.paths(rt).mirror(workspace.id),
    ...(o.q !== undefined ? { q: o.q } : {}),
    ...(o.limit !== undefined ? { limit: o.limit } : {}),
  });
  const at = c.state.fetchedAt.get(workspace.id);
  return {
    defaultBranch: workspace.baseBranch,
    items,
    fetchedAt: at === undefined ? null : new Date(at).toISOString(),
  };
}

/**
 * Whether a branch a folder's settings are about to name is on its remote (#227): `found` when
 * polvo's copy has it after a fetch, `missing` when the fetch went through and it is not there,
 * `unchecked` with the cause when the remote could not be read and the copy does not have it. The
 * fetch is never skipped for a recent one: a branch made a moment ago must be found.
 */
export type BaseBranchCheck =
  { state: "found" } | { state: "missing" } | { state: "unchecked"; cause: string };

export async function checkBaseBranch(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  branch: string,
): Promise<BaseBranchCheck> {
  const workspace = await gitFolder(space, workspaceId);
  const rt = await c.spaces.resolve(space);
  const fetchError = await fetchBaseError(c, space, rt, workspace);
  const items = await c.workspaces.listBranches({
    mirrorPath: c.spaces.paths(rt).mirror(workspace.id),
    q: branch,
    limit: 1000,
  });
  if (items.some((b) => b.name === branch)) return { state: "found" };
  if (fetchError === null) return { state: "missing" };
  return {
    state: "unchecked",
    cause: remoteFailureCause(fetchError) ?? "polvo could not fetch from the remote",
  };
}
