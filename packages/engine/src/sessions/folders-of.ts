import type { Workspace } from "@polvo/db";

/**
 * The branch a folder's checkout targets in a chat: the one picked for it (recorded on the
 * session or its `session_workspaces` row), else the folder's own base. Null only when the
 * repository has none (a plain folder).
 */
export function effectiveBase(
  workspace: Pick<Workspace, "baseBranch">,
  override: string | null,
): string | null {
  return override ?? workspace.baseBranch;
}
