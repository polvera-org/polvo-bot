// The composer's branch list for one folder (workspace-composer plan S3): its mirror's branches,
// fetched first on request, never `agent/*`. A plain folder has no branches; one still being
// cloned has none yet.
import type { SpaceRef } from "@polvo/kernel";
import { getWorkspace } from "@polvo/db";

import { EngineError } from "../../core/errors.js";
import type { SessionActionsCtx } from "./ctx.js";
import { fetchBase } from "./folders.js";

export interface WorkspaceBranches {
  defaultBranch: string | null;
  items: { name: string; sha: string; committedAt: string | null }[];
  /** When the folder last fetched its remote in this process; null before the first fetch. */
  fetchedAt: string | null;
}

export async function workspaceBranches(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  o: { q?: string; limit?: number; refresh?: boolean } = {},
): Promise<WorkspaceBranches> {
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
