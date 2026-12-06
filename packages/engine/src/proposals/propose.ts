// Pull request proposals: proposing a chat's branch (a new proposal, or an update of its live one),
// editing one, and taking one back.
import type { SpaceRef } from "@polvo/kernel";
import {
  countLiveProposals,
  createProposal,
  ensureCurrentSegment,
  getLiveProposal,
  getProposal,
  getSession,
  getWorkspace,
  isLiveProposalConflict,
  updateProposal,
} from "@polvo/db";
import type { Proposal, ProposalPatch, ProposalState, Proposer } from "@polvo/db";

import { EngineError, isEngineError } from "../core/errors.js";
import { refuseOnMergedChild } from "../orchestration/refusals.js";
import { asEngineError } from "../sessions/errors.js";
import { effectiveBase } from "../sessions/folders-of.js";
import { branchSlug, composePrBody, folderLeftRefusal } from "../sessions/writeup.js";
import type { Writeup } from "../sessions/writeup.js";
import type { ProposalCtx } from "./ctx.js";
import {
  changed,
  leadOfThread,
  mayAct,
  mayTouch,
  measure,
  move,
  mustRow,
  need,
  refused,
  statusOf,
} from "./ctx.js";
import { LOWER_LIVE, baseOfRow, folderBase, stackBase } from "./stack.js";
import { cleanBody, cleanTitle } from "./text.js";
import {
  LIVE,
  PROPOSAL_LIVE_PER_LEAD,
  PROPOSAL_LIVE_PER_SPACE,
  STALE_NOTE,
  WITHDRAWABLE,
} from "./types.js";
import type { ProposalActor, ProposalUpdate, ProposalView, ProposeInput } from "./types.js";

/**
 * The lower half of a stacked child's proposal: the lead's live proposal in the folder, or a new
 * one for the lead (its title from the lead's writeup). Null when the lead has nothing of its own
 * to send: the child then goes into the folder's base, which is the same diff. `created`: this
 * call made it, so a refusal of the child after it takes it back (`unmakeLower`).
 */
export async function lowerFor(
  c: ProposalCtx,
  space: SpaceRef,
  leadThreadId: string,
  workspaceId: string,
  by: ProposalActor,
): Promise<{ row: Proposal; created: boolean } | null> {
  const live = await getLiveProposal(space, leadThreadId, workspaceId);
  if (live)
    return LOWER_LIVE.includes(live.state as ProposalState) ? { row: live, created: false } : null;
  try {
    const row = await proposeLocked(c, space, {
      sourceThreadId: leadThreadId,
      workspaceId,
      stackOn: "none",
      by,
    });
    return { row, created: true };
  } catch (err) {
    if (isEngineError(err, "refused") && err.detail?.reason === "nothing_to_propose") return null;
    throw err;
  }
}

/**
 * A lower proposal made for a child whose own proposal was then refused (review m4): withdrawn,
 * so no lead proposal is left behind that nobody asked for. Only while it is still `proposed`.
 */
export async function unmakeLower(
  c: ProposalCtx,
  space: SpaceRef,
  lower: Proposal,
  why: unknown,
): Promise<void> {
  const row = await getProposal(space, lower.id);
  if (!row || row.state !== "proposed") return;
  await move(c, space, row, "withdrawn", {
    from: ["proposed"],
    actor: { kind: "system" },
    action: "proposal.withdraw",
    detail: {
      rollback: true,
      reason: isEngineError(why) ? (why.detail?.reason ?? why.code) : "error",
    },
  }).catch((err: unknown) =>
    c.log.warn(
      { proposalId: lower.id, err: c.redactErr(err) },
      "a lower proposal could not be taken back",
    ),
  );
}

export async function proposeLocked(
  c: ProposalCtx,
  space: SpaceRef,
  input: ProposeInput,
): Promise<Proposal> {
  const { thread, child, leadThreadId } = await leadOfThread(space, input.sourceThreadId);
  mayAct(input.by, thread, child);
  const session = input.sessionId
    ? await getSession(space, input.sessionId)
    : await ensureCurrentSegment(space, thread.id);
  if (!session || session.threadId !== thread.id)
    throw new EngineError("not_found", "That chat does not exist.");
  if (session.parentSessionId)
    throw new EngineError(
      "refused",
      "This is a helper's part of the work. Propose the pull request from the chat that asked for it.",
    );
  await refuseOnMergedChild(space, session);
  if (child?.closedAt)
    throw refused(
      "closed",
      `${child.title} is closed: its copy is gone and it does not run again.`,
    );
  if (input.workspaceId && input.workspaceId !== session.workspaceId)
    throw refused(
      "other_folder",
      "A pull request proposal is for the chat's main folder. Use that folder's own pull request button.",
    );
  const { rt, ref: maybe } = await c.session.load(space, session.id);
  const ref = need(maybe);
  const workspace = await getWorkspace(space, session.workspaceId!);
  if (!workspace?.remoteUrl) throw refused("no_remote", "This workspace has no remote to push to.");
  // The chat's target branch when the owner picked one, else the folder's (workspace composer).
  const target = effectiveBase(workspace, session.baseBranch);
  if (!target) throw new EngineError("refused", "This workspace has no base branch.");

  // Unsaved work is committed as the owner, under the run's lease when it is the agent's own copy.
  const lease =
    input.by.kind === "agent" && input.by.threadId === thread.id ? input.by.lease : undefined;
  if (input.commitUnsaved !== false) {
    try {
      await c.session.commitRef(space, rt, session, ref, {
        by: { userId: rt.owner.userId },
        ...(lease ? { lease } : {}),
      });
    } catch (err) {
      throw asEngineError(err, c.redactor);
    }
  }
  const st = await statusOf(c, ref);
  if (!st.clean)
    throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.", {
      files: st.stat.files.length,
    });
  if (st.appCommits === 0) throw refused("nothing_to_propose", "There is nothing to push yet.");

  const live = await getLiveProposal(space, thread.id, workspace.id);
  if (live && input.ifExists === "refuse")
    throw refused("exists", "This chat already has a pull request proposal. Update that one.", {
      proposalId: live.id,
    });
  if (live?.state === "publishing")
    throw new EngineError("busy", "That pull request is being published. Try again in a moment.");

  /** Refuses a new row past the limits; `extra`: rows this call makes besides this one. */
  const checkLimits = async (extra: number) => {
    const [lead, all] = [
      await countLiveProposals(space, { leadThreadId }),
      await countLiveProposals(space),
    ];
    if (lead + extra >= PROPOSAL_LIVE_PER_LEAD)
      throw refused(
        "limit",
        `This chat has ${lead} live pull request proposals, the most allowed. Withdraw one first.`,
      );
    if (all + extra >= PROPOSAL_LIVE_PER_SPACE)
      throw refused(
        "limit",
        `This space has ${all} live pull request proposals, the most allowed. Withdraw or reject some first.`,
      );
  };

  // Where it goes. An open proposal keeps its base: its pull request exists.
  let base = folderBase(target);
  let madeLower: Proposal | null = null;
  if (live?.state === "open") {
    const parent = live.parentId ? await getProposal(space, live.parentId) : null;
    base = baseOfRow(live, parent);
  } else if (child?.kind === "stacked" && input.stackOn !== "none") {
    // The child's own refusals come before a lead proposal is made for it (review m4): its CI
    // paths (measured from the folder's base, which holds the lead's commits too) and the limits
    // with the lower row counted.
    const lowerLive = await getLiveProposal(space, leadThreadId, workspace.id);
    if (!lowerLive) {
      await measure(c, space, ref, base, st.tipSha);
      if (!live) await checkLimits(1);
    }
    const lower = await lowerFor(c, space, leadThreadId, workspace.id, input.by);
    if (lower) base = stackBase(lower.row, target);
    if (lower?.created) madeLower = lower.row;
  }
  try {
    const m = await measure(c, space, ref, base, st.tipSha);

    if (!live) await checkLimits(0);

    // The text: what was given, else the writeup (asked again when the commit is new).
    const given = input.title?.trim() ? input.title : null;
    const tipMoved = !live || live.tipSha !== st.tipSha;
    const needsText = !given || input.body === undefined;
    // The text follows the commit: a new commit gets a new writeup unless text is given (an open
    // pull request's title and body are updated with its next push, S8).
    const keepText = !!live && needsText && !tipMoved;
    const pushedBefore = !!session.prUrl;
    const recorded = await c.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
      c.log.debug({ err, sessionId: session.id }, "could not read the recorded remote branch");
      return null;
    });
    const needsName = !live?.remoteBranch && !recorded && !pushedBefore && !given;
    let written: { writeup: Writeup; agentName: string } | null = null;
    if ((needsText && !keepText) || needsName)
      written = await c.session.writeupOf(space, session, ref, {
        kind: "pr",
        files: m.paths,
        baseBranch: target,
        lease,
      });
    // The ask changed files polvo could not put back. The owner's click makes no proposal on this
    // attempt. An agent's goes on: its commit was pinned above, so nothing the ask changed is in it.
    if (written?.writeup.folderLeft && input.by.kind === "owner")
      throw folderLeftRefusal(written.writeup.folderLeft, "pr");
    const rawBody =
      input.body ??
      (keepText
        ? live.body
        : written
          ? composePrBody(written.writeup, {
              checks: await c.session.checksOf(space, session.id),
              tipSha: st.tipSha,
              chatTitle: c.redactor.redact(session.title ?? ""),
              agentName: written.agentName,
            })
          : "");
    const slug = (given ? branchSlug(given) : null) ?? written?.writeup.branch ?? "changes";
    const remoteBranch =
      live?.remoteBranch ??
      (await c.session.remoteNameFor(space, workspace, ref, {
        slug,
        tipSha: st.tipSha,
        pushedBefore,
      }));
    const title =
      cleanTitle(
        given ??
          (keepText ? live.title : null) ??
          written?.writeup.prTitle ??
          session.title?.trim() ??
          "",
        c.redactor,
      ) || remoteBranch;
    const body = cleanBody(rawBody, c.redactor);
    const draft = input.draft ?? live?.draft ?? false;
    // Who wrote the text (review m5): the owner only when every part of it is theirs. A writeup,
    // a chat title and anything an agent gave are an agent's.
    // An agent's text is never the owner's, whatever it says.
    const givenBy: Proposer = input.by.kind === "agent" ? "agent" : (input.writtenBy ?? "owner");
    const titleBy: Proposer = given ? givenBy : keepText ? (live.textBy as Proposer) : "agent";
    const bodyBy: Proposer =
      input.body !== undefined ? givenBy : keepText ? (live.textBy as Proposer) : "agent";
    const textBy: Proposer =
      titleBy === "agent" || (bodyBy === "agent" && body !== "") ? "agent" : "owner";
    const actor = c.actorOf(input.by);
    const fields = {
      sessionId: session.id,
      childId: child?.id ?? null,
      parentId: base.parent?.id ?? null,
      remoteBranch,
      baseKind: base.baseKind,
      baseBranch: base.baseBranch,
      tipSha: st.tipSha,
      baseSha: m.baseSha,
      title,
      body,
      files: m.files,
      lines: m.lines,
      reasons: m.reasons,
      draft,
      textBy,
      runId: input.by.kind === "agent" ? input.by.runId : (live?.runId ?? null),
    };

    if (!live) {
      try {
        const row = await createProposal(space, {
          ...fields,
          leadThreadId,
          sourceThreadId: thread.id,
          workspaceId: workspace.id,
          branch: ref.branch,
          proposedBy: input.by.kind,
        });
        await c.record(space, actor, "proposal.propose", row, {
          baseKind: row.baseKind,
          parentId: row.parentId,
          files: row.files,
          lines: row.lines,
          reasons: row.reasons,
        });
        await changed(c, space, { proposal: row, from: null, to: "proposed", actor });
        return row;
      } catch (err) {
        // Another call made the chat's live row first: this one becomes an update of it.
        if (!isLiveProposalConflict(err)) throw err;
        return proposeLocked(c, space, input);
      }
    }

    const same =
      !tipMoved &&
      live.title === title &&
      live.body === body &&
      live.draft === draft &&
      (live.parentId ?? null) === fields.parentId &&
      live.baseBranch === fields.baseBranch;
    if (same && live.state !== "failed" && live.state !== "blocked") return live;
    if (live.state === "open") {
      // Its pull request exists: the new commit (and text) waits for the owner's approval to go.
      const row = await updateProposal(
        space,
        live.id,
        { ...fields, parentId: live.parentId, remoteBranch: live.remoteBranch },
        { states: ["open"] },
      );
      if (!row) return proposeLocked(c, space, input);
      await c.record(space, actor, "proposal.update", row, {
        unpushed: row.pushedSha !== row.tipSha,
      });
      await changed(c, space, { proposal: row, from: "open", to: "open", actor });
      return row;
    }
    const row = await move(c, space, live, "proposed", {
      from: [live.state as ProposalState],
      patch: { ...fields, error: null },
      note: tipMoved ? STALE_NOTE : null,
      actor,
      action: "proposal.update",
      detail: { previousSha: live.tipSha },
    });
    return row ?? proposeLocked(c, space, input);
  } catch (err) {
    // Anything else that refuses the child takes back the lower one it made.
    if (madeLower) await unmakeLower(c, space, madeLower, err);
    throw err;
  }
}

/**
 * Proposes the chat's branch, or updates its live proposal. Refusals (`EngineError` with
 * `detail.reason` from `PROPOSAL_REFUSALS`): `no_remote`, `nothing_to_propose`,
 * `merged_into_lead`, `ci_paths`, `limit`, `exists`, `not_allowed`, `closed`, `other_folder`;
 * also `unsaved_work` (with `commitUnsaved: false`), `busy`, `no_checkout`, `not_found`.
 */
export async function propose(
  c: ProposalCtx,
  space: SpaceRef,
  input: ProposeInput,
): Promise<ProposalView> {
  await c.ops.ready(space);
  const { leadThreadId } = await leadOfThread(space, input.sourceThreadId);
  const row = await c.locks.run(leadThreadId, () => proposeLocked(c, space, input));
  return c.ops.viewOf(space, row);
}
/**
 * Edits the text, or (`refresh`) re-reads the branch: a new tip is re-pinned and needs a fresh
 * approval. On an `open` row the change waits for the owner's approval to go out.
 */
export async function update(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: ProposalUpdate,
): Promise<ProposalView> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const row = await c.locks.run(found.leadThreadId, async () => {
    const row = await mustRow(space, id);
    mayTouch(o.by, row);
    if (!LIVE.includes(row.state as ProposalState) || row.state === "publishing")
      throw refused("not_proposed", "That pull request proposal can no longer be changed.");
    const actor = c.actorOf(o.by);
    const patch: ProposalPatch = {};
    if (o.title !== undefined) {
      const title = cleanTitle(o.title, c.redactor);
      if (!title) throw new EngineError("invalid", "The title is empty.");
      patch.title = title;
    }
    if (o.body !== undefined) patch.body = cleanBody(o.body, c.redactor);
    if (o.draft !== undefined) patch.draft = o.draft;
    // Who wrote the text now (review m5): an agent's edit makes it an agent's; the owner's makes
    // it theirs once both parts are (a body left empty counts as theirs).
    if (o.title !== undefined || o.body !== undefined) {
      const ownerAll =
        o.by.kind === "owner" &&
        (o.title !== undefined || row.textBy === "owner") &&
        (o.body !== undefined || row.textBy === "owner" || row.body === "");
      patch.textBy = ownerAll ? "owner" : "agent";
    }
    let tipMoved = false;
    if (o.refresh) {
      const pin = await c.ops.pinOf(space, row);
      if (!pin.ref) throw new EngineError("no_checkout", "This chat has no workspace folder.");
      const st = await statusOf(c, pin.ref);
      if (!st.clean)
        throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.");
      const parent = row.parentId ? await getProposal(space, row.parentId) : null;
      const m = await measure(c, space, pin.ref, baseOfRow(row, parent), st.tipSha);
      tipMoved = st.tipSha !== row.tipSha;
      Object.assign(patch, {
        tipSha: st.tipSha,
        baseSha: m.baseSha,
        files: m.files,
        lines: m.lines,
        reasons: m.reasons,
        sessionId: pin.session?.id ?? row.sessionId,
      });
    }
    const changedText =
      (patch.title !== undefined && patch.title !== row.title) ||
      (patch.body !== undefined && patch.body !== row.body) ||
      (patch.draft !== undefined && patch.draft !== row.draft);
    if (!tipMoved && !changedText && !o.refresh) return row;
    if (row.state === "open" || (row.state === "proposed" && !tipMoved)) {
      const now = await updateProposal(space, row.id, patch, { states: [row.state] });
      if (!now) throw new EngineError("not_open", "Someone else changed this proposal first.");
      await c.record(space, actor, "proposal.update", now, { previousSha: row.tipSha });
      await changed(c, space, {
        proposal: now,
        from: row.state,
        to: now.state as ProposalState,
        actor,
      });
      return now;
    }
    // Approved, failed or blocked: what the owner approved (or saw fail) changed.
    if (!tipMoved && !changedText) return row;
    const now = await move(c, space, row, row.state === "blocked" ? "blocked" : "proposed", {
      from: [row.state as ProposalState],
      patch,
      note: tipMoved ? STALE_NOTE : row.note,
      actor,
      action: "proposal.update",
      detail: { previousSha: row.tipSha },
    });
    if (!now) throw new EngineError("not_open", "Someone else changed this proposal first.");
    return now;
  });
  return c.ops.viewOf(space, row);
}

/** Whoever proposed it (or the owner) takes it back. Proposals stacked on it become `blocked`. */
export async function withdraw(
  c: ProposalCtx,
  space: SpaceRef,
  id: string,
  o: { by: ProposalActor },
): Promise<ProposalView> {
  await c.ops.ready(space);
  const found = await mustRow(space, id);
  const row = await c.locks.run(found.leadThreadId, async () => {
    const row = await mustRow(space, id);
    mayTouch(o.by, row);
    if (!WITHDRAWABLE.includes(row.state as ProposalState))
      throw refused(
        "not_proposed",
        row.state === "approved"
          ? "The owner approved it already. Ask the owner to reject it."
          : "That pull request proposal is not waiting any more.",
      );
    const now = await move(c, space, row, "withdrawn", {
      from: WITHDRAWABLE,
      actor: c.actorOf(o.by),
      action: "proposal.withdraw",
    });
    if (!now) throw refused("not_proposed", "Someone else decided this proposal first.");
    await c.ops.blockAbove(space, now);
    return now;
  });
  return c.ops.viewOf(space, row);
}
