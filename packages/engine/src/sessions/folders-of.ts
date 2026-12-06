// The folders a chat segment works in, resolved once: its main folder (the cwd), then its extra
// folders, each with the branch it targets and the checkout it has, if any. The extras are the
// owner's pick when the segment has one (`foldersPickedAt`), else the agent's folders as before.
import type { SpaceRef } from "@polvo/kernel";
import {
  getWorkspace,
  listAgentWorkspaceIds,
  listSessionFolders,
  listSessionWorkspaces,
} from "@polvo/db";
import type { Agent, Session, Workspace } from "@polvo/db";
import { isBranchName } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";

export interface SessionFolder {
  workspace: Workspace;
  primary: boolean;
  /** Effective target: override ?? workspace.baseBranch. Null only when the repo has none. */
  baseBranch: string | null;
  /** The owner's target branch for this folder, null for the repository's base branch. */
  override: string | null;
  /** Materialized checkout, if any (session row for primary, session_workspaces for extras). */
  checkout: { branch: string; baseSha: string; checkoutPath: string | null; changes: string } | null;
}

/**
 * The branch a folder's checkout is cut from, syncs from and opens its pull request into: the
 * owner's pick, else the repository's base branch. A picked name is checked again here (it reaches
 * git's argv): never an `agent/` branch, always a plain ref name.
 */
export function effectiveBase(
  workspace: Pick<Workspace, "baseBranch">,
  override: string | null,
): string | null {
  if (override === null) return workspace.baseBranch;
  // `isBranchName` is `assertBranchName` without the throw (the package exports that form).
  if (!isBranchName(override))
    throw new EngineError("invalid", "That branch name cannot be used.");
  if (override.startsWith("agent/"))
    throw new EngineError("invalid", "Pick a branch of the repository, not an agent's branch.");
  return override;
}

/**
 * The segment's folders in order, main first. Archived or deleted folders are left out. A helper's
 * session (one with a parent) has no extras: it works in its caller's folder.
 */
export async function selectedFolders(
  space: SpaceRef,
  session: Session,
  agent: Pick<Agent, "id" | "defaultWorkspaceId">,
): Promise<SessionFolder[]> {
  const out: SessionFolder[] = [];
  const main = session.workspaceId ? await getWorkspace(space, session.workspaceId) : null;
  if (main && !main.archivedAt) {
    out.push({
      workspace: main,
      primary: true,
      baseBranch: effectiveBase(main, session.baseBranch),
      override: session.baseBranch,
      checkout:
        session.branch && session.baseSha
          ? {
              branch: session.branch,
              baseSha: session.baseSha,
              checkoutPath: session.checkoutPath,
              changes: session.changes,
            }
          : null,
    });
  }
  if (session.parentSessionId) return out;
  const picks = await extraPicks(space, session, agent);
  const rows = picks.length > 0 ? await listSessionWorkspaces(space, session.id) : [];
  for (const pick of picks) {
    const workspace = await getWorkspace(space, pick.workspaceId);
    if (!workspace || workspace.archivedAt) continue;
    const row = rows.find((r) => r.workspaceId === workspace.id);
    out.push({
      workspace,
      primary: false,
      baseBranch: effectiveBase(workspace, pick.baseBranch),
      override: pick.baseBranch,
      checkout: row
        ? {
            branch: row.branch,
            baseSha: row.baseSha,
            checkoutPath: row.checkoutPath,
            changes: row.changes,
          }
        : null,
    });
  }
  return out;
}

/** The extra folders' ids and target overrides: the pick, else the agent's default and list. */
async function extraPicks(
  space: SpaceRef,
  session: Session,
  agent: Pick<Agent, "id" | "defaultWorkspaceId">,
): Promise<{ workspaceId: string; baseBranch: string | null }[]> {
  if (session.foldersPickedAt) {
    const picked = await listSessionFolders(space, session.id);
    return picked.filter((f) => f.workspaceId !== session.workspaceId);
  }
  // The agent's default counts too: a session that began before it was set (a scratch one) or
  // on another folder still reaches it, as an extra, without moving its cwd.
  const listed = await listAgentWorkspaceIds(space, agent.id);
  return [...new Set([...(agent.defaultWorkspaceId ? [agent.defaultWorkspaceId] : []), ...listed])]
    .filter((id) => id !== session.workspaceId)
    .map((workspaceId) => ({ workspaceId, baseBranch: null }));
}
