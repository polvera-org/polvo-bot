// Session actions on a chat's folders and their sources: preparing a workspace's mirror, fetching
// a folder's base, how far behind it a chat is, and "Fetch and sync".
import { chown, mkdir } from "node:fs/promises";
import path from "node:path";

import type { SpaceRef } from "@polvo/kernel";
import {
  getCredentialBySlot,
  getSession,
  getWorkspace,
  listSessionWorkspaces,
  setWorkspaceStatus,
  updateSession,
  updateSessionWorkspace,
  updateWorkspace,
} from "@polvo/db";
import type { Session, Workspace } from "@polvo/db";
import type { Workspaces } from "@polvo/workspaces";

import type { SpaceRuntime } from "../../core/context.js";
import { EngineError } from "../../core/errors.js";
import { asEngineError, plainReason, shortReason } from "../errors.js";
import { effectiveBase } from "../folders-of.js";
import type { SessionActionsCtx } from "./ctx.js";
import { changed, load, need } from "./ctx.js";
import { GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT, cloneProblem, isGithubUrl } from "./github.js";
import type { FolderFreshness, SyncResult } from "./types.js";

/** How long a folder's base counts as fresh before the next look asks GitHub again. */
const FETCH_TTL_MS = 60_000;

/** Clones a workspace's mirror and records the outcome on its row. Never throws for a clone failure. */
export async function prepareWorkspace(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
): Promise<Workspace | null> {
  const rt = await c.spaces.resolve(space);
  const workspace = await getWorkspace(space, workspaceId);
  if (!workspace) throw new EngineError("not_found", "That workspace does not exist.");
  const mirrorPath = c.spaces.paths(rt).mirror(workspace.id);
  const source =
    workspace.sourceKind === "path"
      ? ({ kind: "path", path: workspace.sourcePath! } as const)
      : ({ kind: "clone", url: workspace.cloneUrl! } as const);
  try {
    // Mirrors are host-owned; the space's harness group may read them (architecture 6.1).
    await mkdir(path.dirname(mirrorPath), { recursive: true, mode: 0o750 });
    if (rt.gid !== null)
      await chown(path.dirname(mirrorPath), process.getuid?.() ?? -1, rt.gid).catch(
        (err: unknown) => {
          c.d.log.warn(
            { err, workspaceId },
            "could not give the mirrors' folder to the space's group",
          );
        },
      );
    const clone = (auth?: Parameters<Workspaces["createMirror"]>[0]["auth"]) =>
      c.workspaces.createMirror({ source, mirrorPath, gid: rt.gid, ...(auth ? { auth } : {}) });
    let made: { defaultBranch: string; remoteUrl: string | null } | null = null;
    if (workspace.cloneCredentialId)
      await c.d.credentials.withGitAuth(space, workspace.cloneCredentialId, async (auth) => {
        made = await clone(auth);
      });
    else made = await clone();
    const result = made;
    if (result)
      await updateWorkspace(space, workspace.id, {
        ...(workspace.baseBranch ? {} : { baseBranch: result.defaultBranch }),
        ...(workspace.remoteUrl || !result.remoteUrl ? {} : { remoteUrl: result.remoteUrl }),
      });
    return setWorkspaceStatus(space, workspace.id, "ready");
  } catch (err) {
    const shown = asEngineError(err, c.redactor);
    const detail = plainReason(shown, c.redactor);
    c.d.log.warn({ workspaceId, err: shown }, "workspace clone failed");
    return setWorkspaceStatus(
      space,
      workspace.id,
      "error",
      cloneProblem(workspace, detail, c.d.githubGitBase),
    );
  }
}

/** The GitHub token's credential id for a GitHub clone URL, when the plugin has one. */
export async function gitCredentialFor(
  c: SessionActionsCtx,
  space: SpaceRef,
  cloneUrl: string,
): Promise<string | null> {
  if (!isGithubUrl(cloneUrl, c.d.githubGitBase)) return null;
  return (await getCredentialBySlot(space, GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT))?.id ?? null;
}

/**
 * Fetches a folder's base from where it came from, at most once a minute unless `force`. A
 * failure is logged and returned as a short redacted reason; null means fetched (or cached).
 */
export async function fetchBase(
  c: SessionActionsCtx,
  space: SpaceRef,
  rt: SpaceRuntime,
  workspace: Workspace,
  force = false,
): Promise<string | null> {
  const last = c.state.fetchedAt.get(workspace.id) ?? 0;
  if (!force && Date.now() - last < FETCH_TTL_MS) return null;
  const detail = await fetchBaseError(c, space, rt, workspace);
  return detail === null ? null : shortReason(detail);
}

/**
 * Fetches a folder's base now, whenever it last did. A failure is logged and returned whole and
 * redacted, for a caller that reads its cause (`remoteFailureCause`); null means fetched.
 */
export async function fetchBaseError(
  c: SessionActionsCtx,
  space: SpaceRef,
  rt: SpaceRuntime,
  workspace: Workspace,
): Promise<string | null> {
  const mirrorPath = c.spaces.paths(rt).mirror(workspace.id);
  try {
    if (workspace.cloneCredentialId)
      await c.d.credentials.withGitAuth(space, workspace.cloneCredentialId, (auth) =>
        c.workspaces.updateBase({ mirrorPath, auth }),
      );
    else await c.workspaces.updateBase({ mirrorPath });
    c.state.fetchedAt.set(workspace.id, Date.now());
    return null;
  } catch (err) {
    c.d.log.warn({ workspaceId: workspace.id, err }, "could not fetch the folder's base");
    return plainReason(asEngineError(err, c.redactor), c.redactor);
  }
}

/** The chat's folders that are git checkouts, the default first. */
export async function foldersOf(space: SpaceRef, session: Session) {
  const rows = await listSessionWorkspaces(space, session.id);
  const out: {
    workspaceId: string;
    baseSha: string;
    branch: string | null;
    /** The target recorded for the checkout; null: the folder's own base. */
    baseBranch: string | null;
  }[] = [];
  if (session.workspaceId && session.checkoutPath && session.baseSha)
    out.push({
      workspaceId: session.workspaceId,
      baseSha: session.baseSha,
      branch: session.branch,
      baseBranch: session.baseBranch,
    });
  for (const r of rows)
    if (r.checkoutPath)
      out.push({
        workspaceId: r.workspaceId,
        baseSha: r.baseSha,
        branch: r.branch,
        baseBranch: r.baseBranch,
      });
  return out;
}

export async function freshness(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
): Promise<FolderFreshness[]> {
  const rt = await c.spaces.resolve(space);
  const session = await getSession(space, sessionId);
  if (!session) throw new EngineError("not_found", "That chat does not exist.");
  const items: FolderFreshness[] = [];
  for (const f of await foldersOf(space, session)) {
    const workspace = await getWorkspace(space, f.workspaceId);
    if (!workspace || workspace.archivedAt) continue;
    // Measured against the branch this checkout was cut from (I7), named as such.
    const baseBranch = effectiveBase(workspace, f.baseBranch);
    if (!baseBranch) continue;
    await fetchBase(c, space, rt, workspace);
    const mirrorPath = c.spaces.paths(rt).mirror(workspace.id);
    const behind = await c.workspaces
      .behind({
        mirrorPath,
        baseBranch,
        baseSha: f.baseSha,
      })
      .catch((err: unknown) => {
        c.d.log.debug(
          { err, workspaceId: workspace.id },
          "could not count how far a folder is behind",
        );
        return null;
      });
    // The other way round: what the chat's branch holds that the base does not have (kept
    // changes, and a merge commit a sync made). Null when the mirror cannot say.
    const ahead = f.branch
      ? await c.workspaces
          .divergence({ mirrorPath, from: f.branch, into: baseBranch })
          .then((d) => d.ahead)
          .catch((err: unknown) => {
            c.d.log.debug(
              { err, workspaceId: workspace.id },
              "could not count how far a folder is ahead",
            );
            return null;
          })
      : null;
    items.push({
      workspaceId: workspace.id,
      name: workspace.name,
      baseBranch,
      behind,
      ahead,
    });
  }
  return items;
}

/**
 * "Fetch and sync" one folder of a chat: never while a run uses it, never over unsaved work.
 * Kept changes that have not landed get the base merged in, as the owner; a merge that would
 * conflict changes nothing and answers the paths.
 */
export async function sync(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { workspaceId?: string | null; by: { userId: string } },
): Promise<SyncResult> {
  const { rt, session, ref: maybe, folder } = await load(c, space, sessionId, o.workspaceId);
  const ref = need(maybe);
  const workspaceId = folder ? folder.workspaceId : session.workspaceId!;
  const workspace = await getWorkspace(space, workspaceId);
  // The base this checkout was cut from (I7): the chat's target for it, else the folder's own.
  const baseBranch = workspace
    ? effectiveBase(workspace, folder ? folder.baseBranch : session.baseBranch)
    : null;
  if (!workspace || !baseBranch)
    throw new EngineError("no_checkout", "That folder has no base branch.");
  if (c.workspaces.isRunning(ref.checkoutPath))
    throw new EngineError(
      "busy",
      "A run is active in this chat. Stop it or wait for it to finish.",
    );
  // A failed fetch does not stop the sync: it runs against what the mirror has, and says so.
  const fetchError = await fetchBase(c, space, rt, workspace, true);
  const fetched = fetchError ? { fetchError } : {};
  let res: Awaited<ReturnType<Workspaces["syncToBase"]>>;
  try {
    res = await c.workspaces.syncToBase(ref, baseBranch, {
      author: { name: rt.owner.name, email: rt.owner.email },
    });
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
  if (res.status !== "synced" && res.status !== "current") {
    const mirrorPath = c.spaces.paths(rt).mirror(workspace.id);
    const behind = await c.workspaces
      .behind({
        mirrorPath,
        baseBranch,
        baseSha: ref.baseSha,
      })
      .catch((err: unknown) => {
        c.d.log.debug(
          { err, workspaceId: workspace.id },
          "could not count how far a folder is behind",
        );
        return null;
      });
    return res.status === "conflicts"
      ? { status: res.status, behind, conflicts: res.conflicts, ...fetched }
      : { status: res.status, behind, ...fetched };
  }
  if (res.status === "synced") {
    // Kept work that landed in the base: its pull request is done, the next push opens a new one.
    // Kept work that did not land keeps its pull request; only the base moved under it.
    const patch = res.landed
      ? { baseSha: res.baseSha, tipSha: res.baseSha, prUrl: null, changes: "none" as const }
      : { baseSha: res.baseSha, tipSha: res.tipSha ?? res.baseSha };
    await (folder
      ? updateSessionWorkspace(space, session.id, folder.workspaceId, patch)
      : updateSession(space, session.id, patch));
    await c.audit.record(space, {
      actor: { kind: "owner", ref: o.by.userId },
      action: "session.sync",
      target: session.id,
      detail: {
        branch: ref.branch,
        baseSha: res.baseSha,
        workspaceId,
        ...(res.landed ? { landed: true } : {}),
        ...(res.merged ? { merged: true, tipSha: res.tipSha } : {}),
      },
    });
    changed(c, space, session);
  }
  return {
    status: res.status,
    behind: 0,
    ...(res.merged ? { merged: true as const } : {}),
    ...fetched,
  };
}
