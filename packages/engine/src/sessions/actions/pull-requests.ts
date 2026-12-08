// Session actions that go out: pushing a branch and opening a pull request. Nothing leaves until
// the owner approves the card, and the approval is bound to the exact branch, commit and remote
// (CHAT-27). The owner's "Open a pull request" on a chat's main folder goes through its proposal
// when an extension provides pull request proposals (`SessionActionsDeps.pullRequests`).
import type { Approval, SpaceRef } from "@polvo/kernel";
import {
  appendMessage,
  getSession,
  getSpaceSettings,
  getWorkspace,
  updateSession,
  updateSessionWorkspace,
} from "@polvo/db";
import type { Workspace } from "@polvo/db";
import { stripUserInfo } from "@polvo/workspaces";
import type { CheckoutRef, CheckoutStatus, Workspaces } from "@polvo/workspaces";

import type { ApprovalView } from "../../approvals/index.js";
import { EngineError } from "../../core/errors.js";
import { asEngineError, plainReason } from "../errors.js";
import { effectiveBase } from "../folders-of.js";
import { publishBranch, remoteNameCandidates } from "../publish.js";
import { branchSlug, composePrBody, folderLeftRefusal } from "../writeup.js";
import type { Writeup } from "../writeup.js";
import type { SessionActionsCtx } from "./ctx.js";
import {
  changed,
  checksOf,
  load,
  need,
  refuseOnHelper,
  tellPublished,
  writeupOf,
} from "./ctx.js";
import type { PrBinding } from "./types.js";

/**
 * The remote name of a branch going out (decision 13). A branch pushed before keeps the name it
 * has there, so the same pull request is updated: the recorded `polvo/*` name, or its own name
 * when it was pushed before remote names existed. Otherwise `polvo/<slug>`, with `-2`, `-3`, `-4`
 * or the short commit when the remote already has that name for another commit.
 */
export async function remoteNameFor(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspace: Workspace,
  ref: CheckoutRef,
  o: { slug: string; tipSha: string; pushedBefore: boolean },
): Promise<string> {
  const recorded = await c.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
    c.d.log.debug({ err, workspaceId: workspace.id }, "could not read the recorded remote branch");
    return null;
  });
  if (recorded) return recorded;
  if (o.pushedBefore) return ref.branch;
  const candidates = remoteNameCandidates(`polvo/${o.slug}`, o.tipSha);
  const headOf = async (branch: string): Promise<string | null> => {
    const look = (auth?: Parameters<Workspaces["remoteHead"]>[0]["auth"]) =>
      c.workspaces.remoteHead({
        mirrorPath: ref.mirrorPath,
        remoteUrl: workspace.remoteUrl!,
        branch,
        ...(auth ? { auth } : {}),
      });
    return workspace.pushCredentialId
      ? c.d.credentials.withGitAuth(space, workspace.pushCredentialId, look)
      : look();
  };
  for (const name of candidates) {
    let head: string | null;
    try {
      head = await headOf(name);
    } catch (err) {
      // The remote cannot be asked now: the push itself refuses a name that is taken (no force).
      c.d.log.warn({ err }, "could not look up a remote branch name");
      return name;
    }
    if (head === null || head === o.tipSha) return name;
  }
  return candidates[candidates.length - 1]!;
}
/**
 * Asks to push the branch and (unless `pushOnly`) open a pull request. Nothing leaves until the
 * owner approves the card; the approval is bound to this branch at this commit on this remote.
 *
 * The owner's "Open a pull request" on a chat's main folder (pr-proposals design 2.3): the
 * chat's proposal is made (or updated: re-pinned to this commit) on its lead chat, and the card
 * is its approval, so the button keeps working end to end. A stacked child's proposal stacks on
 * its lead's and goes out after it. With the folder's "Open pull requests without asking" on, the
 * card is approved at once in the owner's name: no second confirmation. `pushOnly`, extra
 * folders, and an engine with no proposals registered keep the plain card, which always asks.
 */
export async function requestPr(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  o: {
    title?: string;
    body?: string;
    pushOnly?: boolean;
    by: { userId: string };
    workspaceId?: string | null;
  },
): Promise<{ approvalId: string }> {
  const { session, ref: maybe, folder } = await load(c, space, sessionId, o.workspaceId);
  refuseOnHelper(session);
  await c.d.pullRequests?.()?.refuse(space, session);
  const ref = need(maybe);
  const workspaceId = folder ? folder.workspaceId : session.workspaceId!;
  const workspace = await getWorkspace(space, workspaceId);
  if (!workspace?.remoteUrl)
    throw new EngineError("refused", "This workspace has no remote to push to.");
  // Into the branch this checkout was cut from (I7): the chat's target for it, else the folder's own.
  const baseBranch = effectiveBase(workspace, folder ? folder.baseBranch : session.baseBranch);
  if (!baseBranch) throw new EngineError("refused", "This workspace has no base branch.");
  let st: CheckoutStatus;
  try {
    st = await c.workspaces.status(ref);
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
  if (!st.clean)
    throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.", {
      files: st.stat.files.length,
    });
  if (st.appCommits === 0) throw new EngineError("refused", "There is nothing to push yet.");
  const settings = await getSpaceSettings(space);
  const remote = stripUserInfo(workspace.remoteUrl);
  const at = folder ?? session;

  const proposals = c.d.pullRequests?.() ?? null;
  if (!o.pushOnly && !folder && session.threadId && proposals) {
    const p = await proposals.propose(space, {
      sourceThreadId: session.threadId,
      sessionId: session.id,
      ...(o.title?.trim() ? { title: o.title } : {}),
      ...(o.body !== undefined ? { body: o.body } : {}),
      commitUnsaved: false,
      by: { kind: "owner", userId: o.by.userId },
    });
    const remoteBranch = p.remoteBranch ?? ref.branch;
    const binding: PrBinding = {
      kind: "pr",
      sessionId: session.id,
      workspaceId: workspace.id,
      branch: ref.branch,
      remoteBranch,
      tipSha: p.tipSha,
      remoteUrl: workspace.remoteUrl,
      base: p.baseBranch,
      title: p.title,
      body: p.body,
      proposalId: p.id,
      textVersion: p.textVersion,
    };
    const stacked = p.baseKind === "stack";
    const asked = await c.approvals.request(space, {
      origin: { kind: "session_action", sessionId: session.id, action: "pr" },
      sessionId: session.id,
      ...(session.agentId ? { agentId: session.agentId } : {}),
      action: "Open pull request",
      summary: `Push ${remoteBranch} to ${remote} and open a pull request into ${p.baseBranch}.${
        stacked ? " It goes out once the pull request under it is open." : ""
      }`,
      details: [
        { label: "Branch", value: remoteBranch },
        { label: "Remote", value: remote },
        ...(stacked ? [{ label: "Into", value: p.baseBranch }] : []),
        { label: "Commit", value: p.tipSha.slice(0, 12) },
        { label: "Commits", value: String(st.appCommits) },
        { label: "Title", value: p.title },
        ...(p.body ? [{ label: "Description", value: p.body }] : []),
      ],
      binding,
      expiresInMs: settings.chatApprovalMinutes * 60_000,
    });
    // The folder opens pull requests without asking: the owner's own click is the approval, so
    // the card is answered at once in their name and goes out the way an approved card does
    // (`executeApproved`). It stays in the chat as the record of what was sent.
    if (workspace.openPrsUnasked)
      await c.approvals.decide(space, asked.approvalId, "approve", {
        userId: o.by.userId,
        via: "app",
      });
    return asked;
  }

  // The writeup (decisions 11-15): asked before the card, so the owner approves what goes out.
  // An explicit title and body (an owner's, or a lead's for its child) win; then no run is needed.
  const title = o.title?.trim() || null;
  const recorded = await c.workspaces.remoteBranchOf(ref).catch((err: unknown) => {
    c.d.log.debug({ err, sessionId }, "could not read the recorded remote branch");
    return null;
  });
  const pushedBefore = !!at.prUrl;
  const needsText = !o.pushOnly && (!title || o.body === undefined);
  const needsName = !recorded && !pushedBefore && !title;
  let written: { writeup: Writeup; agentName: string } | null = null;
  if (needsText || needsName) {
    const files = await c.workspaces
      .branchChanges(ref)
      .then((changes) => changes.files)
      .catch((err: unknown) => {
        c.d.log.warn(
          { err, sessionId },
          "could not list the branch's files: the writeup goes without",
        );
        return [] as string[];
      });
    written = await writeupOf(c, space, session, ref, {
      kind: "pr",
      files,
      baseBranch,
    });
    // The ask changed files polvo could not put back: no card on this attempt.
    if (written.writeup.folderLeft) throw folderLeftRefusal(written.writeup.folderLeft, "pr");
  }
  const slug = (title ? branchSlug(title) : null) ?? written?.writeup.branch ?? "changes";
  const remoteBranch = await remoteNameFor(c, space, workspace, ref, {
    slug,
    tipSha: st.tipSha,
    pushedBefore,
  });
  const body =
    o.body ??
    (written
      ? composePrBody(written.writeup, {
          checks: await checksOf(c, space, session.id),
          tipSha: st.tipSha,
          chatTitle: c.redactor.redact(session.title ?? ""),
          agentName: written.agentName,
        })
      : "");
  const binding: PrBinding = {
    kind: o.pushOnly ? "push" : "pr",
    sessionId: session.id,
    workspaceId: workspace.id,
    branch: ref.branch,
    remoteBranch,
    tipSha: st.tipSha,
    remoteUrl: workspace.remoteUrl,
    base: baseBranch,
    title:
      title ||
      written?.writeup.prTitle ||
      c.redactor.redact(session.title?.trim() ?? "") ||
      remoteBranch,
    body,
  };
  return c.approvals.request(space, {
    origin: { kind: "session_action", sessionId: session.id, action: "pr" },
    sessionId: session.id,
    ...(session.agentId ? { agentId: session.agentId } : {}),
    action: o.pushOnly ? "Push branch" : "Open pull request",
    summary: o.pushOnly
      ? `Push ${remoteBranch} to ${remote}.`
      : `Push ${remoteBranch} to ${remote} and open a pull request into ${baseBranch}.`,
    details: [
      { label: "Branch", value: remoteBranch },
      { label: "Remote", value: remote },
      { label: "Commit", value: st.tipSha.slice(0, 12) },
      { label: "Commits", value: String(st.appCommits) },
      ...(o.pushOnly
        ? []
        : [
            { label: "Title", value: binding.title },
            ...(body ? [{ label: "Description", value: body }] : []),
          ]),
    ],
    binding,
    expiresInMs: settings.chatApprovalMinutes * 60_000,
  });
}

/** Runs an approved push or pull request, on the binding and nothing else. Used once per approval. */
export async function executeApproved(
  c: SessionActionsCtx,
  space: SpaceRef,
  approval: Approval | ApprovalView,
): Promise<void> {
  const b = approval.binding as PrBinding | null;
  if (!b || (b.kind !== "pr" && b.kind !== "push")) return;
  const used = await c.approvals.consume(space, approval.id, {
    tool: "session:pr",
    sessionId: b.sessionId,
  });
  if (!used) return;
  if (b.proposalId) return approvedProposal(c, space, approval, b, b.proposalId);
  const say = (text: string, card?: unknown) =>
    appendMessage(space, {
      sessionId: b.sessionId,
      author: { kind: "system" },
      text,
      ...(card ? { card } : {}),
    }).then(() => undefined);
  const by = { kind: "owner" as const, ref: approval.decidedBy ?? null };
  const outcome: { ok: boolean; prUrl: string | null; error: string | null } = {
    ok: false,
    prUrl: null,
    error: null,
  };
  try {
    const { session, ref: maybe, folder } = await load(c, space, b.sessionId, b.workspaceId);
    const ref = need(maybe);
    const workspace = await getWorkspace(space, b.workspaceId);
    if (!workspace) throw new EngineError("refused", "The workspace no longer exists.");
    // The card showed one commit on one branch going to one remote. Anything else is a new request.
    const st = await c.workspaces.status(ref);
    if (
      ref.branch !== b.branch ||
      st.tipSha !== b.tipSha ||
      !st.clean ||
      workspace.remoteUrl !== b.remoteUrl
    ) {
      outcome.error = "the branch changed after the approval";
      await say(
        "Nothing was pushed: the branch changed after you approved. Ask again to push the new state.",
      );
      return;
    }
    const out = await publishBranch(c.d, space, {
      ref,
      pushCredentialId: workspace.pushCredentialId,
      remoteUrl: b.remoteUrl,
      tipSha: b.tipSha,
      remoteBranch: b.remoteBranch ?? b.branch,
      base: b.base,
      title: b.title,
      body: b.body,
      openPr: b.kind === "pr",
    });
    const remoteBranch = out.remoteBranch;
    const prUrl = out.prUrl;
    const compare = out.compareUrl;
    outcome.ok = true;
    outcome.prUrl = prUrl;
    const link: string | null = prUrl ?? compare;
    const opened = {
      ...(prUrl ? { prUrl, changes: "pr_open" as const } : {}),
      tipSha: b.tipSha,
    };
    await (folder
      ? updateSessionWorkspace(space, session.id, folder.workspaceId, opened)
      : updateSession(space, session.id, opened));
    await say(
      prUrl
        ? `Opened a pull request for ${remoteBranch}.`
        : b.kind === "pr"
          ? `Pushed ${remoteBranch}. Open the pull request from the link.`
          : `Pushed ${remoteBranch}.`,
      link
        ? { kind: "link", title: prUrl ? b.title : `Compare ${remoteBranch}`, url: link }
        : undefined,
    );
    await c.audit.record(space, {
      actor: by,
      action: b.kind === "pr" ? "session.pr" : "session.push",
      target: b.sessionId,
      detail: { approvalId: approval.id, branch: b.branch, remoteBranch, sha: b.tipSha, prUrl },
    });
    changed(c, space, session);
  } catch (err) {
    const shown = asEngineError(err, c.redactor);
    const message = plainReason(shown, c.redactor);
    c.d.log.warn({ sessionId: b.sessionId, err: shown }, "push failed");
    outcome.ok = false;
    outcome.error = message;
    await say(`The push did not go through: ${message}`).catch((sayErr: unknown) => {
      c.d.log.warn(
        { err: sayErr, sessionId: b.sessionId },
        "could not tell the chat about its push",
      );
    });
    await c.audit.record(space, {
      actor: by,
      action: b.kind === "pr" ? "session.pr" : "session.push",
      target: b.sessionId,
      detail: { approvalId: approval.id, ok: false, error: message },
    });
  } finally {
    const session = await getSession(space, b.sessionId).catch((readErr: unknown) => {
      c.d.log.warn(
        { err: readErr, sessionId: b.sessionId },
        "could not read a pushed chat: its thread is not refreshed",
      );
      return null;
    });
    if (session?.threadId)
      c.d.events.emit("thread.changed", { spaceId: space.id, threadId: session.threadId });
    await tellPublished(c, space, {
      sessionId: b.sessionId,
      threadId: session?.threadId ?? null,
      kind: b.kind,
      ...outcome,
    });
  }
}

/** Said when a card bound to a proposal is approved and no extension provides proposals. */
const NO_PROPOSALS_ERROR = "pull request proposals are not available on this server";

/**
 * An approved card of a proposal: the owner's approval of that proposal at the card's commit.
 * The publish itself tells the chat how it went; here only what did not start is said. With no
 * proposals registered (a server that dropped them while such a card waited) nothing goes out.
 */
export async function approvedProposal(
  c: SessionActionsCtx,
  space: SpaceRef,
  approval: Approval | ApprovalView,
  b: PrBinding,
  proposalId: string,
): Promise<void> {
  const say = (text: string) =>
    appendMessage(space, { sessionId: b.sessionId, author: { kind: "system" }, text }).then(
      () => undefined,
    );
  let error: string | null = null;
  try {
    const proposals = c.d.pullRequests?.() ?? null;
    if (!proposals) {
      error = NO_PROPOSALS_ERROR;
      await say(`The push did not go through: ${error}.`).catch((sayErr: unknown) => {
        c.d.log.warn(
          { err: sayErr, sessionId: b.sessionId },
          "could not tell the chat about its push",
        );
      });
      return;
    }
    const outcome = await proposals.approveFromCard(space, proposalId, {
      userId: approval.decidedBy ?? "",
      tipSha: b.tipSha,
      title: b.title,
      body: b.body,
      ...(b.textVersion ? { textVersion: b.textVersion } : {}),
    });
    if (outcome === "changed") {
      error = "the branch or its text changed after the card was made";
      await say(
        "Nothing was pushed: the branch or the pull request's text changed after this card was made. Ask again to see and approve what would go out now.",
      );
    } else if (outcome === "waiting_parent")
      await say("Approved. It goes out once the pull request under it is open.");
    return;
  } catch (err) {
    const shown = asEngineError(err, c.redactor);
    error = plainReason(shown, c.redactor);
    c.d.log.warn({ sessionId: b.sessionId, err: shown }, "push failed");
    await say(`The push did not go through: ${error}`).catch((sayErr: unknown) => {
      c.d.log.warn(
        { err: sayErr, sessionId: b.sessionId },
        "could not tell the chat about its push",
      );
    });
  } finally {
    if (error) {
      const session = await getSession(space, b.sessionId).catch((readErr: unknown) => {
        c.d.log.warn(
          { err: readErr, sessionId: b.sessionId },
          "could not read a pushed chat: its listeners get no thread",
        );
        return null;
      });
      await tellPublished(c, space, {
        sessionId: b.sessionId,
        threadId: session?.threadId ?? null,
        kind: "pr",
        ok: false,
        prUrl: null,
        error,
      });
    }
  }
}
