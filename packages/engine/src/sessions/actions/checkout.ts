// Session actions on a chat's checkout: status, diffs, commit and discard (CHAT-26, CHAT-28), the
// stale list and attachments.
import type { Readable } from "node:stream";

import type { SpaceRef } from "@polvo/kernel";
import {
  getAgent,
  getSpaceSettings,
  getWorkspace,
  listStaleSessions,
  updateSession,
  updateSessionWorkspace,
} from "@polvo/db";
import type { Session, SessionChanges, SessionWorkspace } from "@polvo/db";
import type { CheckoutRef, FilePatch, Release, Workspaces } from "@polvo/workspaces";

import type { SpaceRuntime } from "../../core/context.js";
import { EngineError } from "../../core/errors.js";
import { adoptBeforeRead } from "../adopt.js";
import { asEngineError } from "../errors.js";
import { effectiveBase } from "../folders-of.js";
import { commitMessageOf, folderLeftRefusal } from "../writeup.js";
import type { SessionActionsCtx } from "./ctx.js";
import { changed, load, need, redactedPatches, refuseOnHelper, writeupOf } from "./ctx.js";
import type { SessionStatus } from "./types.js";

export async function status(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { workspaceId?: string | null } = {},
): Promise<SessionStatus> {
  const { session, ref, folder } = await load(c, space, sessionId, o.workspaceId);
  const at = folder ?? session;
  const base = { branch: at.branch, prUrl: at.prUrl };
  if (!at.checkoutPath) return { kind: "none", running: false, status: null, ...base };
  const running = c.workspaces.isRunning(at.checkoutPath);
  if (!ref) return { kind: "scratch", running, status: null, ...base };
  try {
    return { kind: "checkout", running, status: await c.workspaces.status(ref), ...base };
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
}
export async function diff(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { workspaceId?: string | null } = {},
) {
  const { ref } = await load(c, space, sessionId, o.workspaceId);
  try {
    const checkout = need(ref);
    return await redactedPatches(c, checkout, await c.workspaces.diff(checkout));
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
}

/**
 * `base..tip` of a folder's mirror: a pinned range, as a pull request's diff is read (pr-proposals
 * design 2.7). Redacted as the chat's diff is; the checkout's `.env` values are read again when it
 * has one.
 */
export async function rangeDiff(
  c: SessionActionsCtx,
  space: SpaceRef,
  o: { workspaceId: string; base: string; tip: string; checkoutPath: string | null },
) {
  const rt = await c.spaces.resolve(space);
  try {
    if (o.checkoutPath)
      await c.redactor.refreshDotenv(o.checkoutPath).catch((err: unknown) => {
        c.d.log.warn({ err }, "could not read the copy's .env: its values are not masked");
      });
    const range = await c.workspaces.rangeDiff({
      mirrorPath: c.spaces.paths(rt).mirror(o.workspaceId),
      base: o.base,
      tip: o.tip,
    });
    return { ...range, patches: range.patches.map(c.redactPatch) };
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
}

export async function diffFile(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  file: string,
  o: { workspaceId?: string | null } = {},
): Promise<FilePatch> {
  const { ref } = await load(c, space, sessionId, o.workspaceId);
  try {
    const checkout = need(ref);
    const one = await redactedPatches(c, checkout, {
      patches: [await c.workspaces.diffFile(checkout, file)],
    });
    return one.patches[0]!;
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
}

/**
 * Commits the working tree as the owner. `sha: null`: there was nothing to commit. An empty
 * `message` gets the writeup's (decision 15): written by the chat's agent for reviewers, never
 * its reply to the owner.
 */
export async function commitRef(
  c: SessionActionsCtx,
  space: SpaceRef,
  at: { rt: SpaceRuntime; session: Session; ref: CheckoutRef },
  o: {
    message?: string;
    by: { userId: string };
    /** Set when `ref` is the session's checkout of an extra folder: its row is updated instead. */
    folder?: SessionWorkspace | null;
    /**
     * The calling run's lease of this copy (orchestration design 2.1): a host tool commits the
     * lead's work while the lead's run holds the copy. Without it a run's lock answers `busy`.
     */
    lease?: Release;
  },
) {
  const { rt, session, ref } = at;
  const folder = o.folder ?? null;
  let message = (o.message ?? "").trim();
  let result: Awaited<ReturnType<Workspaces["commit"]>>;
  // A computer run's own commits come into the mirror before anything reads the branch (8.2).
  // An adopt refusal stops the action: it throws, nothing is folded.
  let adopted: Awaited<ReturnType<typeof adoptBeforeRead>> = null;
  try {
    adopted = await adoptBeforeRead(c.workspaces, c.isComputerRun, session.id, ref, o.lease);
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
  if (adopted?.adopted) {
    const patch = { tipSha: adopted.tipSha };
    await (folder
      ? updateSessionWorkspace(space, session.id, folder.workspaceId, patch)
      : updateSession(space, session.id, patch));
  }
  try {
    if (!message) {
      const st = await c.workspaces.status(ref);
      // Nothing to save: no run for a message nobody reads; `commit` answers sha null.
      const files = st.stat.files.map((f) => f.path);
      const workspace =
        files.length > 0
          ? await getWorkspace(space, folder?.workspaceId ?? session.workspaceId!)
          : null;
      if (files.length > 0) {
        const { writeup } = await writeupOf(c, space, session, ref, {
          kind: "commit",
          files,
          baseBranch: workspace
            ? effectiveBase(workspace, folder ? folder.baseBranch : session.baseBranch)
            : null,
          lease: o.lease,
        });
        // The ask changed files polvo could not put back: nothing is committed on this attempt.
        if (writeup.folderLeft) throw folderLeftRefusal(writeup.folderLeft, "commit");
        message = commitMessageOf(writeup);
      } else message = "chore: save changes";
    }
    result = await c.workspaces.commit(
      ref,
      {
        message,
        author: { name: rt.owner.name, email: rt.owner.email },
      },
      o.lease ? { lease: o.lease } : undefined,
    );
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
  if (result.sha) {
    const sha = result.sha;
    const patch = {
      tipSha: sha,
      changes: (result.skippedFiles.length > 0 ? "uncommitted" : "committed") as SessionChanges,
    };
    await (folder
      ? updateSessionWorkspace(space, session.id, folder.workspaceId, patch)
      : updateSession(space, session.id, patch));
    await c.audit.record(space, {
      actor: { kind: "owner", ref: o.by.userId },
      action: "session.commit",
      target: session.id,
      detail: {
        sha,
        branch: ref.branch,
        files: result.stat.files.length,
        ...(folder ? { workspaceId: folder.workspaceId } : {}),
      },
    });
    changed(c, space, session);
  }
  return { ...result, message };
}

export async function commit(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { message?: string; by: { userId: string }; workspaceId?: string | null },
) {
  const { rt, session, ref, folder } = await load(c, space, sessionId, o.workspaceId);
  refuseOnHelper(session);
  return commitRef(c, space, { rt, session, ref: need(ref) }, { ...o, folder });
}

/** Removes the checkout and its branch. Without `confirm`, unsaved work answers `needsConfirm` (CHAT-26). */
export async function discardRef(
  c: SessionActionsCtx,
  space: SpaceRef,
  at: {
    session: Session;
    ref: CheckoutRef;
    /** Set when `ref` is the session's checkout of an extra folder: its row is updated instead. */
    folder?: SessionWorkspace | null;
  },
  o: { confirm?: boolean; by: { userId: string } },
): Promise<{ needsConfirm: boolean }> {
  const { session, ref } = at;
  const folder = at.folder ?? null;
  let result: { needsConfirm: boolean };
  try {
    result = await c.workspaces.discard(ref, { force: o.confirm === true });
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
  if (result.needsConfirm) return result;
  const patch = { checkoutPath: null, changes: "discarded" as const };
  await (folder
    ? updateSessionWorkspace(space, session.id, folder.workspaceId, patch)
    : updateSession(space, session.id, patch));
  c.redactor.forgetDotenv(ref.checkoutPath);
  await c.audit.record(space, {
    actor: { kind: "owner", ref: o.by.userId },
    action: "session.discard",
    target: session.id,
    detail: { branch: ref.branch, ...(folder ? { workspaceId: folder.workspaceId } : {}) },
  });
  changed(c, space, session);
  return result;
}

export async function discard(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { confirm?: boolean; by: { userId: string }; workspaceId?: string | null },
): Promise<{ needsConfirm: boolean }> {
  const { rt, session, ref, folder } = await load(c, space, sessionId, o.workspaceId);
  refuseOnHelper(session);
  if (ref) return discardRef(c, space, { session, ref, folder }, o);
  // An extra folder already discarded: nothing left to remove.
  if (folder) return { needsConfirm: false };
  if (!session.checkoutPath) return { needsConfirm: false };
  // A scratch folder: nothing in git to lose track of, but the files go.
  if (c.workspaces.isRunning(session.checkoutPath))
    throw new EngineError(
      "busy",
      "A run is active in this chat. Stop it or wait for it to finish.",
    );
  if (!o.confirm) return { needsConfirm: true };
  await c.workspaces.removeDirectory({ path: session.checkoutPath, runAs: rt.runAs });
  await updateSession(space, session.id, { checkoutPath: null, changes: "discarded" });
  changed(c, space, session);
  return { needsConfirm: false };
}
/** WS-8: chats whose folder has seen no activity for the space's stale period. Report only. */
export async function listStale(space: SpaceRef): Promise<Session[]> {
  const settings = await getSpaceSettings(space);
  return listStaleSessions(space, new Date(Date.now() - settings.staleAfterDays * 86_400_000));
}

/**
 * Places the agent's copy of an uploaded file (any type) in the session's folder, creating the
 * folder if this is its first use: `.polvo/attachments/<id>/<name>`. One already there at that
 * size is kept, and `open` is never called; otherwise the bytes are streamed from it.
 */
export async function saveAttachment(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: { id: string; name: string; bytes: number; open: () => Promise<Readable> },
): Promise<{ path: string }> {
  const { rt, session } = await load(c, space, sessionId);
  const agent = session.agentId ? await getAgent(space, session.agentId) : null;
  if (!agent) throw new EngineError("agent_unavailable", "This chat's agent no longer exists.");
  try {
    const workdir = await c.d.workdirs.ensure(space, rt, session, agent);
    const saved = await c.workspaces.saveAttachment({
      path: workdir.path,
      id: o.id,
      name: o.name,
      bytes: o.bytes,
      open: o.open,
      runAs: rt.runAs,
    });
    return { path: saved.relPath };
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
}
