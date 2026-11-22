// Pull request proposals (pr-proposals design 2.3, 2.4): "this chat's branch, at this commit,
// should become a pull request into this base". The agent proposes (a tool, S6) or the owner (the
// chat's button); a proposal shows on the lead chat, and nothing leaves the machine until the owner
// approves it. Approval holds for the pinned commit only: a moved tip is re-pinned and waits for a
// fresh approval. A stacked child's proposal sits on its lead's (`stack.ts`) and publishes after it.
//
// Every change of one lead chat's proposals runs inside `locks` of that lead chat; publishing runs
// outside it (it talks to the remote) and moves rows only by compare-and-set on the state.
//
// An owner's approval names what the owner looked at: the commit (`tipSha`) and the text's version
// (`textVersion`, a hash of title, body and draft). A row that moved or was rewritten since is
// answered `changed` inside the lock, before anything moves, so an agent's late refresh or edit is
// never sent under an approval the owner gave to something else.
import { createHash } from "node:crypto";

import type { Disposable, EventBus, Logger, SpaceRef } from "@polvo/kernel";
import {
  PROPOSAL_LIVE_UQ,
  appendMessage,
  countLiveProposals,
  createProposal,
  ensureCurrentSegment,
  getAgent,
  getChildByThread,
  getLiveProposal,
  getProposal,
  getSession,
  getSpaceSettings,
  getThread,
  getWorkspace,
  isUniqueViolation,
  listProposals,
  setProposalState,
  updateProposal,
  updateSession,
} from "@polvo/db";
import type {
  Child,
  Proposal,
  ProposalPatch,
  ProposalState,
  Proposer,
  Session,
  SessionWorkspace,
  TenantDb,
  Thread,
  Workspace,
} from "@polvo/db";
import { KeyedMutex, ciConfigPaths } from "@polvo/workspaces";
import type {
  CheckoutRef,
  CheckoutStatus,
  FileStat,
  GitAuth,
  Release,
  Workspaces,
} from "@polvo/workspaces";

import type { EngineAudit } from "../audit/index.js";
import { inSpace } from "../core/context.js";
import type { SpaceRuntime } from "../core/context.js";
import { EngineError, isEngineError } from "../core/errors.js";
import { Tasks } from "../core/util.js";
import { mergeReasons } from "../orchestration/limits.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import { asEngineError, shortReason } from "../sessions/actions.js";
import type { PublishedInfo } from "../sessions/actions.js";
import { branchSlug, composePrBody, defuse, stripControl } from "../sessions/writeup.js";
import type { ChecksNote, Writeup } from "../sessions/writeup.js";
import { publishBranch } from "./publish.js";
import {
  BLOCKABLE,
  LOWER_LIVE,
  baseOfRow,
  chainTo,
  folderBase,
  lowerUnpushed,
  lowerWontLand,
  parentReady,
  stackBase,
  stackOrder,
} from "./stack.js";
import type { ResolvedBase } from "./stack.js";

// --- constants (the same values as `packages/shared/src/proposals.ts`) ----------------------------

/** Title: one line, at most this many characters. */
export const PROPOSAL_TITLE_MAX = 120;
/** Body: at most this many characters. */
export const PROPOSAL_BODY_MAX = 20_000;
/** Live proposals one lead chat may have. */
export const PROPOSAL_LIVE_PER_LEAD = 10;
/** Live proposals one space may have. */
export const PROPOSAL_LIVE_PER_SPACE = 50;

const LIVE: readonly ProposalState[] = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "blocked",
  "failed",
];
const ALL: readonly ProposalState[] = [
  ...LIVE,
  "merged",
  "closed",
  "rejected",
  "withdrawn",
];
/** What the owner may reject, and what whoever proposed it may withdraw. */
const REJECTABLE: readonly ProposalState[] = ["proposed", "approved", "failed", "blocked"];
const WITHDRAWABLE: readonly ProposalState[] = ["proposed", "failed", "blocked"];
/** What moves onto the next base down when the proposal under it merged. */
const RETARGETABLE: readonly ProposalState[] = ["open", "proposed", "approved", "failed"];

/**
 * `EngineError.detail.reason` of a refused proposal call. The agent tools (S6) turn them into tool
 * refusals with the same codes.
 */
export const PROPOSAL_REFUSALS = [
  /** The folder has no remote to push to. */
  "no_remote",
  /** No commits past the base. */
  "nothing_to_propose",
  /** A stacked child its lead merged: its work goes out with the lead's pull request. */
  "merged_into_lead",
  /** The branch changes CI configuration, which is never pushed. */
  "ci_paths",
  /** As many live proposals as a lead chat or the space may have. */
  "limit",
  /** The chat already has a live proposal (`ifExists: "refuse"`): update that one. */
  "exists",
  /** This caller may not propose for (or act on) that chat. */
  "not_allowed",
  /** Withdraw or decide on a proposal in another state. */
  "not_proposed",
  /** The proposal under it will not land: reject it, or propose again on the folder's base. */
  "blocked",
  /** The child is closed: its copy is gone. */
  "closed",
  /** v1 proposes the chat's main folder only. */
  "other_folder",
] as const;
export type ProposalRefusal = (typeof PROPOSAL_REFUSALS)[number];

const refused = (reason: ProposalRefusal, message: string, detail: Record<string, unknown> = {}) =>
  new EngineError(reason === "exists" || reason === "blocked" ? "conflict" : "refused", message, {
    reason,
    ...detail,
  });

export const STALE_NOTE = "The branch changed after it was proposed. Approve the new commit.";
/**
 * Re-review N1: what it sits on moved after the approval (its lower one was reset, amended or
 * rebased), so the push would carry commits the owner never saw in it. Nothing went out.
 */
export const BASE_MOVED_NOTE =
  "What this sits on changed after it was approved, so it would carry other commits now. Nothing was pushed: look at its changes again and approve.";
/** An approval refused because the chat's folder has unsaved changes (they could not go out). */
export const UNSAVED_NOTE =
  "The folder has unsaved changes. Keep or discard them first, then approve again.";
/**
 * The pull request under it merged as a squash or a rebase: this branch still holds the lower
 * one's original commits, so its pull request lists them too until the chat is synced with its new
 * base (design 2.5: v1 says so; it never rewrites the branch).
 */
export const NEEDS_SYNC_NOTE =
  "The pull request under it was squashed or rebased when it merged, so this one still lists those commits. Fetch and sync this chat, then approve the update.";
/** The pull request under it merged, and how could not be read: look before approving again. */
export const MERGED_UNKNOWN_NOTE =
  "The pull request under it merged, and Polvo could not read how. If it was squashed or rebased, this one still lists those commits: fetch and sync this chat, then approve it again.";
/**
 * Commits landed on its branch on GitHub after the last push (github-autofix design 2.2: a fix
 * Polvo landed on it, or a fix pull request merged into it). The chat's branch does not hold them,
 * so its next update would be refused as not a fast-forward: sync it with GitHub first.
 */
export const REMOTE_MOVED_NOTE =
  "New commits landed on its branch on GitHub (a fix merged into it). Sync with GitHub so this chat has them, then the next update goes out on top of them.";
const BLOCKED_NOTE = "The pull request under it will not land.";
const INTERRUPTED = "A restart interrupted the push. Retry it.";

// --- types --------------------------------------------------------------------------------------

/** Who acts. An agent acts from its run: its chat, and the run's lease of that chat's copy. */
export type ProposalActor =
  | { kind: "owner"; userId: string }
  | {
      kind: "agent";
      runId: string;
      /** The run's chat. */
      threadId: string;
      agentId: string;
      /** The run's lease of its own copy: unsaved work there is committed under it. */
      lease?: Release;
    };

export interface ProposeInput {
  /** The chat whose branch goes out. */
  sourceThreadId: string;
  /** v1: the chat's main folder only; another folder is refused (`other_folder`). */
  workspaceId?: string | null;
  /** The segment to read. Absent: the chat's current one. */
  sessionId?: string;
  title?: string;
  body?: string;
  draft?: boolean;
  /** `auto` (default): an open stacked child stacks on its lead's proposal. `none`: the folder base. */
  stackOn?: "auto" | "none";
  /** `update` (default): the chat's live proposal is updated. `refuse`: answers `exists`. */
  ifExists?: "update" | "refuse";
  /** False: unsaved work is refused (`unsaved_work`) instead of committed as the owner. */
  commitUnsaved?: boolean;
  /**
   * Who wrote the `title` and `body` given, when not `by` (the owner's merge button passes the
   * child's title, its task and its report: an agent's words). Labels the card (`textBy`).
   */
  writtenBy?: Proposer;
  by: ProposalActor;
}

export interface ProposalUpdate {
  title?: string;
  body?: string;
  draft?: boolean;
  /** Re-read the branch tip and the numbers. */
  refresh?: true;
  by: ProposalActor;
}

export type ProposalDecision = "approve" | "reject" | "retry";
export type ProposalOutcome = "publishing" | "waiting_parent" | "changed" | "rejected";

/** What the owner's card showed: the commit and the text's version. An approval holds for these. */
export interface ProposalSeen {
  tipSha: string;
  textVersion: string;
}

/**
 * The version of a proposal's text: title, body and draft, hashed. Any edit changes it, so an
 * approval of one text is `changed` for another.
 */
export function proposalTextVersion(p: { title: string; body: string; draft: boolean }): string {
  return createHash("sha256")
    .update(JSON.stringify([p.title, p.body, p.draft]))
    .digest("hex")
    .slice(0, 16);
}

/** The row is still what the owner saw. */
const sameAsSeen = (row: Proposal, seen: ProposalSeen): boolean =>
  row.tipSha === seen.tipSha && proposalTextVersion(row) === seen.textVersion;

/** The fields of the shared `ProposalDto`, with `Date` where the DTO has an ISO string. */
export interface ProposalView {
  id: string;
  leadThreadId: string;
  source: { threadId: string; title: string; agentId: string | null; agentName: string | null };
  childId: string | null;
  parentId: string | null;
  workspaceId: string;
  workspaceName: string | null;
  branch: string;
  remoteBranch: string | null;
  baseKind: "folder" | "stack";
  baseBranch: string;
  tipSha: string;
  baseSha: string;
  title: string;
  body: string;
  /** `proposalTextVersion` of title, body and draft: an approval sends it back. */
  textVersion: string;
  files: number;
  lines: number;
  reasons: string[];
  draft: boolean;
  state: ProposalState;
  proposedBy: "agent" | "owner";
  /** Who wrote the title and body: `agent` when any of it is an agent's ("Unverified"). */
  textBy: "agent" | "owner";
  /** `open` with commits not pushed yet: sending them needs the owner's approval. */
  unpushed: boolean;
  /** `open`, and its branch on GitHub has commits this chat does not: "Sync with GitHub". */
  remoteAhead: boolean;
  prUrl: string | null;
  prNumber: number | null;
  error: string | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
  decidedAt: Date | null;
}

/** What a proposal changes, as pinned: `baseSha..tipSha`, a patch per file (null when hidden or cut). */
export interface ProposalDiff {
  stat: { files: FileStat[]; ins: number; del: number };
  patches: { path: string; patch: string | null; hidden: boolean; truncated: boolean }[];
  truncated: boolean;
}

/** One state change, for listeners (orchestration's independent children, S8, notifications). */
export interface ProposalChange {
  proposal: Proposal;
  /** Null for a new row. */
  from: ProposalState | null;
  to: ProposalState;
  actor: AuditActor;
}

type AuditActor = { kind: "owner" | "agent" | "system"; ref?: string | null };

/** What the service needs from the session actions (they create it). */
export interface ProposalSessionOps {
  load(
    space: SpaceRef,
    sessionId: string,
    workspaceId?: string | null,
  ): Promise<{
    rt: SpaceRuntime;
    session: Session;
    ref: CheckoutRef | null;
    folder: SessionWorkspace | null;
  }>;
  commitRef(
    space: SpaceRef,
    rt: SpaceRuntime,
    session: Session,
    ref: CheckoutRef,
    o: { by: { userId: string }; lease?: Release },
  ): Promise<{ sha: string | null }>;
  writeupOf(
    space: SpaceRef,
    session: Session,
    ref: CheckoutRef,
    o: { kind: "pr"; files: string[]; baseBranch: string | null; lease?: Release | undefined },
  ): Promise<{ writeup: Writeup; agentName: string }>;
  checksOf(space: SpaceRef, sessionId: string): Promise<ChecksNote | null>;
  remoteNameFor(
    space: SpaceRef,
    workspace: Workspace,
    ref: CheckoutRef,
    o: { slug: string; tipSha: string; pushedBefore: boolean },
  ): Promise<string>;
  /** Throws `merged_into_lead` for a stacked child its lead merged. */
  refuseOnMergedChild(space: SpaceRef, session: Session): Promise<void>;
  /**
   * `base..tip` of a folder's mirror, patches redacted (the checkout's `.env` values too, when
   * `checkoutPath` is given) and size-capped: a proposal's "View changes".
   */
  rangeDiff(
    space: SpaceRef,
    o: { workspaceId: string; base: string; tip: string; checkoutPath: string | null },
  ): Promise<ProposalDiff>;
  tellPublished(space: SpaceRef, info: PublishedInfo): Promise<void>;
}

export interface ProposalDeps {
  workspaces: Workspaces;
  credentials: CredentialStore;
  audit: EngineAudit;
  redactor: SecretRedactor;
  events: EventBus;
  log: Logger;
  session: ProposalSessionOps;
}

// --- text ---------------------------------------------------------------------------------------

/**
 * Model or owner text made safe before it is stored (design 5): control and invisible characters
 * removed first, so a secret split by a zero-width character is whole when the redactor reads it;
 * secrets redacted; mentions, closing keywords, credit trailers, HTML and links made inert
 * (`defuse`); then capped. Every cleaning pass redacts again, after `defuse` and after a cut, so
 * nothing they join back together leaves unredacted, and a code span a cut breaks cannot turn a
 * mention back on.
 */
function capped(text: string, max: number, clean: (s: string) => string): string {
  let out = clean(text);
  let room = max;
  while (out.length > max && room > 1) {
    room -= Math.max(1, out.length - max);
    out = clean(`${out.slice(0, Math.max(0, room - 1))}…`);
  }
  return out.length > max ? out.slice(0, max) : out;
}

export function cleanTitle(raw: string, redactor: Pick<SecretRedactor, "redact">): string {
  return capped(redactor.redact(stripControl(raw)), PROPOSAL_TITLE_MAX, (s) =>
    redactor.redact(defuse(stripControl(s), { plain: true }).replace(/\s+/g, " ").trim()),
  );
}

export function cleanBody(raw: string, redactor: Pick<SecretRedactor, "redact">): string {
  return capped(redactor.redact(stripControl(raw, true)), PROPOSAL_BODY_MAX, (s) =>
    redactor.redact(defuse(stripControl(s, true))),
  );
}

// --- the service --------------------------------------------------------------------------------

export function createProposals(d: ProposalDeps) {
  const { workspaces, redactor, audit, log } = d;
  const ops = d.session;
  /** Keyed by the lead chat's id. */
  const locks = new KeyedMutex();
  const tasks = new Tasks();
  /** Proposals this process is publishing now: recovery leaves them alone. */
  const inFlight = new Set<string>();
  /** space id → its recovery, run once on first use. */
  const recovered = new Map<string, Promise<void>>();
  const listeners = new Set<(space: SpaceRef, change: ProposalChange) => void | Promise<void>>();

  const db = <T>(space: SpaceRef, fn: (t: TenantDb) => Promise<T>) => inSpace(space, fn);
  const redactErr = (err: unknown) => redactor.redactError(asEngineError(err, redactor));
  const actorOf = (by: ProposalActor): AuditActor =>
    by.kind === "owner" ? { kind: "owner", ref: by.userId } : { kind: "agent", ref: by.agentId };

  /** Called after every state change, new rows included. A throw is logged. */
  function onChanged(
    fn: (space: SpaceRef, change: ProposalChange) => void | Promise<void>,
  ): Disposable {
    listeners.add(fn);
    return { dispose: () => void listeners.delete(fn) };
  }

  /**
   * After a change: the lead chat (where the stack shows) and the source chat are told, then the
   * listeners. The audit row is written by the caller, with what it decided.
   */
  async function changed(space: SpaceRef, change: ProposalChange): Promise<void> {
    const p = change.proposal;
    d.events.emit("thread.changed", { spaceId: space.id, threadId: p.leadThreadId });
    if (p.sourceThreadId !== p.leadThreadId)
      d.events.emit("thread.changed", { spaceId: space.id, threadId: p.sourceThreadId });
    for (const fn of [...listeners]) {
      try {
        await fn(space, change);
      } catch (err) {
        log.error({ err: redactor.redactError(err) }, "a proposal listener failed");
      }
    }
  }

  async function record(
    space: SpaceRef,
    actor: AuditActor,
    action: string,
    p: Proposal,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await audit.record(space, {
      actor,
      action,
      target: p.id,
      detail: {
        leadThreadId: p.leadThreadId,
        sourceThreadId: p.sourceThreadId,
        state: p.state,
        branch: p.branch,
        remoteBranch: p.remoteBranch,
        base: p.baseBranch,
        sha: p.tipSha,
        ...detail,
      },
    });
  }

  /** Moves a row, then audits and tells. Null when someone else moved it first. */
  async function move(
    space: SpaceRef,
    row: Proposal,
    to: ProposalState,
    o: {
      from: readonly ProposalState[];
      patch?: ProposalPatch;
      note?: string | null;
      by?: string | null;
      actor: AuditActor;
      action: string;
      detail?: Record<string, unknown>;
    },
  ): Promise<Proposal | null> {
    const moved = await db(space, (t) =>
      setProposalState(t, row.id, to, {
        from: o.from,
        ...(o.patch ? { patch: o.patch } : {}),
        ...(o.note !== undefined ? { note: o.note } : {}),
        ...(o.by !== undefined ? { by: o.by } : {}),
      }),
    );
    if (!moved) return null;
    await record(space, o.actor, o.action, moved, o.detail);
    await changed(space, { proposal: moved, from: row.state as ProposalState, to, actor: o.actor });
    return moved;
  }

  // --- views ------------------------------------------------------------------------------------

  async function viewsOf(space: SpaceRef, rows: Proposal[]): Promise<ProposalView[]> {
    if (rows.length === 0) return [];
    return db(space, async (t) => {
      const threads = new Map<string, Thread | null>();
      const agents = new Map<string, string | null>();
      const folders = new Map<string, string | null>();
      const out: ProposalView[] = [];
      for (const r of rows) {
        if (!threads.has(r.sourceThreadId))
          threads.set(r.sourceThreadId, await getThread(t, r.sourceThreadId));
        const thread = threads.get(r.sourceThreadId) ?? null;
        const agentId = thread?.agentId ?? null;
        if (agentId && !agents.has(agentId))
          agents.set(agentId, (await getAgent(t, agentId))?.name ?? null);
        if (!folders.has(r.workspaceId))
          folders.set(r.workspaceId, (await getWorkspace(t, r.workspaceId))?.name ?? null);
        const agentName = agentId ? (agents.get(agentId) ?? null) : null;
        out.push(viewOfRow(r, thread, agentName, folders.get(r.workspaceId) ?? null));
      }
      return out;
    });
  }

  async function viewOf(space: SpaceRef, row: Proposal): Promise<ProposalView> {
    return (await viewsOf(space, [row]))[0]!;
  }

  // --- reading the source ---------------------------------------------------------------------

  /** The lead chat a chat's proposals show on: its lead when it is a child, else itself. */
  async function leadOfThread(space: SpaceRef, threadId: string) {
    return db(space, async (t) => {
      const thread = await getThread(t, threadId);
      if (!thread) throw new EngineError("not_found", "That chat does not exist.");
      const child = await getChildByThread(t, threadId);
      return { thread, child, leadThreadId: child?.parentThreadId ?? thread.id };
    });
  }

  /**
   * Who may propose (owner decision): the owner for any chat; an agent for its own chat when that
   * is not a child (a lead or a root chat), and a lead for its own children.
   */
  function mayAct(by: ProposalActor, thread: Thread, child: Child | null): void {
    if (by.kind === "owner") return;
    const own = by.threadId === thread.id && !child;
    const lead = child !== null && child.parentThreadId === by.threadId;
    if (!own && !lead)
      throw refused(
        "not_allowed",
        child
          ? "A child's pull request is proposed by its lead, or by the owner in its chat."
          : "You can propose a pull request only for your own chat.",
      );
  }

  function need(ref: CheckoutRef | null): CheckoutRef {
    if (!ref) throw new EngineError("no_checkout", "This chat has no workspace folder.");
    return ref;
  }

  async function statusOf(ref: CheckoutRef): Promise<CheckoutStatus> {
    try {
      return await workspaces.status(ref);
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  /** Files, lines and warnings of the branch at `tipSha` against `base`; refuses CI changes. */
  async function measure(space: SpaceRef, ref: CheckoutRef, base: ResolvedBase, tipSha: string) {
    let m: Awaited<ReturnType<Workspaces["rangeStat"]>>;
    try {
      m = await workspaces.rangeStat({ mirrorPath: ref.mirrorPath, base: base.guardBase, tip: tipSha });
    } catch (err) {
      throw asEngineError(err, redactor);
    }
    const ci = ciConfigPaths(m.stat.paths);
    if (ci.length > 0)
      throw refused(
        "ci_paths",
        `This branch changes CI configuration (${ci.slice(0, 5).join(", ")}), which is never pushed. Take those changes out first.`,
        { paths: ci.slice(0, 20) },
      );
    const settings = await db(space, (t) => getSpaceSettings(t));
    const reasons = mergeReasons(m.stat, {
      maxLines: settings.mergeMaxLines,
      maxFiles: settings.mergeMaxFiles,
    });
    return {
      baseSha: m.baseSha,
      paths: m.stat.paths,
      files: m.stat.files,
      lines: m.stat.additions + m.stat.deletions,
      reasons: [...reasons] as string[],
    };
  }

  // --- propose ----------------------------------------------------------------------------------

  /**
   * The lower half of a stacked child's proposal: the lead's live proposal in the folder, or a new
   * one for the lead (its title from the lead's writeup). Null when the lead has nothing of its own
   * to send: the child then goes into the folder's base, which is the same diff. `created`: this
   * call made it, so a refusal of the child after it takes it back (`unmakeLower`).
   */
  async function lowerFor(
    space: SpaceRef,
    leadThreadId: string,
    workspaceId: string,
    by: ProposalActor,
  ): Promise<{ row: Proposal; created: boolean } | null> {
    const live = await db(space, (t) => getLiveProposal(t, leadThreadId, workspaceId));
    if (live) return LOWER_LIVE.includes(live.state as ProposalState) ? { row: live, created: false } : null;
    try {
      const row = await proposeLocked(space, {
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
  async function unmakeLower(space: SpaceRef, lower: Proposal, why: unknown): Promise<void> {
    const row = await db(space, (t) => getProposal(t, lower.id));
    if (!row || row.state !== "proposed") return;
    await move(space, row, "withdrawn", {
      from: ["proposed"],
      actor: { kind: "system" },
      action: "proposal.withdraw",
      detail: { rollback: true, reason: isEngineError(why) ? (why.detail?.reason ?? why.code) : "error" },
    }).catch((err: unknown) =>
      log.warn({ proposalId: lower.id, err: redactErr(err) }, "a lower proposal could not be taken back"),
    );
  }

  async function proposeLocked(space: SpaceRef, input: ProposeInput): Promise<Proposal> {
    const { thread, child, leadThreadId } = await leadOfThread(space, input.sourceThreadId);
    mayAct(input.by, thread, child);
    const session = await db(space, async (t) =>
      input.sessionId ? await getSession(t, input.sessionId) : await ensureCurrentSegment(t, thread.id),
    );
    if (!session || session.threadId !== thread.id)
      throw new EngineError("not_found", "That chat does not exist.");
    if (session.parentSessionId)
      throw new EngineError(
        "refused",
        "This is a helper's part of the work. Propose the pull request from the chat that asked for it.",
      );
    await ops.refuseOnMergedChild(space, session);
    if (child?.closedAt)
      throw refused("closed", `${child.title} is closed: its copy is gone and it does not run again.`);
    if (input.workspaceId && input.workspaceId !== session.workspaceId)
      throw refused(
        "other_folder",
        "A pull request proposal is for the chat's main folder. Use that folder's own pull request button.",
      );
    const { rt, ref: maybe } = await ops.load(space, session.id);
    const ref = need(maybe);
    const workspace = await db(space, (t) => getWorkspace(t, session.workspaceId!));
    if (!workspace?.remoteUrl)
      throw refused("no_remote", "This workspace has no remote to push to.");
    if (!workspace.baseBranch)
      throw new EngineError("refused", "This workspace has no base branch.");

    // Unsaved work is committed as the owner, under the run's lease when it is the agent's own copy.
    const lease =
      input.by.kind === "agent" && input.by.threadId === thread.id ? input.by.lease : undefined;
    if (input.commitUnsaved !== false) {
      try {
        await ops.commitRef(space, rt, session, ref, {
          by: { userId: rt.owner.userId },
          ...(lease ? { lease } : {}),
        });
      } catch (err) {
        throw asEngineError(err, redactor);
      }
    }
    const st = await statusOf(ref);
    if (!st.clean)
      throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.", {
        files: st.stat.files.length,
      });
    if (st.appCommits === 0)
      throw refused("nothing_to_propose", "There is nothing to push yet.");

    const live = await db(space, (t) => getLiveProposal(t, thread.id, workspace.id));
    if (live && input.ifExists === "refuse")
      throw refused("exists", "This chat already has a pull request proposal. Update that one.", {
        proposalId: live.id,
      });
    if (live?.state === "publishing")
      throw new EngineError("busy", "That pull request is being published. Try again in a moment.");

    /** Refuses a new row past the limits; `extra`: rows this call makes besides this one. */
    const checkLimits = async (extra: number) => {
      const [lead, all] = await db(space, async (t) => [
        await countLiveProposals(t, { leadThreadId }),
        await countLiveProposals(t),
      ]);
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
    let base = folderBase(workspace.baseBranch);
    let madeLower: Proposal | null = null;
    if (live?.state === "open") {
      const parent = live.parentId ? await db(space, (t) => getProposal(t, live.parentId!)) : null;
      base = baseOfRow(live, parent);
    } else if (child?.kind === "stacked" && input.stackOn !== "none") {
      // The child's own refusals come before a lead proposal is made for it (review m4): its CI
      // paths (measured from the folder's base, which holds the lead's commits too) and the limits
      // with the lower row counted.
      const lowerLive = await db(space, (t) => getLiveProposal(t, leadThreadId, workspace.id));
      if (!lowerLive) {
        await measure(space, ref, base, st.tipSha);
        if (!live) await checkLimits(1);
      }
      const lower = await lowerFor(space, leadThreadId, workspace.id, input.by);
      if (lower) base = stackBase(lower.row, workspace.baseBranch);
      if (lower?.created) madeLower = lower.row;
    }
    try {
      const m = await measure(space, ref, base, st.tipSha);

      if (!live) await checkLimits(0);

      // The text: what was given, else the writeup (asked again when the commit is new).
      const given = input.title?.trim() ? input.title : null;
      const tipMoved = !live || live.tipSha !== st.tipSha;
      const needsText = !given || input.body === undefined;
      // The text follows the commit: a new commit gets a new writeup unless text is given (an open
      // pull request's title and body are updated with its next push, S8).
      const keepText = !!live && needsText && !tipMoved;
      const pushedBefore = !!session.prUrl;
      const recorded = await workspaces.remoteBranchOf(ref).catch(() => null);
      const needsName = !live?.remoteBranch && !recorded && !pushedBefore && !given;
      let written: { writeup: Writeup; agentName: string } | null = null;
      if ((needsText && !keepText) || needsName)
        written = await ops.writeupOf(space, session, ref, {
          kind: "pr",
          files: m.paths,
          baseBranch: workspace.baseBranch,
          lease,
        });
      const rawBody =
        input.body ??
        (keepText
          ? live.body
          : written
            ? composePrBody(written.writeup, {
                checks: await ops.checksOf(space, session.id),
                tipSha: st.tipSha,
                chatTitle: redactor.redact(session.title ?? ""),
                agentName: written.agentName,
              })
            : "");
      const slug = (given ? branchSlug(given) : null) ?? written?.writeup.branch ?? "changes";
      const remoteBranch =
        live?.remoteBranch ??
        (await ops.remoteNameFor(space, workspace, ref, { slug, tipSha: st.tipSha, pushedBefore }));
      const title =
        cleanTitle(
          given ??
            (keepText ? live.title : null) ??
            written?.writeup.prTitle ??
            session.title?.trim() ??
            "",
          redactor,
        ) || remoteBranch;
      const body = cleanBody(rawBody, redactor);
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
      const actor = actorOf(input.by);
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
          const row = await db(space, (t) =>
            createProposal(t, {
              ...fields,
              leadThreadId,
              sourceThreadId: thread.id,
              workspaceId: workspace.id,
              branch: ref.branch,
              proposedBy: input.by.kind,
            }),
          );
          await record(space, actor, "proposal.propose", row, {
            baseKind: row.baseKind,
            parentId: row.parentId,
            files: row.files,
            lines: row.lines,
            reasons: row.reasons,
          });
          await changed(space, { proposal: row, from: null, to: "proposed", actor });
          return row;
        } catch (err) {
          // Another call made the chat's live row first: this one becomes an update of it.
          if (!isUniqueViolation(err, PROPOSAL_LIVE_UQ)) throw err;
          return proposeLocked(space, input);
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
        const row = await db(space, (t) =>
          updateProposal(t, live.id, { ...fields, parentId: live.parentId, remoteBranch: live.remoteBranch }, { states: ["open"] }),
        );
        if (!row) return proposeLocked(space, input);
        await record(space, actor, "proposal.update", row, { unpushed: row.pushedSha !== row.tipSha });
        await changed(space, { proposal: row, from: "open", to: "open", actor });
        return row;
      }
      const row = await move(space, live, "proposed", {
        from: [live.state as ProposalState],
        patch: { ...fields, error: null },
        note: tipMoved ? STALE_NOTE : null,
        actor,
        action: "proposal.update",
        detail: { previousSha: live.tipSha },
      });
      return row ?? proposeLocked(space, input);
    } catch (err) {
      // Anything else that refuses the child takes back the lower one it made.
      if (madeLower) await unmakeLower(space, madeLower, err);
      throw err;
    }
  }

  /**
   * Proposes the chat's branch, or updates its live proposal. Refusals (`EngineError` with
   * `detail.reason` from `PROPOSAL_REFUSALS`): `no_remote`, `nothing_to_propose`,
   * `merged_into_lead`, `ci_paths`, `limit`, `exists`, `not_allowed`, `closed`, `other_folder`;
   * also `unsaved_work` (with `commitUnsaved: false`), `busy`, `no_checkout`, `not_found`.
   */
  async function propose(space: SpaceRef, input: ProposeInput): Promise<ProposalView> {
    await ready(space);
    const { leadThreadId } = await leadOfThread(space, input.sourceThreadId);
    const row = await locks.run(leadThreadId, () => proposeLocked(space, input));
    return viewOf(space, row);
  }

  // --- update, withdraw -------------------------------------------------------------------------

  async function mustRow(space: SpaceRef, id: string): Promise<Proposal> {
    const row = await db(space, (t) => getProposal(t, id));
    if (!row) throw new EngineError("not_found", "That pull request proposal does not exist.");
    return row;
  }

  /** An agent may act on its own chat's proposals, and a lead on its stack. */
  function mayTouch(by: ProposalActor, row: Proposal): void {
    if (by.kind === "owner") return;
    if (by.threadId !== row.sourceThreadId && by.threadId !== row.leadThreadId)
      throw refused("not_allowed", "That pull request proposal is not yours.");
  }

  /**
   * Edits the text, or (`refresh`) re-reads the branch: a new tip is re-pinned and needs a fresh
   * approval. On an `open` row the change waits for the owner's approval to go out.
   */
  async function update(space: SpaceRef, id: string, o: ProposalUpdate): Promise<ProposalView> {
    await ready(space);
    const found = await mustRow(space, id);
    const row = await locks.run(found.leadThreadId, async () => {
      const row = await mustRow(space, id);
      mayTouch(o.by, row);
      if (!LIVE.includes(row.state as ProposalState) || row.state === "publishing")
        throw refused("not_proposed", "That pull request proposal can no longer be changed.");
      const actor = actorOf(o.by);
      const patch: ProposalPatch = {};
      if (o.title !== undefined) {
        const title = cleanTitle(o.title, redactor);
        if (!title) throw new EngineError("invalid", "The title is empty.");
        patch.title = title;
      }
      if (o.body !== undefined) patch.body = cleanBody(o.body, redactor);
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
        const pin = await pinOf(space, row);
        if (!pin.ref) throw new EngineError("no_checkout", "This chat has no workspace folder.");
        const st = await statusOf(pin.ref);
        if (!st.clean)
          throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.");
        const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
        const m = await measure(space, pin.ref, baseOfRow(row, parent), st.tipSha);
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
        const now = await db(space, (t) => updateProposal(t, row.id, patch, { states: [row.state as ProposalState] }));
        if (!now) throw new EngineError("not_open", "Someone else changed this proposal first.");
        await record(space, actor, "proposal.update", now, { previousSha: row.tipSha });
        await changed(space, { proposal: now, from: row.state, to: now.state as ProposalState, actor });
        return now;
      }
      // Approved, failed or blocked: what the owner approved (or saw fail) changed.
      if (!tipMoved && !changedText) return row;
      const now = await move(space, row, row.state === "blocked" ? "blocked" : "proposed", {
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
    return viewOf(space, row);
  }

  /** Whoever proposed it (or the owner) takes it back. Proposals stacked on it become `blocked`. */
  async function withdraw(
    space: SpaceRef,
    id: string,
    o: { by: ProposalActor },
  ): Promise<ProposalView> {
    await ready(space);
    const found = await mustRow(space, id);
    const row = await locks.run(found.leadThreadId, async () => {
      const row = await mustRow(space, id);
      mayTouch(o.by, row);
      if (!WITHDRAWABLE.includes(row.state as ProposalState))
        throw refused(
          "not_proposed",
          row.state === "approved"
            ? "The owner approved it already. Ask the owner to reject it."
            : "That pull request proposal is not waiting any more.",
        );
      const now = await move(space, row, "withdrawn", {
        from: WITHDRAWABLE,
        actor: actorOf(o.by),
        action: "proposal.withdraw",
      });
      if (!now) throw refused("not_proposed", "Someone else decided this proposal first.");
      await blockAbove(space, now);
      return now;
    });
    return viewOf(space, row);
  }

  // --- decisions --------------------------------------------------------------------------------

  /** The chat's copy as it is now, read from the chat's current segment. */
  async function pinOf(space: SpaceRef, row: Proposal) {
    const session = await db(space, (t) => ensureCurrentSegment(t, row.sourceThreadId)).catch(
      () => null,
    );
    if (!session || session.workspaceId !== row.workspaceId) return { session, ref: null, rt: null };
    const loaded = await ops.load(space, session.id);
    const ref = loaded.ref && loaded.ref.branch === row.branch ? loaded.ref : null;
    return { session, ref, rt: loaded.rt };
  }

  /**
   * `pinned` when the branch is still at the pinned commit with nothing unsaved; `unsaved` when it
   * is at that commit but the folder has unsaved changes; else `moved`.
   */
  async function pinState(space: SpaceRef, row: Proposal): Promise<"pinned" | "unsaved" | "moved"> {
    const pin = await pinOf(space, row);
    if (!pin.ref) return "moved";
    const st = await workspaces.status(pin.ref).catch(() => null);
    if (!st || st.tipSha !== row.tipSha) return "moved";
    return st.clean ? "pinned" : "unsaved";
  }

  /**
   * The approval was for another commit: the row is re-pinned to the branch as it is now (when it
   * can be read) and goes back to `proposed`, so the owner approves what would really go out.
   */
  async function goStale(
    space: SpaceRef,
    row: Proposal,
    actor: AuditActor,
    why: "unsaved" | "moved" = "moved",
  ): Promise<Proposal> {
    const patch: ProposalPatch = {};
    try {
      const pin = await pinOf(space, row);
      if (pin.ref) {
        const st = await workspaces.status(pin.ref);
        const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
        const m = await measure(space, pin.ref, baseOfRow(row, parent), st.tipSha);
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
      log.warn({ proposalId: row.id, err: redactErr(err) }, "a stale proposal could not be re-read");
    }
    const to: ProposalState = row.state === "open" ? "open" : "proposed";
    const now = await move(space, row, to, {
      from: [row.state as ProposalState],
      patch,
      note: why === "unsaved" ? UNSAVED_NOTE : STALE_NOTE,
      actor,
      action: "proposal.stale",
      detail: { previousSha: row.tipSha, ...(why === "unsaved" ? { unsaved: true } : {}) },
    });
    return now ?? (await mustRow(space, row.id));
  }

  async function approveLocked(
    space: SpaceRef,
    row: Proposal,
    o: { userId: string; note?: string; wait: boolean; retry?: boolean },
  ): Promise<{ proposal: Proposal; outcome: ProposalOutcome }> {
    const actor: AuditActor = { kind: "owner", ref: o.userId };
    const state = row.state as ProposalState;
    if (o.retry && state !== "failed")
      throw new EngineError("not_open", "Only a failed pull request can be retried.");
    if (state === "open") {
      if (!row.pushedSha || row.pushedSha === row.tipSha)
        throw new EngineError("not_open", "Its pull request has nothing new to send.");
      const pinned = await pinState(space, row);
      if (pinned !== "pinned")
        return { proposal: await goStale(space, row, actor, pinned), outcome: "changed" };
      const now = await move(space, row, "publishing", {
        from: ["open"],
        by: o.userId,
        ...(o.note !== undefined ? { note: o.note } : {}),
        actor,
        action: "proposal.approve",
        detail: { update: true },
      });
      if (!now) throw new EngineError("not_open", "Someone else decided this proposal first.");
      await startPublish(space, now, o.wait);
      return { proposal: (await db(space, (t) => getProposal(t, row.id))) ?? now, outcome: "publishing" };
    }
    if (state === "approved" || state === "publishing") {
      const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
      // Its lower one merged and it was not moved off it yet: it moves now, and the owner looks again.
      const moved = state === "approved" ? await unstrand(space, row, parent) : null;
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
    const pinned = await pinState(space, row);
    if (pinned !== "pinned")
      return { proposal: await goStale(space, row, actor, pinned), outcome: "changed" };
    const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
    // Its lower one merged and it was not moved off it yet: it moves now, and the owner looks again.
    const moved = await unstrand(space, row, parent);
    if (moved) return { proposal: moved, outcome: "changed" };
    if (row.baseKind === "stack" && (!parent || lowerWontLand(parent.state as ProposalState))) {
      await move(space, row, "blocked", {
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
    const approved = await move(space, row, "approved", {
      from: [state],
      by: o.userId,
      note: o.note ?? null,
      patch: { error: null },
      actor,
      action: o.retry ? "proposal.retry" : "proposal.approve",
    });
    if (!approved) throw new EngineError("not_open", "Someone else decided this proposal first.");
    // Read the lower one again: it may have opened meanwhile, after it looked for approved uppers.
    const lowerNow = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
    if (!parentReady(approved, lowerNow)) return { proposal: approved, outcome: "waiting_parent" };
    const publishing = await toPublishing(space, approved, lowerNow);
    if (!publishing) return { proposal: approved, outcome: "waiting_parent" };
    await startPublish(space, publishing, o.wait);
    return {
      proposal: (await db(space, (t) => getProposal(t, row.id))) ?? publishing,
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
  async function decide(
    space: SpaceRef,
    id: string,
    o: { decision: ProposalDecision; note?: string; seen?: ProposalSeen; by: { userId: string } },
  ): Promise<{ proposal: ProposalView; outcome: ProposalOutcome }> {
    await ready(space);
    if (o.decision !== "reject" && !o.seen)
      throw new EngineError("invalid", "Say which commit and text you approve.");
    const found = await mustRow(space, id);
    const r = await locks.run(found.leadThreadId, () => decideLocked(space, id, { ...o, wait: false }));
    return { proposal: await viewOf(space, r.proposal), outcome: r.outcome };
  }

  async function decideLocked(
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
      const now = await move(space, row, "rejected", {
        from: REJECTABLE,
        by: o.by.userId,
        note: o.note ?? null,
        actor: { kind: "owner", ref: o.by.userId },
        action: "proposal.reject",
      });
      if (!now)
        throw new EngineError("not_open", "This pull request proposal is not waiting for a decision.");
      await blockAbove(space, now);
      return { proposal: now, outcome: "rejected" };
    }
    // Checked under the lead's lock, as every change of the row is: nothing can slip in between.
    const seen = o.seen;
    if (!seen) throw new EngineError("invalid", "Say which commit and text you approve.");
    if (!(typeof seen === "function" ? seen(row) : sameAsSeen(row, seen)))
      return { proposal: row, outcome: "changed" };
    return approveLocked(space, row, {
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
  async function approveStack(
    space: SpaceRef,
    id: string,
    o: { seen: ReadonlyMap<string, ProposalSeen>; by: { userId: string } },
  ): Promise<{ proposal: ProposalView; outcome: ProposalOutcome }[]> {
    await ready(space);
    const found = await mustRow(space, id);
    const results = await locks.run(found.leadThreadId, async () => {
      const rows = await db(space, (t) =>
        listProposals(t, { leadThreadId: found.leadThreadId, states: LIVE }),
      );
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
        const r = await approveLocked(space, now, { userId: o.by.userId, wait: false });
        out.push(r);
        if (r.outcome === "changed") break;
      }
      return out;
    });
    const out: { proposal: ProposalView; outcome: ProposalOutcome }[] = [];
    for (const r of results) out.push({ proposal: await viewOf(space, r.proposal), outcome: r.outcome });
    return out;
  }

  /**
   * The legacy approval card of the owner's "Open a pull request" (`requestPr`), approved: the same
   * decision as `decide("approve")`, for the commit, title and description the card showed (and
   * its text version when the card has one), and waits for the publish.
   */
  async function approveFromCard(
    space: SpaceRef,
    id: string,
    o: { userId: string; tipSha: string; title: string; body: string; textVersion?: string },
  ): Promise<ProposalOutcome> {
    await ready(space);
    const found = await mustRow(space, id);
    const r = await locks.run(found.leadThreadId, () =>
      decideLocked(space, id, {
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
    await tasks.idle();
    return r.outcome;
  }

  // --- publishing -------------------------------------------------------------------------------

  /** `approved` → `publishing`, with the base as it is now (a lower proposal's final name). */
  async function toPublishing(
    space: SpaceRef,
    row: Proposal,
    parent: Proposal | null,
  ): Promise<Proposal | null> {
    const base = baseOfRow(row, parent);
    return db(space, (t) =>
      setProposalState(t, row.id, "publishing", {
        from: ["approved"],
        patch: { baseBranch: base.baseBranch, error: null },
      }),
    );
  }

  async function startPublish(space: SpaceRef, row: Proposal, wait: boolean): Promise<void> {
    inFlight.add(row.id);
    const run = () =>
      publish(space, row.id).finally(() => {
        inFlight.delete(row.id);
      });
    if (wait) {
      await run().catch((err: unknown) =>
        log.error({ proposalId: row.id, err: redactErr(err) }, "a proposal could not be published"),
      );
      return;
    }
    tasks.spawn(run, (err) =>
      log.error({ proposalId: row.id, err: redactErr(err) }, "a proposal could not be published"),
    );
  }

  const say = (space: SpaceRef, sessionId: string, text: string, card?: unknown) =>
    db(space, (t) =>
      appendMessage(t, {
        sessionId,
        author: { kind: "system" },
        text,
        ...(card ? { card } : {}),
      }),
    ).then(() => undefined);

  /**
   * The title and body of an open pull request, as approved, sent with its update (`PATCH`). A
   * folder without a token credential sends nothing; a refusal is logged and the push still counts.
   */
  async function sendText(space: SpaceRef, workspace: Workspace, row: Proposal, number: number) {
    const remoteUrl = workspace.remoteUrl;
    if (!workspace.pushCredentialId || !remoteUrl) return;
    try {
      const r = await d.credentials.withGitAuth(space, workspace.pushCredentialId, (auth) =>
        auth.kind === "token"
          ? workspaces.updatePr({ remoteUrl, number, token: auth.token, title: row.title, body: row.body })
          : Promise.resolve(null),
      );
      if (r && !r.ok)
        log.warn(
          { proposalId: row.id, reason: r.reason, status: r.status },
          "the pull request's title and body were not updated",
        );
    } catch (err) {
      log.warn({ proposalId: row.id, err: redactErr(err) }, "the pull request's title and body were not updated");
    }
  }

  /**
   * Pushes a `publishing` row's pinned commit and opens its pull request; `open` or `failed` after.
   * The source chat hears how it went (as the approval cards did), and the proposals that waited
   * on this one go out next, bottom-up.
   */
  async function publish(space: SpaceRef, id: string): Promise<void> {
    const row = await db(space, (t) => getProposal(t, id));
    if (!row || row.state !== "publishing") return;
    const by: AuditActor = { kind: "owner", ref: row.decidedBy ?? null };
    const update = row.pushedSha !== null;
    let sessionId: string | null = row.sessionId;
    let threadForInfo: string | null = row.sourceThreadId;
    try {
      const pin = await pinOf(space, row);
      if (!pin.ref || !pin.session) throw new EngineError("no_checkout", "This chat has no workspace folder.");
      sessionId = pin.session.id;
      threadForInfo = pin.session.threadId;
      const st = await workspaces.status(pin.ref);
      if (st.tipSha !== row.tipSha || !st.clean)
        throw new EngineError("conflict", "the branch changed after the approval");
      const workspace = await db(space, (t) => getWorkspace(t, row.workspaceId));
      if (!workspace?.remoteUrl) throw new EngineError("refused", "This workspace has no remote to push to.");
      const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
      if (!parentReady(row, parent))
        throw new EngineError(
          "conflict",
          lowerUnpushed(parent)
            ? "the pull request under it has new commits that are not sent yet"
            : "the pull request under it is not open",
        );
      const base = baseOfRow(row, parent);
      // The numbers as the pull request will show them: measured again from its base as it is now
      // (the lower one's commits sent since are no longer this one's). The CI guard runs again too.
      const m = await measure(space, pin.ref, base, row.tipSha);
      // The approval holds for the range the owner saw (`baseSha..tipSha`, its numbers). A base
      // that moved (the lower one reset, amended or rebased under it) or a range that grew would
      // push commits they never saw in it: back for a fresh look, nothing pushed.
      if (m.baseSha !== row.baseSha || m.files > row.files || m.lines > row.lines) {
        await move(space, row, update ? "open" : "proposed", {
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
        await say(space, pin.session.id, `Nothing was pushed: ${BASE_MOVED_NOTE}`).catch(() => undefined);
        return;
      }
      // An update whose branch gained commits on GitHub (a fix landed on it) would be refused as not
      // a fast-forward: nothing is pushed, the chat is told to sync first (design 2.2).
      if (update && row.remoteBranch && (await remoteMovedOn(space, workspace, row))) {
        await move(space, row, "open", {
          from: ["publishing"],
          note: REMOTE_MOVED_NOTE,
          actor: { kind: "system" },
          action: "proposal.remote_moved",
          detail: { pushedSha: row.pushedSha },
        });
        await say(space, pin.session.id, `Nothing was pushed: ${REMOTE_MOVED_NOTE}`).catch(() => undefined);
        return;
      }
      const out = await publishBranch(d, space, {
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
      });
      const prUrl = out.prUrl ?? row.prUrl;
      const prNumber = out.prNumber ?? row.prNumber;
      // An approved update of an open pull request also sends the title and body it was approved with.
      if (update && prNumber) await sendText(space, workspace, row, prNumber);
      // The chat hears it first: by the time anyone sees the row open, the note is there.
      const opened = { ...(out.prUrl ? { prUrl: out.prUrl, changes: "pr_open" as const } : {}), tipSha: row.tipSha };
      await db(space, (t) => updateSession(t, pin.session.id, opened)).catch((err: unknown) =>
        log.warn({ proposalId: row.id, err: redactErr(err) }, "the chat could not record its pull request"),
      );
      d.events.emit("session.changed", {
        spaceId: space.id,
        sessionId: pin.session.id,
        threadId: pin.session.threadId,
      });
      const link = out.prUrl ?? out.compareUrl;
      await say(
        space,
        pin.session.id,
        out.prUrl
          ? `Opened a pull request for ${out.remoteBranch}.`
          : `Pushed ${out.remoteBranch}. Open the pull request from the link.`,
        link
          ? { kind: "link", title: out.prUrl ? row.title : `Compare ${out.remoteBranch}`, url: link }
          : undefined,
      ).catch(() => undefined);
      const open = await move(space, row, "open", {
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
        row.note === REMOTE_MOVED_NOTE
          ? { note: null }
          : {}),
        actor: by,
        action: "proposal.publish",
        detail: { ok: true, remoteBranch: out.remoteBranch, prUrl, update },
      });
      await audit.record(space, {
        actor: by,
        action: "session.pr",
        target: pin.session.id,
        detail: { proposalId: row.id, branch: row.branch, remoteBranch: out.remoteBranch, sha: row.tipSha, prUrl: out.prUrl },
      });
      await ops.tellPublished(space, {
        sessionId: pin.session.id,
        threadId: pin.session.threadId,
        kind: "pr",
        ok: true,
        prUrl: out.prUrl,
        error: null,
      });
      if (open) await publishAbove(space, open);
    } catch (err) {
      const message = shortReason(redactErr(err));
      log.warn({ proposalId: row.id, err: message }, "push failed");
      // An update of an open pull request stays open (the pull request is there); a first push fails.
      await move(space, row, update ? "open" : "failed", {
        from: ["publishing"],
        patch: { error: message },
        actor: by,
        action: "proposal.publish",
        detail: { ok: false, error: message, update },
      });
      if (sessionId) {
        await say(space, sessionId, `The push did not go through: ${message}`).catch(() => undefined);
        await audit.record(space, {
          actor: by,
          action: "session.pr",
          target: sessionId,
          detail: { proposalId: row.id, ok: false, error: message },
        });
      }
      await ops.tellPublished(space, {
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
   * `lower` is open: the proposals on it learn its final remote name, and the approved ones go
   * out, oldest first. Exported for the watcher (S8) as `parentOpened`.
   */
  async function publishAbove(space: SpaceRef, lower: Proposal): Promise<void> {
    const above = await db(space, (t) =>
      listProposals(t, { parentId: lower.id, states: ["proposed", "approved", "failed"] }),
    );
    for (const up of above) {
      if (lower.remoteBranch && up.baseBranch !== lower.remoteBranch)
        await db(space, (t) =>
          updateProposal(t, up.id, { baseBranch: lower.remoteBranch! }, { states: ["proposed", "approved", "failed"] }),
        );
      if (up.state !== "approved") continue;
      const fresh = await mustRow(space, up.id);
      const next = await toPublishing(space, fresh, lower);
      if (!next) continue;
      inFlight.add(next.id);
      try {
        await publish(space, next.id);
      } finally {
        inFlight.delete(next.id);
      }
    }
  }

  /**
   * `lower` will not land (rejected, withdrawn, closed unmerged, blocked): the proposals on it
   * that have not gone out become `blocked`, and the ones on those too. Exported for S8.
   */
  async function blockAbove(space: SpaceRef, lower: Proposal): Promise<void> {
    if (!lowerWontLand(lower.state as ProposalState)) return;
    const above = await db(space, (t) => listProposals(t, { parentId: lower.id, states: BLOCKABLE }));
    for (const up of above) {
      const now = await move(space, up, "blocked", {
        from: BLOCKABLE,
        note: BLOCKED_NOTE,
        actor: { kind: "system" },
        action: "proposal.blocked",
        detail: { lowerId: lower.id, lowerState: lower.state },
      });
      if (now) await blockAbove(space, now);
    }
  }

  /**
   * The pull request of an `open` row was merged or closed on GitHub (the watcher, S8). A closed
   * one blocks the proposals stacked on it; retargeting after a merge is the watcher's.
   */
  async function settle(
    space: SpaceRef,
    id: string,
    o: { merged: boolean },
  ): Promise<ProposalView | null> {
    await ready(space);
    const found = await mustRow(space, id);
    const row = await locks.run(found.leadThreadId, async () => {
      const row = await mustRow(space, id);
      const now = await move(space, row, o.merged ? "merged" : "closed", {
        from: ["open"],
        patch: { checkedAt: new Date() },
        actor: { kind: "system" },
        action: o.merged ? "proposal.merged" : "proposal.closed",
        detail: { prUrl: row.prUrl },
      });
      if (now && !o.merged) await blockAbove(space, now);
      return now;
    });
    return row ? viewOf(space, row) : null;
  }

  /** The lower proposal `id` turned open: what waited on it goes out (also after a restart). */
  async function parentOpened(space: SpaceRef, id: string): Promise<void> {
    const row = await mustRow(space, id);
    if (row.state === "open") await publishAbove(space, row);
  }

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
  async function retarget(
    space: SpaceRef,
    id: string,
    o: { lower: Proposal; needsSync: boolean; prMoved: boolean; known?: boolean },
  ): Promise<Proposal | null> {
    await ready(space);
    const found = await mustRow(space, id);
    return locks.run(found.leadThreadId, async () => retargetLocked(space, await mustRow(space, id), o));
  }

  async function retargetLocked(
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
      const pin = await pinOf(space, row);
      if (pin.ref) {
        const newParent = patch.parentId ? await db(space, (t) => getProposal(t, patch.parentId!)) : null;
        const m = await measure(space, pin.ref, baseOfRow({ ...row, ...patch }, newParent), row.tipSha);
        Object.assign(patch, { baseSha: m.baseSha, files: m.files, lines: m.lines, reasons: m.reasons });
        // An approval holds for the range the owner saw: a different one needs a fresh look.
        if (to === "approved" && (m.baseSha !== row.baseSha || m.files > row.files || m.lines > row.lines))
          to = "proposed";
      }
    } catch (err) {
      log.warn({ proposalId: row.id, err: redactErr(err) }, "a retargeted proposal could not be measured again");
    }
    const now = await move(space, row, to, {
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
    await tellLead(space, now, retargetSentence(now, lower, row.baseBranch, needsSync, known));
    if (now.state === "approved") {
      const parent = now.parentId ? await db(space, (t) => getProposal(t, now.parentId!)) : null;
      if (parentReady(now, parent)) {
        const next = await toPublishing(space, now, parent);
        if (next) await startPublish(space, next, false);
      }
    }
    return now;
  }

  /**
   * A waiting row whose lower proposal merged but was not moved off it (the watcher stopped or
   * failed between the two): it moves now, as conservatively as a squash. Null when it was not
   * stranded.
   */
  async function unstrand(space: SpaceRef, row: Proposal, parent: Proposal | null) {
    if (row.baseKind !== "stack" || parent?.state !== "merged") return null;
    return retargetLocked(space, row, { lower: parent, needsSync: true, prMoved: false, known: false });
  }

  /** A system note on the lead chat's current segment. A failure is logged. */
  async function tellLead(space: SpaceRef, row: Proposal, text: string): Promise<void> {
    try {
      const session = await db(space, (t) => ensureCurrentSegment(t, row.leadThreadId));
      await say(space, session.id, text);
      d.events.emit("thread.changed", { spaceId: space.id, threadId: row.leadThreadId });
    } catch (err) {
      log.warn({ proposalId: row.id, err: redactErr(err) }, "the lead chat could not be told");
    }
  }

  /**
   * The watcher read an `open` row's pull request at `at` (a later `at` puts the next read off).
   * `error`: a reading error to show, or null to clear one; absent leaves it.
   */
  /**
   * The watcher asked GitHub to move an open pull request's base off a merged lower one: audited
   * whatever came of it (`proposal.pr_base`, from, to, and how GitHub answered), before the row
   * itself moves, so a PATCH that went through is on record even if the move after it does not
   * happen.
   */
  async function prBaseMoved(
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
    const row = await db(space, (t) => getProposal(t, id));
    if (!row) return;
    await record(space, { kind: "system" }, "proposal.pr_base", row, {
      prNumber: row.prNumber,
      lowerId: o.lowerId,
      from: o.from,
      to: o.to,
      ok: o.ok,
      ...(o.ok ? {} : { reason: o.reason ?? null, status: o.status ?? null }),
    });
  }

  /** The sha of the row's branch on its remote, read with the folder's push credential. */
  async function remoteHeadOf(space: SpaceRef, workspace: Workspace, row: Proposal): Promise<string | null> {
    const pin = await pinOf(space, row);
    if (!workspace.remoteUrl || !row.remoteBranch || !pin.ref) return null;
    const read = (auth?: GitAuth) =>
      workspaces.remoteHead({
        mirrorPath: pin.ref!.mirrorPath,
        remoteUrl: workspace.remoteUrl!,
        branch: row.remoteBranch!,
        ...(auth ? { auth } : {}),
      });
    return workspace.pushCredentialId ? d.credentials.withGitAuth(space, workspace.pushCredentialId, read) : read();
  }

  /** The row's remote branch holds a commit other than the one Polvo last pushed. */
  async function remoteMovedOn(space: SpaceRef, workspace: Workspace, row: Proposal): Promise<boolean> {
    const head = await remoteHeadOf(space, workspace, row).catch(() => null);
    return head !== null && head !== row.pushedSha;
  }

  /**
   * The watcher read an open pull request whose head is not what Polvo last pushed (design 2.2).
   * Checked against the branch itself; then the row says so (`REMOTE_MOVED_NOTE`, once) and the
   * source chat is told how to sync. True when the branch moved.
   */
  async function remoteMoved(space: SpaceRef, id: string, o: { headSha: string }): Promise<boolean> {
    const row = await db(space, (t) => getProposal(t, id));
    if (!row || row.state !== "open" || !row.pushedSha || !row.remoteBranch || o.headSha === row.pushedSha) return false;
    if (row.note === REMOTE_MOVED_NOTE) return true;
    const workspace = await db(space, (t) => getWorkspace(t, row.workspaceId));
    if (!workspace || !(await remoteMovedOn(space, workspace, row))) return false;
    const now = await db(space, (t) => updateProposal(t, row.id, { note: REMOTE_MOVED_NOTE }, { states: ["open"] }));
    if (!now) return false;
    await record(space, { kind: "system" }, "proposal.remote_moved", now, { pushedSha: row.pushedSha, headSha: o.headSha });
    await changed(space, { proposal: now, from: "open", to: "open", actor: { kind: "system" } });
    const pin = await pinOf(space, now);
    if (pin.session)
      await say(
        space,
        pin.session.id,
        `New commits landed on ${row.remoteBranch} on GitHub${row.prNumber ? ` (pull request #${row.prNumber})` : ""}. Sync with GitHub from its card before the next update.`,
      ).catch(() => undefined);
    return true;
  }

  /**
   * The owner's "Sync with GitHub" (design 2.2): what landed on the branch on GitHub comes into
   * the chat's branch (a fast-forward, or a merge commit), so the next update is a fast-forward.
   * The proposal follows: its commit is the new tip, `pushedSha` what GitHub has, the note gone.
   */
  async function syncRemote(space: SpaceRef, id: string, o: { by: { userId: string } }): Promise<ProposalView> {
    await ready(space);
    const found = await mustRow(space, id);
    const row = await locks.run(found.leadThreadId, async () => {
      const row = await mustRow(space, id);
      if (row.state !== "open" || !row.remoteBranch || !row.pushedSha)
        throw refused("not_proposed", "Only an open pull request can be synced with GitHub.");
      const pin = await pinOf(space, row);
      if (!pin.ref || !pin.session || !pin.rt) throw new EngineError("no_checkout", "This chat has no workspace folder.");
      if (workspaces.isRunning(pin.ref.checkoutPath))
        throw new EngineError("busy", "A run is active in this chat. Stop it or wait for it to finish.");
      const workspace = await db(space, (t) => getWorkspace(t, row.workspaceId));
      if (!workspace?.remoteUrl) throw new EngineError("refused", "This workspace has no remote.");
      const ref = pin.ref;
      const author = { name: pin.rt.owner.name, email: pin.rt.owner.email };
      const run = (auth?: GitAuth) =>
        workspaces.syncToRemote(ref, {
          remoteUrl: workspace.remoteUrl!,
          remoteBranch: row.remoteBranch!,
          author,
          ...(auth ? { auth } : {}),
        });
      let res: Awaited<ReturnType<Workspaces["syncToRemote"]>>;
      try {
        res = workspace.pushCredentialId ? await d.credentials.withGitAuth(space, workspace.pushCredentialId, run) : await run();
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (res.status === "unsaved") throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.");
      if (res.status === "gone") throw new EngineError("conflict", `${row.remoteBranch} is not on GitHub any more.`);
      if (res.status === "conflicts")
        throw new EngineError("conflict", `What landed on GitHub conflicts with this chat's changes in ${res.conflicts.slice(0, 3).join(", ")}. Resolve them in the chat first.`, {
          conflicts: res.conflicts,
        });
      // Narrowed once: closures do not keep a `let`'s narrowing.
      const ok = res;
      await db(space, (t) => updateSession(t, pin.session.id, { tipSha: ok.tipSha }));
      d.events.emit("session.changed", { spaceId: space.id, sessionId: pin.session.id, threadId: pin.session.threadId });
      const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
      const m = await measure(space, ref, baseOfRow(row, parent), ok.tipSha);
      const now = await db(space, (t) =>
        updateProposal(
          t,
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
        ),
      );
      if (!now) throw new EngineError("not_open", "Someone else changed this proposal first.");
      const actor: AuditActor = { kind: "owner", ref: o.by.userId };
      await record(space, actor, "proposal.sync", now, { status: ok.status, remoteSha: ok.remoteSha, previousSha: row.tipSha, ...(ok.status === "synced" && ok.merged ? { merged: true } : {}) });
      await changed(space, { proposal: now, from: "open", to: "open", actor });
      await say(
        space,
        pin.session.id,
        ok.status === "current"
          ? "This chat already has what is on GitHub."
          : ok.tipSha === ok.remoteSha
            ? `Synced with ${row.remoteBranch} on GitHub: this chat has what landed there.`
            : `Synced with ${row.remoteBranch} on GitHub: what landed there is merged in. Approve the update to send this chat's commits on top.`,
      ).catch(() => undefined);
      return now;
    });
    return viewOf(space, row);
  }

  async function checked(
    space: SpaceRef,
    id: string,
    o: { at: Date; error?: string | null },
  ): Promise<Proposal | null> {
    const row = await db(space, (t) =>
      updateProposal(
        t,
        id,
        { checkedAt: o.at, ...(o.error !== undefined ? { error: o.error } : {}) },
        { states: ["open"] },
      ),
    );
    if (row && o.error !== undefined) {
      d.events.emit("thread.changed", { spaceId: space.id, threadId: row.leadThreadId });
      if (row.sourceThreadId !== row.leadThreadId)
        d.events.emit("thread.changed", { spaceId: space.id, threadId: row.sourceThreadId });
    }
    return row;
  }

  // --- recovery ---------------------------------------------------------------------------------

  /**
   * After a crash (design 2.4): a row left in `publishing` by an earlier process is `failed` (the
   * owner retries; a branch that did reach the remote is updated, not duplicated, because its name
   * was recorded with the push), or back to `open` for an update of an open pull request. An
   * `approved` row whose base is ready goes out: the owner's approval stands. A waiting row whose
   * lower one merged but was not moved off it (the watcher was stopped between the two) moves now.
   */
  async function recover(space: SpaceRef): Promise<{ failed: number; resumed: number }> {
    const rows = await db(space, (t) =>
      listProposals(t, { states: ["publishing", "approved", "proposed", "failed"] }),
    );
    let failed = 0;
    let resumed = 0;
    for (const row of rows) {
      if (inFlight.has(row.id)) continue;
      if (row.state === "proposed" || row.state === "failed") {
        if (row.baseKind !== "stack" || !row.parentId) continue;
        const lower = await db(space, (t) => getProposal(t, row.parentId!));
        // Not under the lead's lock (recovery runs before the first call takes one): `move` is a
        // compare-and-set, so a change made meanwhile wins.
        await unstrand(space, row, lower);
        continue;
      }
      if (row.state === "publishing") {
        const update = row.pushedSha !== null;
        const now = await move(space, row, update ? "open" : "failed", {
          from: ["publishing"],
          patch: { error: INTERRUPTED },
          actor: { kind: "system" },
          action: "proposal.recover",
        });
        if (now) failed++;
        continue;
      }
      const parent = row.parentId ? await db(space, (t) => getProposal(t, row.parentId!)) : null;
      if (await unstrand(space, row, parent)) continue;
      if (row.baseKind === "stack" && parent && lowerWontLand(parent.state as ProposalState)) {
        await move(space, row, "blocked", {
          from: ["approved"],
          note: BLOCKED_NOTE,
          actor: { kind: "system" },
          action: "proposal.blocked",
        });
        continue;
      }
      if (!parentReady(row, parent)) continue;
      const next = await toPublishing(space, row, parent);
      if (!next) continue;
      resumed++;
      await startPublish(space, next, false);
    }
    return { failed, resumed };
  }

  /** Recovery runs once per space, before the first call that reads or moves proposals. */
  function ready(space: SpaceRef): Promise<void> {
    let p = recovered.get(space.id);
    if (!p) {
      p = recover(space).then(
        () => undefined,
        (err: unknown) => {
          recovered.delete(space.id);
          log.error({ spaceId: space.id, err: redactErr(err) }, "proposals could not be recovered");
        },
      );
      recovered.set(space.id, p);
    }
    return p;
  }

  // --- lists ------------------------------------------------------------------------------------

  /** Live proposals, bottom of each stack first: of one lead chat, or of the space. */
  async function list(
    space: SpaceRef,
    o: { leadThreadId?: string; states?: readonly ProposalState[] } = {},
  ): Promise<ProposalView[]> {
    await ready(space);
    const rows = await db(space, (t) =>
      listProposals(t, {
        ...(o.leadThreadId ? { leadThreadId: o.leadThreadId } : {}),
        states: o.states ?? LIVE,
      }),
    );
    return viewsOf(space, stackOrder(rows));
  }

  /**
   * The stack a chat shows: its lead's proposals when it is a child, else its own. Live ones,
   * bottom-up, then the ten that ended last.
   */
  async function forThread(space: SpaceRef, threadId: string): Promise<ProposalView[]> {
    await ready(space);
    const { leadThreadId } = await leadOfThread(space, threadId);
    const rows = await db(space, (t) => listProposals(t, { leadThreadId, states: ALL }));
    const live = rows.filter((r) => LIVE.includes(r.state as ProposalState));
    const ended = rows
      .filter((r) => !LIVE.includes(r.state as ProposalState))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, 10)
      .reverse();
    return viewsOf(space, [...stackOrder(live), ...ended]);
  }

  /** What waits on the owner: `proposed`, `failed`, `blocked`, and `open` with unpushed commits. */
  async function waiting(space: SpaceRef): Promise<ProposalView[]> {
    return (await list(space)).filter(isWaiting);
  }

  /**
   * What the proposal changes, as the owner approves it: its pinned `baseSha..tipSha`, read from
   * the folder's mirror, patches redacted and capped (design 2.7, review M2). Null when it does not
   * exist.
   */
  async function diff(
    space: SpaceRef,
    id: string,
  ): Promise<{ proposal: ProposalView; diff: ProposalDiff } | null> {
    const row = await db(space, (t) => getProposal(t, id));
    if (!row) return null;
    const pin = await pinOf(space, row).catch(() => null);
    const d = await ops.rangeDiff(space, {
      workspaceId: row.workspaceId,
      base: row.baseSha,
      tip: row.tipSha,
      checkoutPath: pin?.ref?.checkoutPath ?? null,
    });
    return { proposal: await viewOf(space, row), diff: d };
  }

  async function get(space: SpaceRef, id: string): Promise<ProposalView | null> {
    const row = await db(space, (t) => getProposal(t, id));
    return row ? viewOf(space, row) : null;
  }

  /** The live proposal of a chat's main folder, if any. */
  async function liveOf(space: SpaceRef, threadId: string): Promise<ProposalView | null> {
    const row = await db(space, async (t) => {
      const session = await ensureCurrentSegment(t, threadId).catch(() => null);
      return session?.workspaceId ? getLiveProposal(t, threadId, session.workspaceId) : null;
    });
    return row ? viewOf(space, row) : null;
  }

  return {
    propose,
    update,
    withdraw,
    decide,
    approveStack,
    approveFromCard,
    settle,
    parentOpened,
    retarget,
    checked,
    blockAbove: async (space: SpaceRef, id: string) => blockAbove(space, await mustRow(space, id)),
    recover,
    prBaseMoved,
    remoteMoved,
    syncRemote,
    list,
    forThread,
    waiting,
    get,
    diff,
    liveOf,
    onChanged,
    /** For tests and shutdown: resolves when no publish is in flight. */
    idle: () => tasks.idle(),
  };
}

export type Proposals = ReturnType<typeof createProposals>;

/** Waits on the owner (design 2.4). */
export const isWaiting = (p: Pick<ProposalView, "state" | "unpushed">): boolean =>
  p.state === "proposed" || p.state === "failed" || p.state === "blocked" || (p.state === "open" && p.unpushed);

function viewOfRow(
  r: Proposal,
  thread: Thread | null,
  agentName: string | null,
  workspaceName: string | null,
): ProposalView {
  const title = thread ? thread.title.trim() || (thread.isDefault ? (agentName ?? "") : "New chat") : "";
  return {
    id: r.id,
    leadThreadId: r.leadThreadId,
    source: {
      threadId: r.sourceThreadId,
      title,
      agentId: thread?.agentId ?? null,
      agentName,
    },
    childId: r.childId,
    parentId: r.parentId,
    workspaceId: r.workspaceId,
    workspaceName,
    branch: r.branch,
    remoteBranch: r.remoteBranch,
    baseKind: r.baseKind as "folder" | "stack",
    baseBranch: r.baseBranch,
    tipSha: r.tipSha,
    baseSha: r.baseSha,
    title: r.title,
    body: r.body,
    textVersion: proposalTextVersion(r),
    files: r.files,
    lines: r.lines,
    reasons: [...r.reasons],
    draft: r.draft,
    state: r.state as ProposalState,
    proposedBy: r.proposedBy as "agent" | "owner",
    textBy: r.textBy as "agent" | "owner",
    unpushed: r.state === "open" && r.pushedSha !== null && r.pushedSha !== r.tipSha,
    remoteAhead: r.state === "open" && r.note === REMOTE_MOVED_NOTE,
    prUrl: r.prUrl,
    prNumber: r.prNumber,
    error: r.error,
    note: r.note,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    decidedAt: r.decidedAt,
  };
}

/** What the lead chat hears when a proposal moved onto the next base down. */
function retargetSentence(
  row: Proposal,
  lower: Proposal,
  fromBase: string,
  needsSync: boolean,
  known = true,
): string {
  const lowerName = lower.prNumber ? `#${lower.prNumber}` : `"${lower.title}"`;
  const head =
    row.state === "open" && row.prNumber
      ? `Pull request #${row.prNumber} ("${row.title}") now goes into ${row.baseBranch} instead of ${fromBase}: ${lowerName} under it merged.`
      : `The proposal "${row.title}" now goes into ${row.baseBranch} instead of ${fromBase}: ${lowerName} under it merged.`;
  if (!needsSync) return head;
  if (!known)
    return `${head} Polvo could not read how ${lowerName} merged: if it was squashed or rebased, this branch still holds its commits. Check, sync that chat if needed, then approve it again.`;
  return `${head} ${lowerName} was squashed or rebased, so this branch still holds its commits. Fetch and sync that chat, then approve the update.`;
}
