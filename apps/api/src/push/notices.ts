// What a kernel event becomes on a lock screen. Two halves: plain functions that decide whether
// an event notifies and in which words (tested without a database), and a loader that gathers the
// facts they need from the engine and the space.
//
// Little content, no secrets: a name, a short verb phrase the approval card already shows, and a
// path inside the app. Never a command, a summary, a file or a message text.
import {
  getAgent,
  getAutomation,
  getChild,
  getReviewItem,
  getRun,
  getSpace,
  getThread,
  withLandlordDb,
  withSpaceDb,
} from "@polvo/db";
import type { Engine } from "@polvo/engine";
import type { KernelEvents } from "@polvo/kernel";
import type { PushKind } from "@polvo/shared";

import { spaceRefOf } from "../routes/instance.js";

/** A notification before it is addressed and sent. */
export interface Notice {
  kind: PushKind;
  title: string;
  body: string;
  /** A path inside the app, with `?space=` so the right space opens. */
  url: string;
  /** Repeats with the same tag replace each other on the device and collapse on the server. */
  tag: string;
  urgency: "normal" | "high";
  /** Seconds the push service keeps it for a phone that is off. */
  ttl: number;
  /** Only when no window of the app is in view (a run that ended while you were away). */
  onlyWhenAway: boolean;
}

const clip = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};
const inSpace = (path: string, spaceId: string): string => `${path}?space=${encodeURIComponent(spaceId)}`;

const HOUR_S = 3600;

export interface ApprovalFacts {
  spaceId: string;
  approvalId: string;
  status: string;
  /** `session_action`: the owner asked for it in the app a moment ago; nothing to tell them. */
  originKind: string;
  automationId: string | null;
  automationRunId: string | null;
  threadId: string | null;
  /** The card's short verb phrase: "Run a command", "Publish page". */
  action: string;
  agentName: string | null;
  automationName: string | null;
  expiresAt: string | null;
  now: number;
}

/** Anything still waiting on the owner, whoever asked: an agent's tool call, a node, an escalation. */
export function approvalNotice(f: ApprovalFacts): Notice | null {
  if (f.status !== "pending" || f.originKind === "session_action") return null;
  const who = f.agentName ?? f.automationName ?? "Polvo";
  const path = f.threadId
    ? `/chat/${f.threadId}`
    : f.automationId && f.automationRunId
      ? `/automations/${f.automationId}/runs/${f.automationRunId}`
      : "/";
  const left = f.expiresAt ? Math.floor((Date.parse(f.expiresAt) - f.now) / 1000) : 24 * HOUR_S;
  return {
    kind: "approvals",
    title: clip(`${who} needs your OK`, 80),
    body: clip(f.action || "Something waits for your answer.", 80),
    url: inSpace(path, f.spaceId),
    tag: `approval:${f.threadId ?? f.automationRunId ?? f.approvalId}`,
    urgency: "high",
    // No point delivering a question after it expired.
    ttl: Math.max(60, Math.min(24 * HOUR_S, Number.isFinite(left) ? left : 24 * HOUR_S)),
    onlyWhenAway: false,
  };
}

export interface RunFacts {
  spaceId: string;
  threadId: string | null;
  state: string;
  endReason: string | null;
  /** A helper's run reports to its caller, not to the owner. */
  delegated: boolean;
  /** The agent's name, or the routine's for a routine thread. */
  name: string | null;
}

/** Ends the owner did not cause and would want to hear about. */
const QUIET_END_REASONS = new Set(["user", "shutdown", "restart", "parent"]);

export function runNotice(f: RunFacts): Notice | null {
  if (!f.threadId || f.delegated) return null;
  if (f.endReason && QUIET_END_REASONS.has(f.endReason)) return null;
  const who = f.name ?? "Your agent";
  let title: string;
  let body: string;
  switch (f.state) {
    case "succeeded":
      title = `${who} is done`;
      body = "Open the conversation to read the reply.";
      break;
    case "failed":
      title = `${who} couldn't finish`;
      body = "The task failed. Open the conversation to see why.";
      break;
    case "timed_out":
      title = `${who} couldn't finish`;
      body = "The task ran out of time.";
      break;
    case "capped":
      title = `${who} stopped at a limit`;
      body = "It reached its spending or step limit.";
      break;
    default:
      return null;
  }
  return {
    kind: "runs",
    title: clip(title, 80),
    body,
    url: inSpace(`/chat/${f.threadId}`, f.spaceId),
    tag: `run:${f.threadId}`,
    urgency: "normal",
    ttl: 6 * HOUR_S,
    onlyWhenAway: true,
  };
}

export interface ReviewFacts {
  spaceId: string;
  reviewItemId: string;
  /** The child's title. */
  title: string;
  /** The item's first reason code (`lines`, `ci`, `pull_request`...). */
  reason: string | null;
}

/** A reason of the review queue in words, short enough for a lock screen. */
const REASON_WORDS: Record<string, string> = {
  lines: "Too many changed lines",
  files: "Too many changed files",
  ci: "Changes CI configuration",
  publish_guard: "Changes hooks or package-manager config",
  package_scripts: "Changes package.json scripts",
  sensitive_file: "Changes a sensitive file",
  migration: "Changes a database migration",
  agent_config: "Changes agent configuration",
  lead_choice: "The lead asked for your review",
  owner: "You pressed merge",
  pull_request: "A pull request is open",
};

/** A merge or pull request waits in the owner's review queue (orchestration design 12.6). */
export function reviewNotice(f: ReviewFacts): Notice {
  const why = f.reason ? (REASON_WORDS[f.reason] ?? "It needs your review") : "It needs your review";
  return {
    kind: "approvals",
    title: "Review needed",
    body: clip(`${f.title}: ${why}`, 80),
    url: inSpace("/review", f.spaceId),
    tag: `review:${f.reviewItemId}`,
    urgency: "high",
    ttl: 24 * HOUR_S,
    onlyWhenAway: false,
  };
}

/** Who hears about a space, and what an event in it says. */
export interface NoticeSource {
  approval(e: KernelEvents["approval.requested"]): Promise<{ userIds: string[]; notice: Notice } | null>;
  run(e: KernelEvents["run.finished"]): Promise<{ userIds: string[]; notice: Notice } | null>;
  /** A review item was opened. Optional: a source without it stays quiet about the queue. */
  review?(e: KernelEvents["review.requested"]): Promise<{ userIds: string[]; notice: Notice } | null>;
}

/** The real source: the space's owner, facts from the engine and the space's tables. */
export function createNoticeSource(o: { engine: Pick<Engine, "approvals">; now?: () => number }): NoticeSource {
  const now = o.now ?? Date.now;
  const spaceOf = async (spaceId: string) => {
    const row = await withLandlordDb((db) => getSpace(db, spaceId));
    return row && !row.archivedAt ? row : null;
  };
  const tenant = (s: { id: string; schemaName: string }) => ({ spaceId: s.id, schemaName: s.schemaName });

  return {
    async approval(e) {
      const space = await spaceOf(e.spaceId);
      if (!space) return null;
      const view = await o.engine.approvals.view(spaceRefOf(space), e.approvalId);
      const origin = view.origin;
      const automationId = origin.kind === "automation" ? origin.automationId : null;
      const names = await withSpaceDb(tenant(space), async (db) => ({
        agent: view.agentId ? ((await getAgent(db, view.agentId))?.name ?? null) : null,
        automation: automationId ? ((await getAutomation(db, automationId))?.name ?? null) : null,
      }));
      const notice = approvalNotice({
        spaceId: space.id,
        approvalId: view.id,
        status: view.status,
        originKind: origin.kind,
        automationId,
        automationRunId: origin.kind === "automation" ? origin.automationRunId : null,
        threadId: view.threadId,
        action: view.action,
        agentName: names.agent,
        automationName: names.automation,
        expiresAt: view.expiresAt,
        now: now(),
      });
      return notice ? { userIds: [space.ownerUserId], notice } : null;
    },
    async run(e) {
      if (!e.threadId) return null;
      const space = await spaceOf(e.spaceId);
      if (!space) return null;
      const facts = await withSpaceDb(tenant(space), async (db) => {
        const run = await getRun(db, e.runId);
        const thread = await getThread(db, e.threadId!);
        if (!run || !thread) return null;
        let name: string | null = null;
        if (thread.kind === "routine" && thread.automationId)
          name = (await getAutomation(db, thread.automationId))?.name ?? (thread.title || null);
        else name = (await getAgent(db, run.agentId))?.name ?? null;
        // A child chat's run is quiet like a helper's: the owner hears about children through
        // the lead and the review queue (orchestration design 12.6).
        return { delegated: run.parentRunId !== null || thread.parentThreadId !== null, name };
      });
      if (!facts) return null;
      const notice = runNotice({
        spaceId: space.id,
        threadId: e.threadId,
        state: e.state,
        endReason: e.endReason,
        ...facts,
      });
      return notice ? { userIds: [space.ownerUserId], notice } : null;
    },
    async review(e) {
      const space = await spaceOf(e.spaceId);
      if (!space) return null;
      const facts = await withSpaceDb(tenant(space), async (db) => {
        const item = await getReviewItem(db, e.reviewItemId);
        const child = item ? await getChild(db, item.childId) : null;
        if (!item || !child || item.state !== "open") return null;
        return { title: child.title, reason: item.reasons[0] ?? null };
      });
      if (!facts) return null;
      return {
        userIds: [space.ownerUserId],
        notice: reviewNotice({ spaceId: space.id, reviewItemId: e.reviewItemId, ...facts }),
      };
    },
  };
}
