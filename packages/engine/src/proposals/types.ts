// Pull request proposals: the constants, notes and types the service's modules share (the
// service's public ones are re-exported by `service.ts`).
import type { Logger, EventBus, SpaceRef } from "@polvo/kernel";
import type {
  Proposal,
  ProposalState,
  Proposer,
  Session,
  SessionWorkspace,
  Workspace,
} from "@polvo/db";
import type { CheckoutRef, FileStat, Release, Workspaces } from "@polvo/workspaces";

import type { EngineAudit } from "../audit/index.js";
import type { SpaceRuntime } from "../core/context.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import type { PublishedInfo } from "../sessions/errors.js";
import type { ChecksNote, Writeup } from "../sessions/writeup.js";

// --- constants (the same values as `packages/shared/src/proposals.ts`) ----------------------------

/** Title: one line, at most this many characters. */
export const PROPOSAL_TITLE_MAX = 120;
/** Body: at most this many characters. */
export const PROPOSAL_BODY_MAX = 20_000;
/** Live proposals one lead chat may have. */
export const PROPOSAL_LIVE_PER_LEAD = 10;
/** Live proposals one space may have. */
export const PROPOSAL_LIVE_PER_SPACE = 50;

export const LIVE: readonly ProposalState[] = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "blocked",
  "failed",
];
export const ALL: readonly ProposalState[] = [...LIVE, "merged", "closed", "rejected", "withdrawn"];
/** What the owner may reject, and what whoever proposed it may withdraw. */
export const REJECTABLE: readonly ProposalState[] = ["proposed", "approved", "failed", "blocked"];
export const WITHDRAWABLE: readonly ProposalState[] = ["proposed", "failed", "blocked"];
/** What moves onto the next base down when the proposal under it merged. */
export const RETARGETABLE: readonly ProposalState[] = ["open", "proposed", "approved", "failed"];

/**
 * `EngineError.detail.reason` of a refused proposal call. The owner's card and a lead's
 * `merge_child` show them in the chat with the same codes.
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
export const BLOCKED_NOTE = "The pull request under it will not land.";
/**
 * #224: its first push was refused as not a fast-forward (its branch on GitHub has commits this
 * chat's branch does not, e.g. a fix a review loop landed there). The same push can never go
 * through, so the row now names a fresh branch: Retry sends the same commit there.
 */
export const DIVERGED_NOTE =
  "Its branch on GitHub has commits this one does not, so the push was refused. Retry sends the same commit to a new branch instead and opens the pull request from there. Or reject it.";
/** #224: a refused push whose commit is already in a merged pull request of its branch. */
export const landedNote = (number: number, remoteBranch: string): string =>
  `Already landed in #${number}: ${remoteBranch} on GitHub holds this commit, and that pull request is merged. Nothing was pushed.`;
/**
 * What the chat is told when a proposal the host approved (the folder's "Open pull requests
 * without asking") went out: the pull request's number, else its branch.
 */
export const unaskedOpenedNote = (number: number | null, remoteBranch: string): string =>
  number !== null
    ? `Opened pull request #${number} without asking, as this folder's settings allow.`
    : `Opened a pull request for ${remoteBranch} without asking, as this folder's settings allow.`;
/** The same, when only the branch went out (no token to open the pull request with). */
export const unaskedPushedNote = (remoteBranch: string): string =>
  `Pushed ${remoteBranch} without asking, as this folder's settings allow. Open the pull request from the link.`;
export const INTERRUPTED = "A restart interrupted the push. Retry it.";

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
      /**
       * The run works without asking (its scope's `autonomous`, the engine's one gate for "Work
       * without asking"). With the folder's "Open pull requests without asking" on, its proposal
       * is approved by the host (`unaskedAllowed`).
       */
      autonomous?: boolean;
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

export type AuditActor = { kind: "owner" | "agent" | "system"; ref?: string | null };

/** What the service needs from the session actions (`createProposalExtension` passes them). */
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
