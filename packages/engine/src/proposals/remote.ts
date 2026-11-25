// Pull request proposals: what happens on the remote side. A merged lower proposal moves the ones
// on it onto the next base down (`retarget`), the watcher's reads are recorded (`checked`,
// `prBaseMoved`), and commits that landed on a branch on GitHub are noticed and synced.
import type { SpaceRef } from "@polvo/kernel";
import {
  ensureCurrentSegment,
  getProposal,
  getWorkspace,
  updateProposal,
  updateSession,
} from "@polvo/db";
import type { Proposal, ProposalPatch, ProposalState, Workspace } from "@polvo/db";
import type { GitAuth, Workspaces } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";
import { asEngineError } from "../sessions/errors.js";
import type { ProposalCtx } from "./ctx.js";
import { changed, measure, move, mustRow, refused } from "./ctx.js";
import { baseOfRow, parentReady } from "./stack.js";
import { retargetSentence } from "./text.js";
import {
  BASE_MOVED_NOTE,
  MERGED_UNKNOWN_NOTE,
  NEEDS_SYNC_NOTE,
  REMOTE_MOVED_NOTE,
  RETARGETABLE,
} from "./types.js";
import type { AuditActor, ProposalView } from "./types.js";

/**
 * The proposal `lower` merged (the watcher, S8): `id`, stacked on it, now sits on what `lower`
 * sat on (its own lower proposal, or the folder's base branch). On an `open` row the watcher has
 * moved the pull request's base on GitHub first (`prMoved`); this moves no code. `needsSync`:
 * `lower` was squashed or rebased, so this branch still holds its commits: the row says so
 * (`NEEDS_SYNC_NOTE`), and an approved one goes back to `proposed` for a fresh look. `known:
 * false`: how it merged could not be read (the engine found the lower one merged before the
 * watcher finished), so the row says to check (`MERGED_UNKNOWN_NOTE`), as conservatively as a
 * squash. An approved one that may go out now does. Audited (`proposal.retarget`, from and to),
 * and the lead chat hears it. Null when the row no longer sits on `lower`: calling it again is
 * harmless.
 */
export async function retarget(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { lower: Proposal; needsSync: boolean; prMoved: boolean; known?: boolean },
): Promise<Proposal | null> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  return c.locks.run(found.leadThreadId, async () =>
    retargetLocked(c, space, await mustRow(space, id), o),
  );
}

export async function retargetLocked(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  o: { lower: Proposal; needsSync: boolean; prMoved: boolean; known?: boolean },
): Promise<Proposal | null> {
  const { lower } = o;
  if (row.parentId !== lower.id || !RETARGETABLE.includes(row.state as ProposalState)) return null;
  const known = o.known !== false;
  const needsSync = o.needsSync || !known;
  const stacked = lower.baseKind === "stack" && lower.parentId !== null;
  const patch: ProposalPatch = {
    parentId: stacked ? lower.parentId : null,
    baseKind: stacked ? "stack" : "folder",
    baseBranch: lower.baseBranch,
  };
  const state = row.state as ProposalState;
  let to: ProposalState = state === "approved" && needsSync ? "proposed" : state;
  // Its range and numbers measured again from where it sits now: what the card shows (and an
  // approval holds for, re-review N1) is the range that would go out on the new base.
  try {
    const pin = await c.ops.pinOf(space, row);
    if (pin.ref) {
      const newParent = patch.parentId ? await getProposal(space, patch.parentId) : null;
      const m = await measure(
        c,
        space,
        pin.ref,
        baseOfRow({ ...row, ...patch }, newParent),
        row.tipSha,
      );
      Object.assign(patch, {
        baseSha: m.baseSha,
        files: m.files,
        lines: m.lines,
        reasons: m.reasons,
      });
      // An approval holds for the range the owner saw: a different one needs a fresh look.
      if (
        to === "approved" &&
        (m.baseSha !== row.baseSha || m.files > row.files || m.lines > row.lines)
      )
        to = "proposed";
    }
  } catch (err) {
    c.log.warn(
      { proposalId: row.id, err: c.redactErr(err) },
      "a retargeted proposal could not be measured again",
    );
  }
  const now = await move(c, space, row, to, {
    from: [state],
    patch,
    ...(needsSync
      ? { note: known ? NEEDS_SYNC_NOTE : MERGED_UNKNOWN_NOTE }
      : to !== state
        ? { note: BASE_MOVED_NOTE }
        : {}),
    actor: { kind: "system" },
    action: "proposal.retarget",
    detail: {
      lowerId: lower.id,
      lowerPr: lower.prNumber,
      from: row.baseBranch,
      to: lower.baseBranch,
      needsSync,
      known,
      prMoved: o.prMoved,
      prNumber: row.prNumber,
    },
  });
  if (!now) return null;
  await tellLead(c, space, now, retargetSentence(now, lower, row.baseBranch, needsSync, known));
  if (now.state === "approved") {
    const parent = now.parentId ? await getProposal(space, now.parentId) : null;
    if (parentReady(now, parent)) {
      const next = await c.ops.toPublishing(space, now, parent);
      if (next) await c.ops.startPublish(space, next, false);
    }
  }
  return now;
}

/**
 * A waiting row whose lower proposal merged but was not moved off it (the watcher stopped or
 * failed between the two): it moves now, as conservatively as a squash. Null when it was not
 * stranded.
 */
export async function unstrand(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  parent: Proposal | null,
): Promise<Proposal | null> {
  if (row.baseKind !== "stack" || parent?.state !== "merged") return null;
  return retargetLocked(c, space, row, {
    lower: parent,
    needsSync: true,
    prMoved: false,
    known: false,
  });
}

/** A system note on the lead chat's current segment. A failure is logged. */
export async function tellLead(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  text: string,
): Promise<void> {
  try {
    const session = await ensureCurrentSegment(space, row.leadThreadId);
    await c.ops.say(space, session.id, text);
    c.d.events.emit("thread.changed", { spaceId: space.id, threadId: row.leadThreadId });
  } catch (err) {
    c.log.warn({ proposalId: row.id, err: c.redactErr(err) }, "the lead chat could not be told");
  }
}

/**
 * The watcher asked GitHub to move an open pull request's base off a merged lower one: audited
 * whatever came of it (`proposal.pr_base`, from, to, and how GitHub answered), before the row
 * itself moves, so a PATCH that went through is on record even if the move after it does not
 * happen.
 */
export async function prBaseMoved(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: {
    lowerId: string;
    from: string;
    to: string;
    ok: boolean;
    reason?: string | null;
    status?: number | null;
  },
): Promise<void> {
  const row = await getProposal(space, id);
  if (!row) return;
  await c.record(space, { kind: "system" }, "proposal.pr_base", row, {
    prNumber: row.prNumber,
    lowerId: o.lowerId,
    from: o.from,
    to: o.to,
    ok: o.ok,
    ...(o.ok ? {} : { reason: o.reason ?? null, status: o.status ?? null }),
  });
}

/** The sha of the row's branch on its remote, read with the folder's push credential. */
export async function remoteHeadOf(
  c: ProposalCtx,
  space: SpaceRef,
  workspace: Workspace,
  row: Proposal,
): Promise<string | null> {
  const pin = await c.ops.pinOf(space, row);
  if (!workspace.remoteUrl || !row.remoteBranch || !pin.ref) return null;
  const read = (auth?: GitAuth) =>
    c.workspaces.remoteHead({
      mirrorPath: pin.ref!.mirrorPath,
      remoteUrl: workspace.remoteUrl!,
      branch: row.remoteBranch!,
      ...(auth ? { auth } : {}),
    });
  return workspace.pushCredentialId
    ? c.d.credentials.withGitAuth(space, workspace.pushCredentialId, read)
    : read();
}

/** The row's remote branch holds a commit other than the one Polvo last pushed. */
export async function remoteMovedOn(
  c: ProposalCtx,
  space: SpaceRef,
  workspace: Workspace,
  row: Proposal,
): Promise<boolean> {
  const head = await remoteHeadOf(c, space, workspace, row).catch((err: unknown) => {
    c.log.debug(
      { err, proposalId: row.id },
      "could not read a proposal's remote branch: not moved",
    );
    return null;
  });
  return head !== null && head !== row.pushedSha;
}

/**
 * The watcher read an open pull request whose head is not what Polvo last pushed (design 2.2).
 * Checked against the branch itself; then the row says so (`REMOTE_MOVED_NOTE`, once) and the
 * source chat is told how to sync. True when the branch moved.
 */
export async function remoteMoved(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { headSha: string },
): Promise<boolean> {
  const row = await getProposal(space, id);
  if (
    !row ||
    row.state !== "open" ||
    !row.pushedSha ||
    !row.remoteBranch ||
    o.headSha === row.pushedSha
  )
    return false;
  if (row.note === REMOTE_MOVED_NOTE) return true;
  const workspace = await getWorkspace(space, row.workspaceId);
  if (!workspace || !(await remoteMovedOn(c, space, workspace, row))) return false;
  const now = await updateProposal(
    space,
    row.id,
    { note: REMOTE_MOVED_NOTE },
    { states: ["open"] },
  );
  if (!now) return false;
  await c.record(space, { kind: "system" }, "proposal.remote_moved", now, {
    pushedSha: row.pushedSha,
    headSha: o.headSha,
  });
  await changed(c, space, { proposal: now, from: "open", to: "open", actor: { kind: "system" } });
  const pin = await c.ops.pinOf(space, now);
  if (pin.session)
    await c.ops
      .say(
        space,
        pin.session.id,
        `New commits landed on ${row.remoteBranch} on GitHub${row.prNumber ? ` (pull request #${row.prNumber})` : ""}. Sync with GitHub from its card before the next update.`,
      )
      .catch((err: unknown) => {
        c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
      });
  return true;
}

/**
 * The owner's "Sync with GitHub" (design 2.2): what landed on the branch on GitHub comes into
 * the chat's branch (a fast-forward, or a merge commit), so the next update is a fast-forward.
 * The proposal follows: its commit is the new tip, `pushedSha` what GitHub has, the note gone.
 */
export async function syncRemote(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { by: { userId: string } },
): Promise<ProposalView> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const row = await c.locks.run(found.leadThreadId, async () => {
    const row = await mustRow(space, id);
    if (row.state !== "open" || !row.remoteBranch || !row.pushedSha)
      throw refused("not_proposed", "Only an open pull request can be synced with GitHub.");
    const pin = await c.ops.pinOf(space, row);
    if (!pin.ref || !pin.session || !pin.rt)
      throw new EngineError("no_checkout", "This chat has no workspace folder.");
    if (c.workspaces.isRunning(pin.ref.checkoutPath))
      throw new EngineError(
        "busy",
        "A run is active in this chat. Stop it or wait for it to finish.",
      );
    const workspace = await getWorkspace(space, row.workspaceId);
    if (!workspace?.remoteUrl) throw new EngineError("refused", "This workspace has no remote.");
    const ref = pin.ref;
    const author = { name: pin.rt.owner.name, email: pin.rt.owner.email };
    const run = (auth?: GitAuth) =>
      c.workspaces.syncToRemote(ref, {
        remoteUrl: workspace.remoteUrl!,
        remoteBranch: row.remoteBranch!,
        author,
        ...(auth ? { auth } : {}),
      });
    let res: Awaited<ReturnType<Workspaces["syncToRemote"]>>;
    try {
      res = workspace.pushCredentialId
        ? await c.d.credentials.withGitAuth(space, workspace.pushCredentialId, run)
        : await run();
    } catch (err) {
      throw asEngineError(err, c.redactor);
    }
    if (res.status === "unsaved")
      throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.");
    if (res.status === "gone")
      throw new EngineError("conflict", `${row.remoteBranch} is not on GitHub any more.`);
    if (res.status === "conflicts")
      throw new EngineError(
        "conflict",
        `What landed on GitHub conflicts with this chat's changes in ${res.conflicts.slice(0, 3).join(", ")}. Resolve them in the chat first.`,
        {
          conflicts: res.conflicts,
        },
      );
    // Narrowed once: closures do not keep a `let`'s narrowing.
    const ok = res;
    await updateSession(space, pin.session.id, { tipSha: ok.tipSha });
    c.d.events.emit("session.changed", {
      spaceId: space.id,
      sessionId: pin.session.id,
      threadId: pin.session.threadId,
    });
    const parent = row.parentId ? await getProposal(space, row.parentId) : null;
    const m = await measure(c, space, ref, baseOfRow(row, parent), ok.tipSha);
    const now = await updateProposal(
      space,
      row.id,
      {
        tipSha: ok.tipSha,
        pushedSha: ok.remoteSha,
        baseSha: m.baseSha,
        files: m.files,
        lines: m.lines,
        reasons: m.reasons,
        ...(row.note === REMOTE_MOVED_NOTE ? { note: null } : {}),
      },
      { states: ["open"] },
    );
    if (!now) throw new EngineError("not_open", "Someone else changed this proposal first.");
    const actor: AuditActor = { kind: "owner", ref: o.by.userId };
    await c.record(space, actor, "proposal.sync", now, {
      status: ok.status,
      remoteSha: ok.remoteSha,
      previousSha: row.tipSha,
      ...(ok.status === "synced" && ok.merged ? { merged: true } : {}),
    });
    await changed(c, space, { proposal: now, from: "open", to: "open", actor });
    await c.ops
      .say(
        space,
        pin.session.id,
        ok.status === "current"
          ? "This chat already has what is on GitHub."
          : ok.tipSha === ok.remoteSha
            ? `Synced with ${row.remoteBranch} on GitHub: this chat has what landed there.`
            : `Synced with ${row.remoteBranch} on GitHub: what landed there is merged in. Approve the update to send this chat's commits on top.`,
      )
      .catch((err: unknown) => {
        c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
      });
    return now;
  });
  return c.ops.viewOf(space, row);
}

/**
 * The watcher read an `open` row's pull request at `at` (a later `at` puts the next read off).
 * `error`: a reading error to show, or null to clear one; absent leaves it.
 */
export async function checked(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { at: Date; error?: string | null },
): Promise<Proposal | null> {
  const row = await updateProposal(
    space,
    id,
    { checkedAt: o.at, ...(o.error !== undefined ? { error: o.error } : {}) },
    { states: ["open"] },
  );
  if (row && o.error !== undefined) {
    c.d.events.emit("thread.changed", { spaceId: space.id, threadId: row.leadThreadId });
    if (row.sourceThreadId !== row.leadThreadId)
      c.d.events.emit("thread.changed", { spaceId: space.id, threadId: row.sourceThreadId });
  }
  return row;
}
