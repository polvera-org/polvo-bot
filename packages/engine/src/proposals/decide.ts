// Pull request proposals: the owner's decisions. An approval holds for the pinned commit and text
// only; a row that moved since is re-pinned and waits for a fresh look.
import type { SpaceRef } from "@polvo/kernel";
import { ensureCurrentSegment, getProposal, getWorkspace, listProposals } from "@polvo/db";
import type { Proposal, ProposalPatch, ProposalState } from "@polvo/db";
import type { Release } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";
import type { Pin, ProposalCtx } from "./ctx.js";
import { mayTouch, measure, move, mustRow, refused, unaskedAllowed } from "./ctx.js";
import { baseOfRow, chainTo, lowerWontLand, parentReady } from "./stack.js";
import { proposalTextVersion, sameAsSeen } from "./text.js";
import { BLOCKED_NOTE, LIVE, REJECTABLE, STALE_NOTE, UNSAVED_NOTE } from "./types.js";
import type {
  AuditActor,
  ProposalActor,
  ProposalDecision,
  ProposalOutcome,
  ProposalSeen,
  ProposalView,
} from "./types.js";

/** The chat's copy as it is now, read from the chat's current segment. */
export async function pinOf(c: ProposalCtx, space: SpaceRef, row: Proposal): Promise<Pin> {
  const session = await ensureCurrentSegment(space, row.sourceThreadId).catch((err: unknown) => {
    c.log.warn(
      { err, proposalId: row.id },
      "could not read a proposal's chat: its copy reads as moved",
    );
    return null;
  });
  if (!session || session.workspaceId !== row.workspaceId) return { session, ref: null, rt: null };
  const loaded = await c.session.load(space, session.id);
  const ref = loaded.ref && loaded.ref.branch === row.branch ? loaded.ref : null;
  return { session, ref, rt: loaded.rt };
}

/**
 * `pinned` when the branch is still at the pinned commit with nothing unsaved; `unsaved` when it
 * is at that commit but the folder has unsaved changes; else `moved`.
 */
export async function pinState(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
): Promise<"pinned" | "unsaved" | "moved"> {
  const pin = await pinOf(c, space, row);
  if (!pin.ref) return "moved";
  const st = await c.workspaces.status(pin.ref).catch((err: unknown) => {
    c.log.debug({ err, proposalId: row.id }, "could not read a proposal's copy: it reads as moved");
    return null;
  });
  if (!st || st.tipSha !== row.tipSha) return "moved";
  return st.clean ? "pinned" : "unsaved";
}

/**
 * The approval was for another commit: the row is re-pinned to the branch as it is now (when it
 * can be read) and goes back to `proposed`, so the owner approves what would really go out.
 */
export async function goStale(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  actor: AuditActor,
  why: "unsaved" | "moved" = "moved",
): Promise<Proposal> {
  const patch: ProposalPatch = {};
  try {
    const pin = await pinOf(c, space, row);
    if (pin.ref) {
      const st = await c.workspaces.status(pin.ref);
      const parent = row.parentId ? await getProposal(space, row.parentId) : null;
      const m = await measure(c, space, pin.ref, baseOfRow(row, parent), st.tipSha);
      Object.assign(patch, {
        tipSha: st.tipSha,
        baseSha: m.baseSha,
        files: m.files,
        lines: m.lines,
        reasons: m.reasons,
        ...(pin.session ? { sessionId: pin.session.id } : {}),
      });
    }
  } catch (err) {
    c.log.warn(
      { proposalId: row.id, err: c.redactErr(err) },
      "a stale proposal could not be re-read",
    );
  }
  const to: ProposalState = row.state === "open" ? "open" : "proposed";
  const now = await move(c, space, row, to, {
    from: [row.state as ProposalState],
    patch,
    note: why === "unsaved" ? UNSAVED_NOTE : STALE_NOTE,
    actor,
    action: "proposal.stale",
    detail: { previousSha: row.tipSha, ...(why === "unsaved" ? { unsaved: true } : {}) },
  });
  return now ?? (await mustRow(space, row.id));
}

export async function approveLocked(
  c: ProposalCtx,
  space: SpaceRef,
  row: Proposal,
  o: {
    /** The owner who approves; null with `host`. */
    userId: string | null;
    note?: string;
    wait: boolean;
    retry?: boolean;
    /**
     * Approved by the host, not by a person (`openUnasked`): audited as this actor with this
     * detail, and `decidedBy` stays null, which the publish reads as "without asking".
     */
    host?: { actor: AuditActor; detail: Record<string, unknown> };
    /** The calling run's lease of the row's copy: the push runs during that run. */
    lease?: Release;
  },
): Promise<{ proposal: Proposal; outcome: ProposalOutcome }> {
  const actor: AuditActor = o.host?.actor ?? { kind: "owner", ref: o.userId };
  const by = o.host ? null : o.userId;
  const state = row.state as ProposalState;
  if (o.retry && state !== "failed")
    throw new EngineError("not_open", "Only a failed pull request can be retried.");
  if (state === "open") {
    if (!row.pushedSha || row.pushedSha === row.tipSha)
      throw new EngineError("not_open", "Its pull request has nothing new to send.");
    const pinned = await pinState(c, space, row);
    if (pinned !== "pinned")
      return { proposal: await goStale(c, space, row, actor, pinned), outcome: "changed" };
    const now = await move(c, space, row, "publishing", {
      from: ["open"],
      by,
      ...(o.note !== undefined ? { note: o.note } : {}),
      actor,
      action: "proposal.approve",
      detail: { update: true, ...o.host?.detail },
    });
    if (!now) throw new EngineError("not_open", "Someone else decided this proposal first.");
    await c.ops.startPublish(space, now, o.wait);
    return { proposal: (await getProposal(space, row.id)) ?? now, outcome: "publishing" };
  }
  if (state === "approved" || state === "publishing") {
    const parent = row.parentId ? await getProposal(space, row.parentId) : null;
    // Its lower one merged and it was not moved off it yet: it moves now, and the owner looks again.
    const moved = state === "approved" ? await c.ops.unstrand(space, row, parent) : null;
    if (moved) return { proposal: moved, outcome: "changed" };
    return {
      proposal: row,
      outcome: state === "publishing" || parentReady(row, parent) ? "publishing" : "waiting_parent",
    };
  }
  if (state === "blocked")
    throw refused(
      "blocked",
      "The pull request under it will not land. Reject this one, or propose it again on the folder's base branch.",
    );
  if (state !== "proposed" && state !== "failed")
    throw new EngineError("not_open", "This pull request proposal is not waiting for a decision.");

  // The approval holds for the pinned commit only, with nothing unsaved beside it.
  const pinned = await pinState(c, space, row);
  if (pinned !== "pinned")
    return { proposal: await goStale(c, space, row, actor, pinned), outcome: "changed" };
  const parent = row.parentId ? await getProposal(space, row.parentId) : null;
  // Its lower one merged and it was not moved off it yet: it moves now, and the owner looks again.
  const moved = await c.ops.unstrand(space, row, parent);
  if (moved) return { proposal: moved, outcome: "changed" };
  if (row.baseKind === "stack" && (!parent || lowerWontLand(parent.state as ProposalState))) {
    await move(c, space, row, "blocked", {
      from: [state],
      note: BLOCKED_NOTE,
      actor: { kind: "system" },
      action: "proposal.blocked",
    });
    throw refused(
      "blocked",
      "The pull request under it will not land. Reject this one, or propose it again on the folder's base branch.",
    );
  }
  const approved = await move(c, space, row, "approved", {
    from: [state],
    by,
    note: o.note ?? null,
    patch: { error: null },
    actor,
    action: o.retry ? "proposal.retry" : "proposal.approve",
    ...(o.host ? { detail: o.host.detail } : {}),
  });
  if (!approved) throw new EngineError("not_open", "Someone else decided this proposal first.");
  // Read the lower one again: it may have opened meanwhile, after it looked for approved uppers.
  const lowerNow = row.parentId ? await getProposal(space, row.parentId) : null;
  if (!parentReady(approved, lowerNow)) return { proposal: approved, outcome: "waiting_parent" };
  const publishing = await c.ops.toPublishing(space, approved, lowerNow);
  if (!publishing) return { proposal: approved, outcome: "waiting_parent" };
  await c.ops.startPublish(space, publishing, o.wait, o.lease);
  return {
    proposal: (await getProposal(space, row.id)) ?? publishing,
    outcome: "publishing",
  };
}

/**
 * The owner's decision. `approve` publishes (in the background; `publishing`), waits for the
 * proposal under it (`waiting_parent`), or finds the branch moved since (`changed`: re-pinned,
 * back to `proposed`). On an `open` row with new commits it pushes them. `retry` is `approve` for
 * a `failed` row. `reject` closes it; proposals stacked on it become `blocked`. Call only from
 * the owner's route. `approve` and `retry` need `seen`, what the owner's card showed: a row whose
 * commit or text differs from it is `changed` and nothing moves.
 */
export async function decide(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { decision: ProposalDecision; note?: string; seen?: ProposalSeen; by: { userId: string } },
): Promise<{ proposal: ProposalView; outcome: ProposalOutcome }> {
  await c.ops.ready(space);
  if (o.decision !== "reject" && !o.seen)
    throw new EngineError("invalid", "Say which commit and text you approve.");
  const found = await mustRow(space, id);
  const r = await c.locks.run(found.leadThreadId, () =>
    decideLocked(c, space, id, { ...o, wait: false }),
  );
  return { proposal: await c.ops.viewOf(space, r.proposal), outcome: r.outcome };
}

export async function decideLocked(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: {
    decision: ProposalDecision;
    note?: string;
    by: { userId: string };
    wait: boolean;
    /** What the owner's card showed. Another commit or text is `changed`; required to approve. */
    seen?: ProposalSeen | ((row: Proposal) => boolean);
  },
): Promise<{ proposal: Proposal; outcome: ProposalOutcome }> {
  const row = await mustRow(space, id);
  if (o.decision === "reject") {
    const now = await move(c, space, row, "rejected", {
      from: REJECTABLE,
      by: o.by.userId,
      note: o.note ?? null,
      actor: { kind: "owner", ref: o.by.userId },
      action: "proposal.reject",
    });
    if (!now)
      throw new EngineError(
        "not_open",
        "This pull request proposal is not waiting for a decision.",
      );
    await c.ops.blockAbove(space, now);
    return { proposal: now, outcome: "rejected" };
  }
  // Checked under the lead's lock, as every change of the row is: nothing can slip in between.
  const seen = o.seen;
  if (!seen) throw new EngineError("invalid", "Say which commit and text you approve.");
  if (!(typeof seen === "function" ? seen(row) : sameAsSeen(row, seen)))
    return { proposal: row, outcome: "changed" };
  return approveLocked(c, space, row, {
    userId: o.by.userId,
    ...(o.note !== undefined ? { note: o.note } : {}),
    wait: o.wait,
    retry: o.decision === "retry",
  });
}

/**
 * "Approve stack": one approval per proposal, from the bottom of `id`'s stack up to `id`, each
 * pinned to the commit and text the owner saw (`seen`, by proposal id). Stops at the first that is
 * not approved: one the owner did not see, or that moved or was rewritten since (`changed`), or
 * one refused (blocked).
 */
export async function approveStack(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { seen: ReadonlyMap<string, ProposalSeen>; by: { userId: string } },
): Promise<{ proposal: ProposalView; outcome: ProposalOutcome }[]> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const results = await c.locks.run(found.leadThreadId, async () => {
    const rows = await listProposals(space, { leadThreadId: found.leadThreadId, states: LIVE });
    const out: { proposal: Proposal; outcome: ProposalOutcome }[] = [];
    for (const row of chainTo(new Map(rows.map((r) => [r.id, r])), id)) {
      const waits =
        row.state === "proposed" ||
        row.state === "failed" ||
        (row.state === "open" && !!row.pushedSha && row.pushedSha !== row.tipSha);
      if (!waits) continue;
      const now = await mustRow(space, row.id);
      const seen = o.seen.get(row.id);
      if (!seen || !sameAsSeen(now, seen)) {
        out.push({ proposal: now, outcome: "changed" });
        break;
      }
      const r = await approveLocked(c, space, now, { userId: o.by.userId, wait: false });
      out.push(r);
      if (r.outcome === "changed") break;
    }
    return out;
  });
  const out: { proposal: ProposalView; outcome: ProposalOutcome }[] = [];
  for (const r of results)
    out.push({ proposal: await c.ops.viewOf(space, r.proposal), outcome: r.outcome });
  return out;
}

/**
 * A proposal the folder lets go out without asking (`unaskedAllowed`: its "Open pull requests
 * without asking" is on, and the caller is the owner or a run that works without asking),
 * approved by the host at once: the same `approveLocked` as the owner's approval (the pinned
 * commit and text, a stack bottom-up as "Approve stack" does it, the blocked and moved checks),
 * then the same publish (push, pull request, notes, events, audit), waited for. Only `proposed`
 * rows are approved; nothing is retried. Null when it is not allowed: the proposal waits for the
 * owner as before.
 *
 * Only `id` and the rows in `made` (the lower proposal the same `propose` call made under it) are
 * approved. A lower row made earlier that still waits for the owner (proposed by a run that asks,
 * or while the switch was off) stays theirs, with its card: `id` is approved and waits on it
 * (`waiting_parent`), and goes out once the owner's approval opens the lower one.
 */
export async function openUnasked(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { by: ProposalActor; made?: readonly string[] },
): Promise<{ proposal: ProposalView; outcome: ProposalOutcome } | null> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const r = await c.locks.run(found.leadThreadId, async () => {
    const row = await mustRow(space, id);
    mayTouch(o.by, row);
    if (!unaskedAllowed(await getWorkspace(space, row.workspaceId), o.by)) return null;
    const host = {
      actor: { kind: "system" } as AuditActor,
      detail: { unasked: true, for: c.actorOf(o.by) },
    };
    const rows = await listProposals(space, { leadThreadId: row.leadThreadId, states: LIVE });
    let outcome: ProposalOutcome = "changed";
    const ours = new Set([id, ...(o.made ?? [])]);
    for (const at of chainTo(new Map(rows.map((x) => [x.id, x])), id)) {
      if (!ours.has(at.id)) continue;
      const now = await mustRow(space, at.id);
      if (now.state !== "proposed") continue;
      // The run's own copy is held by the run: its push goes under the run's lease.
      const lease =
        o.by.kind === "agent" && o.by.threadId === now.sourceThreadId ? o.by.lease : undefined;
      const done = await approveLocked(c, space, now, {
        userId: null,
        wait: false,
        host,
        ...(lease ? { lease } : {}),
      });
      outcome = done.outcome;
      if (done.outcome === "changed") break;
    }
    return outcome;
  });
  if (r === null) return null;
  // The publish runs outside the lock; the caller hears how it ended.
  await c.tasks.idle();
  return { proposal: await c.ops.viewOf(space, await mustRow(space, id)), outcome: r };
}

/**
 * The legacy approval card of the owner's "Open a pull request" (`requestPr`), approved: the same
 * decision as `decide("approve")`, for the commit, title and description the card showed (and
 * its text version when the card has one), and waits for the publish.
 */
export async function approveFromCard(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { userId: string; tipSha: string; title: string; body: string; textVersion?: string },
): Promise<ProposalOutcome> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const r = await c.locks.run(found.leadThreadId, () =>
    decideLocked(c, space, id, {
      decision: found.state === "failed" ? "retry" : "approve",
      by: { userId: o.userId },
      wait: false,
      seen: (row) =>
        row.tipSha === o.tipSha &&
        row.title === o.title &&
        row.body === o.body &&
        (o.textVersion === undefined || proposalTextVersion(row) === o.textVersion),
    }),
  );
  await c.tasks.idle();
  return r.outcome;
}
