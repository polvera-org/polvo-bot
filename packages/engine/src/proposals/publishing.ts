// Pull request proposals: publishing an approved one (the push and the pull request), what waits
// on it going out next, and what stacks on one that will not land becoming blocked. Publishing
// runs outside the lead chat's lock (it talks to the remote) and moves rows only by
// compare-and-set on the state.
import type { SpaceRef } from "@polvo/kernel";
import {
  appendMessage,
  getProposal,
  getWorkspace,
  listProposals,
  setProposalState,
  updateProposal,
  updateSession,
} from "@polvo/db";
import type { Proposal, ProposalState, Workspace } from "@polvo/db";
import { isWorkspaceError } from "@polvo/workspaces";
import type { CheckoutRef, LandedPr, Release } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";
import { shortReason } from "../sessions/errors.js";
import { publishBranch, remoteNameCandidates } from "../sessions/publish.js";
import { branchSlug } from "../sessions/writeup.js";
import type { ProposalCtx } from "./ctx.js";
import { measure, move, mustRow } from "./ctx.js";
import { BLOCKABLE, baseOfRow, lowerUnpushed, lowerWontLand, parentReady } from "./stack.js";
import {
  BASE_MOVED_NOTE,
  BLOCKED_NOTE,
  DIVERGED_NOTE,
  MERGED_UNKNOWN_NOTE,
  NEEDS_SYNC_NOTE,
  REMOTE_MOVED_NOTE,
  landedNote,
  unaskedOpenedNote,
  unaskedPushedNote,
} from "./types.js";
import type { AuditActor, ProposalView } from "./types.js";

/** `approved` → `publishing`, with the base as it is now (a lower proposal's final name). */
export async function toPublishing(
  space: SpaceRef,
  row: Proposal,
  parent: Proposal | null,
): Promise<Proposal | null> {
  const base = baseOfRow(row, parent);
  return setProposalState(space, row.id, "publishing", {
    from: ["approved"],
    patch: { baseBranch: base.baseBranch, error: null },
  });
}

export async function startPublish(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  wait: boolean,
  lease?: Release,
): Promise<void> {
  c.state.inFlight.add(row.id);
  const run = () =>
    publish(c, space, row.id, lease).finally(() => {
      c.state.inFlight.delete(row.id);
    });
  if (wait) {
    await run().catch((err: unknown) =>
      c.log.error(
        { proposalId: row.id, err: c.redactErr(err) },
        "a proposal could not be published",
      ),
    );
    return;
  }
  c.tasks.spawn(run, (err) =>
    c.log.error({ proposalId: row.id, err: c.redactErr(err) }, "a proposal could not be published"),
  );
}

export const say = (space: SpaceRef, sessionId: string, text: string, card?: unknown) =>
  appendMessage(space, {
    sessionId,
    author: { kind: "system" },
    text,
    ...(card ? { card } : {}),
  }).then(() => undefined);

/**
 * The title and body of an open pull request, as approved, sent with its update (`PATCH`). A
 * folder without a token credential sends nothing; a refusal is logged and the push still counts.
 */
export async function sendText(
  c: ProposalCtx,
  space: SpaceRef,
  workspace: Workspace,
  row: Proposal,
  number: number,
) {
  const remoteUrl = workspace.remoteUrl;
  if (!workspace.pushCredentialId || !remoteUrl) return;
  try {
    const r = await c.d.credentials.withGitAuth(space, workspace.pushCredentialId, (auth) =>
      auth.kind === "token"
        ? c.workspaces.updatePr({
            remoteUrl,
            number,
            token: auth.token,
            title: row.title,
            body: row.body,
          })
        : Promise.resolve(null),
    );
    if (r && !r.ok)
      c.log.warn(
        { proposalId: row.id, reason: r.reason, status: r.status },
        "the pull request's title and body were not updated",
      );
  } catch (err) {
    c.log.warn(
      { proposalId: row.id, err: c.redactErr(err) },
      "the pull request's title and body were not updated",
    );
  }
}

/**
 * Pushes a `publishing` row's pinned commit and opens its pull request; `open` or `failed` after.
 * The source chat hears how it went (as the approval cards did), and the proposals that waited
 * on this one go out next, bottom-up.
 */
export async function publish(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  lease?: Release,
): Promise<void> {
  const row = await getProposal(space, id);
  if (!row || row.state !== "publishing") return;
  // `decidedBy` null: the host approved it, as the folder's "Open pull requests without asking"
  // allows (`openUnasked`). The chat and the audit say so.
  const unasked = row.decidedBy === null;
  const by: AuditActor = unasked ? { kind: "system" } : { kind: "owner", ref: row.decidedBy };
  const update = row.pushedSha !== null;
  let sessionId: string | null = row.sessionId;
  let threadForInfo: string | null = row.sourceThreadId;
  // Read again when a push is refused as not a fast-forward (#224).
  let ref: CheckoutRef | null = null;
  let workspace: Workspace | null = null;
  // Where a pull request of its branch must have merged for its work to count as landed: this
  // proposal's base and the folder's base (a lower one's branch may never reach the folder's).
  let landedBases: string[] = [];
  try {
    const pin = await c.ops.pinOf(space, row);
    if (!pin.ref || !pin.session)
      throw new EngineError("no_checkout", "This chat has no workspace folder.");
    sessionId = pin.session.id;
    threadForInfo = pin.session.threadId;
    ref = pin.ref;
    const st = await c.workspaces.status(pin.ref);
    if (st.tipSha !== row.tipSha || !st.clean)
      throw new EngineError("conflict", "the branch changed after the approval");
    workspace = await getWorkspace(space, row.workspaceId);
    if (!workspace?.remoteUrl)
      throw new EngineError("refused", "This workspace has no remote to push to.");
    const parent = row.parentId ? await getProposal(space, row.parentId) : null;
    if (!parentReady(row, parent))
      throw new EngineError(
        "conflict",
        lowerUnpushed(parent)
          ? "the pull request under it has new commits that are not sent yet"
          : "the pull request under it is not open",
      );
    const base = baseOfRow(row, parent);
    landedBases = [base.baseBranch];
    if (workspace.baseBranch && workspace.baseBranch !== base.baseBranch)
      landedBases.push(workspace.baseBranch);
    // The numbers as the pull request will show them: measured again from its base as it is now
    // (the lower one's commits sent since are no longer this one's). The CI guard runs again too.
    const m = await measure(c, space, pin.ref, base, row.tipSha);
    // The approval holds for the range the owner saw (`baseSha..tipSha`, its numbers). A base
    // that moved (the lower one reset, amended or rebased under it) or a range that grew would
    // push commits they never saw in it: back for a fresh look, nothing pushed.
    if (m.baseSha !== row.baseSha || m.files > row.files || m.lines > row.lines) {
      await move(c, space, row, update ? "open" : "proposed", {
        from: ["publishing"],
        patch: { baseSha: m.baseSha, files: m.files, lines: m.lines, reasons: m.reasons },
        note: BASE_MOVED_NOTE,
        actor: { kind: "system" },
        action: "proposal.stale",
        detail: {
          why: "base_moved",
          approvedBaseSha: row.baseSha,
          baseSha: m.baseSha,
          files: [row.files, m.files],
          lines: [row.lines, m.lines],
        },
      });
      await say(space, pin.session.id, `Nothing was pushed: ${BASE_MOVED_NOTE}`).catch(
        (err: unknown) => {
          c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
        },
      );
      return;
    }
    // An update whose branch gained commits on GitHub (a fix landed on it) would be refused as not
    // a fast-forward: nothing is pushed, the chat is told to sync first (design 2.2).
    if (update && row.remoteBranch && (await c.ops.remoteMovedOn(space, workspace, row))) {
      await move(c, space, row, "open", {
        from: ["publishing"],
        note: REMOTE_MOVED_NOTE,
        actor: { kind: "system" },
        action: "proposal.remote_moved",
        detail: { pushedSha: row.pushedSha },
      });
      await say(space, pin.session.id, `Nothing was pushed: ${REMOTE_MOVED_NOTE}`).catch(
        (err: unknown) => {
          c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
        },
      );
      return;
    }
    const out = await publishBranch(c.d, space, {
      ref: pin.ref,
      pushCredentialId: workspace.pushCredentialId,
      remoteUrl: workspace.remoteUrl,
      tipSha: row.tipSha,
      remoteBranch: row.remoteBranch ?? row.branch,
      base: base.baseBranch,
      guardBase: base.guardBase,
      title: row.title,
      body: row.body,
      draft: row.draft,
      openPr: true,
      ...(lease ? { lease } : {}),
    });
    const prUrl = out.prUrl ?? row.prUrl;
    const prNumber = out.prNumber ?? row.prNumber;
    // An approved update of an open pull request also sends the title and body it was approved with.
    if (update && prNumber) await sendText(c, space, workspace, row, prNumber);
    // The chat hears it first: by the time anyone sees the row open, the note is there.
    const opened = {
      ...(out.prUrl ? { prUrl: out.prUrl, changes: "pr_open" as const } : {}),
      tipSha: row.tipSha,
    };
    await updateSession(space, pin.session.id, opened).catch((err: unknown) =>
      c.log.warn(
        { proposalId: row.id, err: c.redactErr(err) },
        "the chat could not record its pull request",
      ),
    );
    c.d.events.emit("session.changed", {
      spaceId: space.id,
      sessionId: pin.session.id,
      threadId: pin.session.threadId,
    });
    const link = out.prUrl ?? out.compareUrl;
    await say(
      space,
      pin.session.id,
      unasked && !update
        ? out.prUrl
          ? unaskedOpenedNote(prNumber, out.remoteBranch)
          : unaskedPushedNote(out.remoteBranch)
        : out.prUrl
          ? `Opened a pull request for ${out.remoteBranch}.`
          : `Pushed ${out.remoteBranch}. Open the pull request from the link.`,
      link
        ? { kind: "link", title: out.prUrl ? row.title : `Compare ${out.remoteBranch}`, url: link }
        : undefined,
    ).catch((err: unknown) => {
      c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
    });
    const open = await move(c, space, row, "open", {
      from: ["publishing"],
      patch: {
        remoteBranch: out.remoteBranch,
        baseBranch: base.baseBranch,
        baseSha: m.baseSha,
        files: m.files,
        lines: m.lines,
        reasons: m.reasons,
        pushedSha: row.tipSha,
        prUrl,
        prNumber,
        error: null,
      },
      // What the note asked for was done: the owner approved it as it is now.
      ...(row.note === NEEDS_SYNC_NOTE ||
      row.note === MERGED_UNKNOWN_NOTE ||
      row.note === BASE_MOVED_NOTE ||
      row.note === REMOTE_MOVED_NOTE ||
      row.note === DIVERGED_NOTE
        ? { note: null }
        : {}),
      actor: by,
      action: "proposal.publish",
      detail: {
        ok: true,
        remoteBranch: out.remoteBranch,
        prUrl,
        update,
        ...(unasked ? { unasked } : {}),
      },
    });
    await c.audit.record(space, {
      actor: by,
      action: "session.pr",
      target: pin.session.id,
      detail: {
        proposalId: row.id,
        branch: row.branch,
        remoteBranch: out.remoteBranch,
        sha: row.tipSha,
        prUrl: out.prUrl,
        ...(unasked ? { unasked } : {}),
      },
    });
    await c.session.tellPublished(space, {
      sessionId: pin.session.id,
      threadId: pin.session.threadId,
      kind: "pr",
      ok: true,
      prUrl: out.prUrl,
      error: null,
    });
    if (open) await publishAbove(c, space, open);
  } catch (err) {
    const diverged = isWorkspaceError(err, "diverged");
    // A refusal as not a fast-forward is said in its own plain words, without the error's name.
    const message = shortReason(diverged ? c.redactor.redact(err.message) : c.redactErr(err));
    c.log.warn({ proposalId: row.id, err }, "push failed");
    // Refused as not a fast-forward (#224): the same push would be refused forever.
    let fresh: string | null = null;
    if (diverged) {
      const remoteBranch = row.remoteBranch ?? row.branch;
      if (update) {
        // Its open pull request's branch moved on GitHub: sync first, as the check above says.
        await move(c, space, row, "open", {
          from: ["publishing"],
          note: REMOTE_MOVED_NOTE,
          actor: { kind: "system" },
          action: "proposal.remote_moved",
          detail: { pushedSha: row.pushedSha },
        });
        if (sessionId)
          await say(space, sessionId, `Nothing was pushed: ${REMOTE_MOVED_NOTE}`).catch(
            (e: unknown) => {
              c.log.warn({ err: e, proposalId: row.id }, "could not tell the chat about its proposal");
            },
          );
        return;
      }
      const landed = await landedIn(c, space, workspace, {
        remoteBranch,
        sha: row.tipSha,
        bases: landedBases,
      });
      if (landed) {
        await settleLanded(c, space, row, { landed, remoteBranch, by, sessionId });
        return;
      }
      fresh = await freshBranch(c, row, remoteBranch, ref);
    }
    // An update of an open pull request stays open (the pull request is there); a first push fails.
    await move(c, space, row, update ? "open" : "failed", {
      from: ["publishing"],
      patch: { error: message, ...(fresh ? { remoteBranch: fresh } : {}) },
      ...(fresh ? { note: DIVERGED_NOTE } : {}),
      actor: by,
      action: "proposal.publish",
      detail: {
        ok: false,
        error: message,
        update,
        ...(fresh ? { diverged: true, freshBranch: fresh } : {}),
        ...(unasked ? { unasked } : {}),
      },
    });
    if (sessionId) {
      const next = fresh
        ? ` Retry sends the same commit to a new branch, ${fresh}, and opens the pull request from there.`
        : "";
      await say(space, sessionId, `The push did not go through: ${message}${next}`).catch(
        (err: unknown) => {
          c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
        },
      );
      await c.audit.record(space, {
        actor: by,
        action: "session.pr",
        target: sessionId,
        detail: { proposalId: row.id, ok: false, error: message },
      });
    }
    await c.session.tellPublished(space, {
      sessionId: sessionId ?? "",
      threadId: threadForInfo,
      kind: "pr",
      ok: false,
      prUrl: null,
      error: message,
    });
  }
}

/**
 * The merged pull request of `remoteBranch` into one of `bases` that holds `sha` already (#224),
 * read with the folder's push credential. Null when there is none or it cannot be read (no token,
 * not GitHub, GitHub did not answer, no base known): the refusal then stands as it is.
 */
async function landedIn(
  c: ProposalCtx,
  space: SpaceRef,
  workspace: Workspace | null,
  o: { remoteBranch: string; sha: string; bases: string[] },
): Promise<LandedPr | null> {
  const { remoteBranch, sha, bases } = o;
  const remoteUrl = workspace?.remoteUrl;
  if (!workspace || !remoteUrl || bases.length === 0) return null;
  const ask = (token: string | null) =>
    c.workspaces.landedPr({ remoteUrl, branch: remoteBranch, sha, bases, token });
  try {
    const r = workspace.pushCredentialId
      ? await c.d.credentials.withGitAuth(space, workspace.pushCredentialId, (auth) =>
          ask(auth.kind === "token" ? auth.token : null),
        )
      : await ask(null);
    if (r.ok) return r.value;
    if (r.reason !== "no_token" && r.reason !== "not_github")
      c.log.warn(
        { remoteBranch, reason: r.reason, status: r.status },
        "could not read whether a refused push already landed",
      );
    return null;
  } catch (err) {
    c.log.warn(
      { remoteBranch, err: c.redactErr(err) },
      "could not read whether a refused push already landed",
    );
    return null;
  }
}

/**
 * A `polvo/*` name for a push whose branch moved on GitHub (#224): from the proposal's title, never
 * the refused name nor the one the chat's branch already pushes to. The push makes it (it never
 * lands on a branch that exists) and takes the next free name when it is taken.
 */
async function freshBranch(
  c: ProposalCtx,
  row: Proposal,
  refused: string,
  ref: CheckoutRef | null,
): Promise<string> {
  const recorded = ref
    ? await c.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
        c.log.debug({ err, proposalId: row.id }, "could not read the recorded remote branch");
        return null;
      })
    : null;
  const names = remoteNameCandidates(`polvo/${branchSlug(row.title) ?? "changes"}`, row.tipSha);
  return names.find((n) => n !== refused && n !== recorded) ?? names[names.length - 1]!;
}

/**
 * A refused push whose commit already landed in a merged pull request (#224): the row is that
 * pull request's, merged, and says so. Nothing was pushed; the chat hears where it landed.
 */
async function settleLanded(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  o: {
    landed: LandedPr;
    remoteBranch: string;
    by: AuditActor;
    sessionId: string | null;
  },
): Promise<void> {
  const note = landedNote(o.landed.number, o.remoteBranch);
  await move(c, space, row, "merged", {
    from: ["publishing"],
    patch: { prUrl: o.landed.url, prNumber: o.landed.number, error: null, checkedAt: new Date() },
    note,
    actor: o.by,
    action: "proposal.landed",
    detail: { remoteBranch: o.remoteBranch, prNumber: o.landed.number, prUrl: o.landed.url },
  });
  if (o.sessionId)
    await say(space, o.sessionId, note, {
      kind: "link",
      title: `Pull request #${o.landed.number}`,
      url: o.landed.url,
    }).catch((err: unknown) => {
      c.log.warn({ err, proposalId: row.id }, "could not tell the chat about its proposal");
    });
  // No `tellPublished`: its listeners read `ok` as "a pull request was just opened" (an independent
  // child would go `pr_open` and wait on the owner). This one is merged, as `settle` leaves it.
}

/**
 * `lower` is open: the proposals on it learn its final remote name, and the approved ones go
 * out, oldest first. Exported for the watcher (S8) as `parentOpened`.
 */
export async function publishAbove(
  c: ProposalCtx,
  space: SpaceRef,
  lower: Proposal,
): Promise<void> {
  const above = await listProposals(space, {
    parentId: lower.id,
    states: ["proposed", "approved", "failed"],
  });
  for (const up of above) {
    if (lower.remoteBranch && up.baseBranch !== lower.remoteBranch)
      await updateProposal(
        space,
        up.id,
        { baseBranch: lower.remoteBranch },
        { states: ["proposed", "approved", "failed"] },
      );
    if (up.state !== "approved") continue;
    const fresh = await mustRow(space, up.id);
    const next = await toPublishing(space, fresh, lower);
    if (!next) continue;
    c.state.inFlight.add(next.id);
    try {
      await publish(c, space, next.id);
    } finally {
      c.state.inFlight.delete(next.id);
    }
  }
}

/**
 * `lower` will not land (rejected, withdrawn, closed unmerged, blocked): the proposals on it
 * that have not gone out become `blocked`, and the ones on those too. Exported for S8.
 */
export async function blockAbove(c: ProposalCtx, space: SpaceRef, lower: Proposal): Promise<void> {
  if (!lowerWontLand(lower.state as ProposalState)) return;
  const above = await listProposals(space, { parentId: lower.id, states: BLOCKABLE });
  for (const up of above) {
    const now = await move(c, space, up, "blocked", {
      from: BLOCKABLE,
      note: BLOCKED_NOTE,
      actor: { kind: "system" },
      action: "proposal.blocked",
      detail: { lowerId: lower.id, lowerState: lower.state },
    });
    if (now) await blockAbove(c, space, now);
  }
}

/**
 * The pull request of an `open` row was merged or closed on GitHub (the watcher, S8). A closed
 * one blocks the proposals stacked on it; retargeting after a merge is the watcher's.
 */
export async function settle(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { merged: boolean },
): Promise<ProposalView | null> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const row = await c.locks.run(found.leadThreadId, async () => {
    const row = await mustRow(space, id);
    const now = await move(c, space, row, o.merged ? "merged" : "closed", {
      from: ["open"],
      patch: { checkedAt: new Date() },
      actor: { kind: "system" },
      action: o.merged ? "proposal.merged" : "proposal.closed",
      detail: { prUrl: row.prUrl },
    });
    if (now && !o.merged) await blockAbove(c, space, now);
    return now;
  });
  return row ? c.ops.viewOf(space, row) : null;
}

/** The lower proposal `id` turned open: what waited on it goes out (also after a restart). */
export async function parentOpened(c: ProposalCtx, space: SpaceRef, id: string): Promise<void> {
  const row = await mustRow(space, id);
  if (row.state === "open") await publishAbove(c, space, row);
}
