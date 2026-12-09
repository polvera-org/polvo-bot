// Pull request proposals: the context the service's modules share (health design 6.1, 6.3), and
// the reads and moves every module uses. A module calls another module only through `c.ops`, which
// `createProposals` fills in before it returns.
import type { Disposable, Logger, SpaceRef } from "@polvo/kernel";
import {
  getChildByThread,
  getProposal,
  getSpaceSettings,
  getThread,
  setProposalState,
} from "@polvo/db";
import type {
  Child,
  Proposal,
  ProposalPatch,
  ProposalState,
  Session,
  Thread,
  Workspace,
} from "@polvo/db";
import { ciConfigPaths } from "@polvo/workspaces";
import type {
  CheckoutRef,
  CheckoutStatus,
  KeyedMutex,
  Release,
  Workspaces,
} from "@polvo/workspaces";

import type { EngineAudit } from "../audit/index.js";
import type { SpaceRuntime } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { Tasks } from "../core/util.js";
import { mergeReasons } from "../orchestration/limits.js";
import type { SecretRedactor } from "../redact/index.js";
import { asEngineError } from "../sessions/errors.js";
import type { ResolvedBase } from "./stack.js";
import type {
  AuditActor,
  ProposalActor,
  ProposalChange,
  ProposalDeps,
  ProposalRefusal,
  ProposalSessionOps,
  ProposalView,
} from "./types.js";

/** The chat's copy as it is now, read from the chat's current segment (`pinOf`). */
export interface Pin {
  session: Session | null;
  ref: CheckoutRef | null;
  rt: SpaceRuntime | null;
}

/** The cross-module entry points, filled in by `createProposals`. */
export interface ProposalOps {
  /** Recovery runs once per space, before the first call that reads or moves proposals. */
  ready(space: SpaceRef): Promise<void>;
  viewOf(space: SpaceRef, row: Proposal): Promise<ProposalView>;
  viewsOf(space: SpaceRef, rows: Proposal[]): Promise<ProposalView[]>;
  pinOf(space: SpaceRef, row: Proposal): Promise<Pin>;
  toPublishing(space: SpaceRef, row: Proposal, parent: Proposal | null): Promise<Proposal | null>;
  /** `lease`: the calling run's lease of the row's copy (a pull request opened without asking). */
  startPublish(space: SpaceRef, row: Proposal, wait: boolean, lease?: Release): Promise<void>;
  publishAbove(space: SpaceRef, lower: Proposal): Promise<void>;
  blockAbove(space: SpaceRef, lower: Proposal): Promise<void>;
  say(space: SpaceRef, sessionId: string, text: string, card?: unknown): Promise<void>;
  unstrand(space: SpaceRef, row: Proposal, parent: Proposal | null): Promise<Proposal | null>;
  remoteMovedOn(space: SpaceRef, workspace: Workspace, row: Proposal): Promise<boolean>;
}

export interface ProposalCtx {
  d: ProposalDeps;
  workspaces: Workspaces;
  redactor: SecretRedactor;
  audit: EngineAudit;
  log: Logger;
  /** What the service needs from the session actions (they create it). */
  session: ProposalSessionOps;
  /** Keyed by the lead chat's id. */
  locks: KeyedMutex;
  tasks: Tasks;
  state: {
    /** Proposals this process is publishing now: recovery leaves them alone. */
    inFlight: Set<string>;
    /** space id → its recovery, run once on first use. */
    recovered: Map<string, Promise<void>>;
  };
  listeners: Set<(space: SpaceRef, change: ProposalChange) => void | Promise<void>>;
  /** Writes a proposal's audit row (`recorder`). */
  record: ReturnType<typeof recorder>;
  redactErr: (err: unknown) => string;
  /** A failure's reason as one short redacted line, without the error's class name (#232). */
  reasonOf: (err: unknown) => string;
  actorOf: (by: ProposalActor) => AuditActor;
  ops: ProposalOps;
}

export const refused = (
  reason: ProposalRefusal,
  message: string,
  detail: Record<string, unknown> = {},
) =>
  new EngineError(reason === "exists" || reason === "blocked" ? "conflict" : "refused", message, {
    reason,
    ...detail,
  });

/** Called after every state change, new rows included. A throw is logged. */
export function onChanged(
  c: ProposalCtx,
  fn: (space: SpaceRef, change: ProposalChange) => void | Promise<void>,
): Disposable {
  c.listeners.add(fn);
  return { dispose: () => void c.listeners.delete(fn) };
}

/**
 * After a change: the lead chat (where the stack shows) and the source chat are told, then the
 * listeners. The audit row is written by the caller, with what it decided.
 */
export async function changed(
  c: ProposalCtx,
  space: SpaceRef,
  change: ProposalChange,
): Promise<void> {
  const p = change.proposal;
  c.d.events.emit("thread.changed", { spaceId: space.id, threadId: p.leadThreadId });
  if (p.sourceThreadId !== p.leadThreadId)
    c.d.events.emit("thread.changed", { spaceId: space.id, threadId: p.sourceThreadId });
  for (const fn of [...c.listeners]) {
    try {
      await fn(space, change);
    } catch (err) {
      c.log.error({ err }, "a proposal listener failed");
    }
  }
}

/** Writes a proposal's audit row: what the caller decided, with the row's facts. */
export const recorder =
  (audit: EngineAudit) =>
  async (
    space: SpaceRef,
    actor: AuditActor,
    action: string,
    p: Proposal,
    detail: Record<string, unknown> = {},
  ): Promise<void> => {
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
  };

/** Moves a row, then audits and tells. Null when someone else moved it first. */
export async function move(
  c: ProposalCtx,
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
  const moved = await setProposalState(space, row.id, to, {
    from: o.from,
    ...(o.patch ? { patch: o.patch } : {}),
    ...(o.note !== undefined ? { note: o.note } : {}),
    ...(o.by !== undefined ? { by: o.by } : {}),
  });
  if (!moved) return null;
  await c.record(space, o.actor, o.action, moved, o.detail);
  await changed(c, space, {
    proposal: moved,
    from: row.state as ProposalState,
    to,
    actor: o.actor,
  });
  return moved;
}

// --- reading the source ---------------------------------------------------------------------

/** The lead chat a chat's proposals show on: its lead when it is a child, else itself. */
export async function leadOfThread(space: SpaceRef, threadId: string) {
  const thread = await getThread(space, threadId);
  if (!thread) throw new EngineError("not_found", "That chat does not exist.");
  const child = await getChildByThread(space, threadId);
  return { thread, child, leadThreadId: child?.parentThreadId ?? thread.id };
}

/**
 * Who may propose (owner decision): the owner for any chat; an agent for its own chat when that
 * is not a child (a lead or a root chat), and a lead for its own children.
 */
export function mayAct(by: ProposalActor, thread: Thread, child: Child | null): void {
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

export function need(ref: CheckoutRef | null): CheckoutRef {
  if (!ref) throw new EngineError("no_checkout", "This chat has no workspace folder.");
  return ref;
}

export async function statusOf(c: ProposalCtx, ref: CheckoutRef): Promise<CheckoutStatus> {
  try {
    return await c.workspaces.status(ref);
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
}

/** Files, lines and warnings of the branch at `tipSha` against `base`; refuses CI changes. */
export async function measure(
  c: ProposalCtx,
  space: SpaceRef,
  ref: CheckoutRef,
  base: ResolvedBase,
  tipSha: string,
) {
  let m: Awaited<ReturnType<Workspaces["rangeStat"]>>;
  try {
    m = await c.workspaces.rangeStat({
      mirrorPath: ref.mirrorPath,
      base: base.guardBase,
      tip: tipSha,
    });
  } catch (err) {
    throw asEngineError(err, c.redactor);
  }
  const ci = ciConfigPaths(m.stat.paths);
  if (ci.length > 0)
    throw refused(
      "ci_paths",
      `This branch changes CI configuration (${ci.slice(0, 5).join(", ")}), which is never pushed. Take those changes out first.`,
      { paths: ci.slice(0, 20) },
    );
  const settings = await getSpaceSettings(space);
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

export async function mustRow(space: SpaceRef, id: string): Promise<Proposal> {
  const row = await getProposal(space, id);
  if (!row) throw new EngineError("not_found", "That pull request proposal does not exist.");
  return row;
}

/**
 * Whether a proposal goes out with no owner's card (the folder's "Open pull requests without
 * asking"): the folder's switch is on, and the caller is the owner (their own "Open a pull
 * request") or an agent's run that works without asking. A run that asks (the agent's switch off,
 * a read-only, untrusted or summary run, a run on another sign-in, a server where the gate cannot
 * prove its walls) is not allowed: its proposal waits for the owner as before.
 */
export function unaskedAllowed(
  workspace: Pick<Workspace, "openPrsUnasked"> | null,
  by: ProposalActor,
): boolean {
  if (!workspace?.openPrsUnasked) return false;
  return by.kind === "owner" || by.autonomous === true;
}

/** An agent may act on its own chat's proposals, and a lead on its stack. */
export function mayTouch(by: ProposalActor, row: Proposal): void {
  if (by.kind === "owner") return;
  if (by.threadId !== row.sourceThreadId && by.threadId !== row.leadThreadId)
    throw refused("not_allowed", "That pull request proposal is not yours.");
}
