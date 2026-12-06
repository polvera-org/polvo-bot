// Threads: what the composer's strip shows of a chat (workspace-composer plan S4,
// `GET /api/threads/:id/workspace`): what its current segment thinks with, and each folder it
// works in with its target, its branch and how far it is from that target, in one read.
import type { SpaceRef } from "@polvo/kernel";
import { ensureCurrentSegment, getAgent, listAgentWorkspaceIds } from "@polvo/db";
import type { Workspace } from "@polvo/db";

import { EngineError } from "../core/errors.js";
import type { FolderFreshness } from "../sessions/actions/types.js";
import { selectedFolders } from "../sessions/folders-of.js";
import { checkoutRefOf, extraCheckoutRefOf } from "../sessions/workdir.js";
import type { ThreadsCtx } from "./ctx.js";
import { threadOf } from "./ctx.js";

export interface ThreadWorkspaceFolder {
  workspace: Workspace;
  primary: boolean;
  /** The effective target: the chat's pick, else the folder's own. */
  baseBranch: string | null;
  /** Local `agent/<slug>`; null before the first run. */
  branch: string | null;
  /** The branch on the remote, once pushed. */
  remoteBranch: string | null;
  behind: number | null;
  ahead: number | null;
  changes: string;
}

export interface ThreadWorkspace {
  harness: string | null;
  model: string | null;
  folders: ThreadWorkspaceFolder[];
  /** The agent's own folders, default first: what a fresh chat starts from. */
  agentDefaults: string[];
  /** Whether the segment's harness mounts extra folders at all. */
  extraDirs: boolean;
}

export async function workspaceOf(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
): Promise<ThreadWorkspace> {
  const thread = await threadOf(space, threadId);
  const agent = thread.agentId ? await getAgent(space, thread.agentId) : null;
  if (!agent) throw new EngineError("not_found", "That chat has no agent.");
  const session = await ensureCurrentSegment(space, threadId);
  const rt = await c.spaces.resolve(space);
  const view = await selectedFolders(space, session, agent);
  // How far each checkout is from its base. A chat that has not run has nothing to measure.
  const fresh: FolderFreshness[] = view.some((f) => f.checkout)
    ? await c.actions.freshness(space, session.id).catch((err: unknown) => {
        c.log.debug({ err, threadId }, "could not measure the chat's folders");
        return [];
      })
    : [];
  const folders: ThreadWorkspaceFolder[] = [];
  for (const f of view) {
    const measured = fresh.find((x) => x.workspaceId === f.workspace.id);
    const ref = !f.checkout
      ? null
      : f.primary
        ? checkoutRefOf(c.spaces, rt, session)
        : extraCheckoutRefOf(c.spaces, rt, { workspaceId: f.workspace.id, ...f.checkout });
    const remoteBranch = ref
      ? await c.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
          c.log.debug({ err, threadId }, "could not read a folder's remote branch");
          return null;
        })
      : null;
    folders.push({
      workspace: f.workspace,
      primary: f.primary,
      baseBranch: f.baseBranch,
      branch: f.checkout?.branch ?? null,
      remoteBranch,
      behind: measured?.behind ?? null,
      ahead: measured?.ahead ?? null,
      changes: f.checkout?.changes ?? "none",
    });
  }
  const harnessId = session.harness ?? agent.harness;
  const harness = harnessId ? c.deps.registry(space.id).harness(harnessId) : undefined;
  const listed = await listAgentWorkspaceIds(space, agent.id);
  return {
    harness: session.harness,
    model: session.model,
    folders,
    agentDefaults: [
      ...new Set([...(agent.defaultWorkspaceId ? [agent.defaultWorkspaceId] : []), ...listed]),
    ],
    extraDirs: harness?.capabilities.extraDirs === true,
  };
}
