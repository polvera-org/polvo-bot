import {
  isTerminalRunState,
  type ApprovalDetail,
  type ApprovalStatus,
  type Card,
  type EndReason,
  type FinalReport,
  type NoticeCode,
  type RunEvent,
  type RunState,
  type SegmentReason,
  type StepKind,
  type ToolDiff,
  type ToolOutput,
} from "@polvo/shared";

import { queueWords } from "../../lib/children";
import { legacyKind, stepWords } from "./steps";

/**
 * What one run looks like on screen. Built by ONE reducer from the run's events, whether they
 * arrive live (SSE) or are read back from the log (history): what streams is what replays.
 *
 * A run is drawn as a turn: the things the agent said and showed (`parts`, in order) and the work
 * it did to get there (`steps`). Each part and step carries the number of the event that began it
 * (`seq`), so the two can be laid out in the order they happened (`turnItems`).
 */

export interface TextPart {
  kind: "text";
  id: string;
  /** The number of the event that began it: its first delta. Later deltas join it in place. */
  seq: number;
  text: string;
  done: boolean;
  at: string;
}
export interface ApprovalPart {
  kind: "approval";
  id: string;
  seq: number;
  /** The tool call that asked, when the run named it. */
  toolCallId: string | null;
  action: string;
  summary: string;
  details: ApprovalDetail[];
  expiresAt: string;
  status: ApprovalStatus;
  at: string;
}
export interface DelegationPart {
  kind: "delegation";
  id: string;
  seq: number;
  toAgentId: string;
  childSessionId: string;
  /** The helper's run, followed for its last action while it works. */
  childRunId: string;
  task: string;
  /** Null while the helper is still at it. */
  state: RunState | null;
  summary: string | null;
  at: string;
}
export interface CardPart {
  kind: "card";
  id: string;
  seq: number;
  card: Exclude<Card, { kind: "approval" }>;
  at: string;
}
export interface NoticePart {
  kind: "notice";
  id: string;
  seq: number;
  code: NoticeCode;
  message: string;
  at: string;
}
/** The program summarised its own context mid-run: a "context tidied up" line. */
export interface CompactedPart {
  kind: "compacted";
  id: string;
  seq: number;
  at: string;
  trigger: "auto" | "manual";
  /** Whole-conversation tokens before; null when nobody reported them. */
  preTokens: number | null;
  /** Whole-conversation tokens after; null until the harness says (the next usage fills it). */
  postTokens: number | null;
  postTokensEstimated: boolean;
}
/**
 * What a lead did with its children in this run: started one (`spawn`), merged one, or sent one
 * to the owner's review queue. Each is a card that opens the child's chat.
 */
export type ChildPart =
  | {
      kind: "child";
      event: "started";
      id: string;
      seq: number;
      childId: string;
      childThreadId: string;
      agentId: string;
      title: string;
      task: string;
      /** `independent` ends as its own pull request; `scratch` has no folder. */
      childKind: "stacked" | "independent" | "scratch";
      branch: string | null;
      at: string;
    }
  | {
      kind: "child";
      event: "merged";
      id: string;
      seq: number;
      childId: string;
      childThreadId: string;
      title: string;
      sha: string;
      files: number;
      additions: number;
      deletions: number;
      at: string;
    }
  | {
      kind: "child";
      event: "review";
      id: string;
      seq: number;
      childId: string;
      childThreadId: string;
      reviewItemId: string;
      title: string;
      pullRequest: boolean;
      reasons: string[];
      files: number;
      lines: number;
      at: string;
    };
export type RunPart =
  | TextPart
  | ApprovalPart
  | DelegationPart
  | CardPart
  | NoticePart
  | CompactedPart
  | ChildPart;

/**
 * A notice that is not part of the answer, kept in the engine's own words: what the run may do
 * (behind the turn's "About this run"), or a request the host allowed without asking (a step).
 */
export interface RunNote {
  id: string;
  /** The event's number in the run: where it happened among the steps. */
  seq: number;
  message: string;
  at: string;
  /** `auto_approved`: the call the host allowed, when the harness named it. Null: not named. */
  toolCallId: string | null;
}

/** One thing the agent did (a tool call), in the owner's words where the tool gave any. */
export interface WorkStep {
  id: string;
  /** The number of the event that started it: steps are listed in this order. */
  seq: number;
  /** The tool's name, fixed at start ("Bash", "Terminal"). */
  name: string;
  origin: "harness" | "app";
  /** What kind of work it is: as the server said, else by its name (stored before kinds). */
  kind: StepKind;
  /** The program's own line for the call, as it last sent it ("Bash pnpm test", "`pnpm test`"). */
  title: string;
  /** The line the owner reads: `title` in plain words (see steps.ts). */
  summary: string;
  /** The latest progress line while it runs. */
  progress: string | null;
  /** What was asked for: the latest the call said. The command is `input.command`. */
  input: unknown;
  /** Every file the call changes. Null: none said. */
  diff: ToolDiff[] | null;
  /** A terminal call's output, once it finished. Null: none kept. */
  output: ToolOutput | null;
  /** Null while running. */
  ok: boolean | null;
  result: string | null;
  error: string | null;
  startedAt: string;
  durationMs: number | null;
  /**
   * A request the host allowed without asking, in full: on the call it named, or on a row of its
   * own when no call says it.
   */
  allowed?: string;
}

export interface RunUsage {
  turns: number;
  /** Money the run spent. A subscription run: only paid tools and helpers. */
  costMicrousd: number;
  estimated: boolean;
  /** A subscription run: what its own work would cost at API prices. Null: pay per use. */
  apiEquivalentMicrousd: number | null;
  contextTokens: number | null;
  contextLimitTokens: number | null;
}

export interface RunView {
  runId: string;
  lastSeq: number;
  status: RunState;
  endReason: EndReason | null;
  /** What went wrong, in plain words, when the run failed. */
  error: string | null;
  parts: RunPart[];
  steps: WorkStep[];
  /** What this run may do and where it works: said behind "About this run", never in the answer. */
  about: RunNote[];
  /** Requests the host allowed without asking. Drawn among the steps (see `workRows`). */
  allowed: RunNote[];
  startedAt: string | null;
  finishedAt: string | null;
  usage: RunUsage | null;
  report: FinalReport | null;
  /** Set on the first run of a new conversation. */
  segment: { reason: SegmentReason; summary: string | null } | null;
  /** Set on the run where a program and model were picked. */
  pick: { harness: string; model: string; source: string; reason: string } | null;
  /** While queued: how many queued runs start first (the newest `run.queue`). Null: not said. */
  queueAhead: number | null;
}

export function newRunView(runId: string, status: RunState = "queued"): RunView {
  return {
    runId,
    lastSeq: 0,
    status,
    endReason: null,
    error: null,
    parts: [],
    steps: [],
    about: [],
    allowed: [],
    startedAt: null,
    finishedAt: null,
    usage: null,
    report: null,
    segment: null,
    pick: null,
    queueAhead: null,
  };
}

/**
 * A notice as the owner reads it, or null when it is not worth a line. Where an agent works is
 * said at the start of a conversation only when it is a folder the owner gave it: "Working in
 * book." The branch it works on is in the changes card, where it means something.
 */
export function noticeWords(code: NoticeCode, message: string): string | null {
  if (code !== "workspace") return message;
  const named = /^Working in (.+) on branch .+\.$/.exec(message);
  if (named) return `Working in ${named[1]}.`;
  return /scratch folder|no workspace/i.test(message) ? null : message;
}

/**
 * Where a notice is shown. `message`: in the turn, as a line the owner should read (it warns, or
 * explains what went wrong or was undone). `about`: what the run may do, behind the turn's quiet
 * "About this run". `steps`: among the run's steps. `never`: the API does not send it.
 * By code, so a new code has to be placed here before it compiles.
 */
export type NoticePlace = "message" | "about" | "steps" | "never";
const NOTICE_PLACE: Readonly<Record<NoticeCode, NoticePlace>> = {
  // Its opening line ("Working in book on branch …") is `about`; see `noticePlace`.
  workspace: "message",
  router_skipped: "never",
  guard_refused: "never",
  commits_folded: "message",
  restart: "message",
  budget_warning: "message",
  harness_note: "message",
  delegation_refused: "message",
  delegation_stopped: "message",
  delegation_interrupted: "message",
  test_db_unavailable: "message",
  autonomy: "about",
  auto_approved: "steps",
};

/** The line that opens a conversation in a folder. The one `workspace` notice that is not news. */
const OPENING = /^Working in .+ on branch .+\./;

export function noticePlace(code: NoticeCode, message: string): NoticePlace {
  if (code === "workspace" && OPENING.test(message)) return "about";
  return NOTICE_PLACE[code];
}

const PAST: Readonly<Record<string, string>> = {
  Run: "Ran",
  Change: "Changed",
  Read: "Read",
  Fetch: "Fetched",
  Search: "Searched",
  Use: "Used",
};

/**
 * A request that was allowed without asking, as something done. The engine words it as the
 * question an approval card asks ("Run a command: Mila wants to run: gh auth status"); nobody
 * was asked, so the step reads "Ran a command: gh auth status".
 */
export function allowedWords(message: string): string {
  const cut = message.indexOf(": ");
  const action = cut === -1 ? message : message.slice(0, cut);
  const summary = cut === -1 ? "" : message.slice(cut + 2);
  const verb = action.split(" ")[0] ?? "";
  const past = PAST[verb] ? `${PAST[verb]}${action.slice(verb.length)}` : action;
  const asked =
    /^.*? wants to (?:run: |change |read |fetch |search the web for |use )([\s\S]*)$/.exec(summary);
  let what = asked?.[1] ?? summary;
  if (asked && verb === "Use") {
    // "wants to use Tidy on notes.md": the tool is already named in the action.
    const name = action.slice(verb.length + 1);
    what = what.startsWith(name) ? what.slice(name.length).replace(/^ on /, "") : what;
  }
  return what ? `${past}: ${what}` : past;
}

const replacePart = (parts: RunPart[], next: RunPart): RunPart[] =>
  parts.map((p) => (p.kind === next.kind && p.id === next.id ? next : p));

const patchStep = (steps: WorkStep[], id: string, patch: Partial<WorkStep>): WorkStep[] =>
  steps.map((s) => (s.id === id ? { ...s, ...patch } : s));

/**
 * Apply one event. Pure, and safe to feed the same event twice or out of a reconnect overlap:
 * an event at or below `lastSeq`, or of another run, changes nothing.
 */
export function applyRunEvent(view: RunView, e: RunEvent): RunView {
  if (e.runId !== view.runId || e.seq <= view.lastSeq) return view;
  const next: RunView = { ...view, lastSeq: e.seq };
  switch (e.type) {
    case "run.status": {
      next.status = e.status;
      if (e.status === "running" && !view.startedAt) next.startedAt = e.at;
      if (isTerminalRunState(e.status)) {
        next.finishedAt = e.at;
        next.endReason = e.endReason ?? null;
        if (e.error) next.error = e.error;
        // Whatever was still streaming is as done as it will get.
        next.parts = view.parts.map((p) =>
          p.kind === "text" && !p.done ? { ...p, done: true } : p,
        );
      }
      return next;
    }
    case "segment.started":
      next.segment = { reason: e.reason, summary: e.summary ?? null };
      return next;
    case "router.picked":
      next.pick = { harness: e.harness, model: e.model, source: e.source, reason: e.reason };
      return next;
    case "text.delta": {
      const found = view.parts.find((p) => p.kind === "text" && p.id === e.messageId);
      next.parts =
        found && found.kind === "text"
          ? replacePart(view.parts, { ...found, text: found.text + e.text })
          : [
              ...view.parts,
              { kind: "text", id: e.messageId, seq: e.seq, text: e.text, done: false, at: e.at },
            ];
      return next;
    }
    case "text.done": {
      const found = view.parts.find((p) => p.kind === "text" && p.id === e.messageId);
      if (found && found.kind === "text")
        next.parts = replacePart(view.parts, { ...found, done: true });
      return next;
    }
    case "tool.started":
      next.steps = [
        ...view.steps.filter((s) => s.id !== e.toolCallId),
        {
          id: e.toolCallId,
          seq: e.seq,
          name: e.name,
          origin: e.origin,
          kind: e.kind ?? legacyKind(e.name, e.origin),
          title: e.summary,
          // In the owner's words, whatever the program called it (see steps.ts). A run stored
          // before kinds is worded by the name, as it always was.
          summary: stepWords({
            name: e.name,
            origin: e.origin,
            summary: e.summary,
            input: e.input,
            ...(e.kind ? { kind: e.kind } : {}),
          }),
          progress: null,
          input: e.input ?? null,
          diff: e.diff ?? null,
          output: null,
          ok: null,
          result: null,
          error: null,
          startedAt: e.at,
          durationMs: null,
        },
      ];
      return next;
    case "tool.updated": {
      // What the call learned after it started: each field said replaces the step's, the rest
      // stay. Only producers that know kinds send updates, so the words go by the kind.
      const step = view.steps.find((s) => s.id === e.toolCallId);
      if (!step) return next;
      const kind = e.kind ?? step.kind;
      const title = e.summary ?? step.title;
      const input = e.input !== undefined ? e.input : step.input;
      next.steps = patchStep(view.steps, e.toolCallId, {
        kind,
        title,
        input,
        summary: stepWords({ name: step.name, origin: step.origin, summary: title, input, kind }),
        ...(e.diff !== undefined ? { diff: e.diff } : {}),
      });
      return next;
    }
    case "tool.progress":
      next.steps = patchStep(view.steps, e.toolCallId, { progress: e.message });
      return next;
    case "tool.finished": {
      const step = view.steps.find((s) => s.id === e.toolCallId);
      if (!step) return next;
      next.steps = patchStep(view.steps, e.toolCallId, {
        ok: e.ok,
        result: e.summary ?? null,
        error: e.error ?? null,
        durationMs: e.durationMs ?? Math.max(0, Date.parse(e.at) - Date.parse(step.startedAt)),
        output: e.output ?? null,
      });
      return next;
    }
    case "approval.requested":
      next.parts = [
        ...view.parts.filter((p) => !(p.kind === "approval" && p.id === e.approvalId)),
        {
          kind: "approval",
          id: e.approvalId,
          seq: e.seq,
          toolCallId: e.toolCallId ?? null,
          action: e.action,
          summary: e.summary,
          details: e.details ?? [],
          expiresAt: e.expiresAt,
          status: "pending",
          at: e.at,
        },
      ];
      return next;
    case "approval.resolved": {
      const found = view.parts.find((p) => p.kind === "approval" && p.id === e.approvalId);
      if (found && found.kind === "approval")
        next.parts = replacePart(view.parts, { ...found, status: e.status });
      return next;
    }
    case "delegation.started":
      next.parts = [
        ...view.parts,
        {
          kind: "delegation",
          id: e.delegationId,
          seq: e.seq,
          toAgentId: e.toAgentId,
          childSessionId: e.childSessionId,
          childRunId: e.childRunId,
          task: e.task,
          state: null,
          summary: null,
          at: e.at,
        },
      ];
      return next;
    case "delegation.finished": {
      const found = view.parts.find((p) => p.kind === "delegation" && p.id === e.delegationId);
      if (found && found.kind === "delegation")
        next.parts = replacePart(view.parts, { ...found, state: e.state, summary: e.summary });
      return next;
    }
    case "run.queue":
      next.queueAhead = e.ahead;
      return next;
    case "child.started":
      next.parts = [
        ...view.parts,
        {
          kind: "child",
          event: "started",
          id: `${e.runId}:${e.seq}`,
          seq: e.seq,
          childId: e.childId,
          childThreadId: e.childThreadId,
          agentId: e.agentId,
          title: e.title,
          task: e.task,
          childKind: e.kind,
          branch: e.branch,
          at: e.at,
        },
      ];
      return next;
    case "child.merged":
      next.parts = [
        ...view.parts,
        {
          kind: "child",
          event: "merged",
          id: `${e.runId}:${e.seq}`,
          seq: e.seq,
          childId: e.childId,
          childThreadId: e.childThreadId,
          title: e.title,
          sha: e.sha,
          files: e.files,
          additions: e.additions,
          deletions: e.deletions,
          at: e.at,
        },
      ];
      return next;
    case "review.requested":
      next.parts = [
        ...view.parts,
        {
          kind: "child",
          event: "review",
          id: `${e.runId}:${e.seq}`,
          seq: e.seq,
          childId: e.childId,
          childThreadId: e.childThreadId,
          reviewItemId: e.reviewItemId,
          title: e.title,
          pullRequest: e.kind === "pull_request",
          reasons: e.reasons,
          files: e.files,
          lines: e.lines,
          at: e.at,
        },
      ];
      return next;
    case "card":
      // An approval card is drawn from the approval itself, never twice.
      if (e.card.kind === "approval") return next;
      next.parts = [
        ...view.parts,
        { kind: "card", id: `${e.runId}:${e.seq}`, seq: e.seq, card: e.card, at: e.at },
      ];
      return next;
    case "usage.request":
      break;
    case "usage":
      if (e.contextTokens !== undefined) {
        // A harness that reports the context right after a compaction (Claude ACP's usage_update).
        const at = view.parts.findLastIndex((p) => p.kind === "compacted");
        const part = view.parts[at];
        if (part && part.kind === "compacted" && part.postTokens === null) {
          next.parts = view.parts.map((p, i) => (i === at ? { ...part, postTokens: e.contextTokens as number } : p));
        }
      }
      next.usage = {
        turns: e.turns,
        costMicrousd: e.costMicrousd,
        estimated: e.estimated,
        apiEquivalentMicrousd: e.apiEquivalentMicrousd ?? null,
        contextTokens: e.contextTokens ?? null,
        contextLimitTokens: e.contextLimitTokens ?? null,
      };
      return next;
    case "context.compacted":
      next.parts = [
        ...view.parts,
        {
          kind: "compacted",
          id: `${e.runId}:${e.seq}`,
          seq: e.seq,
          at: e.at,
          trigger: e.trigger,
          // The last report, unless it is already the size after (Codex reports it inside).
          preTokens:
            e.preTokens ??
            (view.usage?.contextTokens != null && view.usage.contextTokens !== e.postTokens
              ? view.usage.contextTokens
              : null),
          postTokens: e.postTokens ?? null,
          postTokensEstimated: e.postTokensEstimated ?? false,
        },
      ];
      return next;
    case "notice": {
      const message = noticeWords(e.code, e.message);
      // Nothing worth saying (an agent with no folder works in its own: that is the default).
      if (message === null) return next;
      const place = noticePlace(e.code, e.message);
      if (place === "never") return next;
      if (place !== "message") {
        // Kept in full, in the engine's words: this is the one place the whole text is read.
        const note: RunNote = {
          id: `${e.runId}:${e.seq}`,
          seq: e.seq,
          message: e.message,
          at: e.at,
          toolCallId: e.toolCallId ?? null,
        };
        if (place === "about") next.about = [...view.about, note];
        else next.allowed = [...view.allowed, note];
        return next;
      }
      next.parts = [
        ...view.parts,
        { kind: "notice", id: `${e.runId}:${e.seq}`, seq: e.seq, code: e.code, message, at: e.at },
      ];
      return next;
    }
    case "report":
      next.report = e.report;
      return next;
    case "error":
      // Kept for the failure card; the terminal status carries the plain-words version.
      if (!view.error) next.error = e.message;
      return next;
  }
  return next;
}

/** A finished run, read back from its log. Same reducer as the live view. */
export function replayRun(runId: string, events: readonly RunEvent[]): RunView {
  let view = newRunView(runId);
  for (const e of events) view = applyRunEvent(view, e);
  return view;
}

export const isRunning = (view: RunView): boolean => !isTerminalRunState(view.status);

export const pendingApproval = (view: RunView): ApprovalPart | null => {
  const found = view.parts.find((p) => p.kind === "approval" && p.status === "pending");
  return found && found.kind === "approval" ? found : null;
};

export interface Activity {
  /** `waiting`: on the owner or a helper. `working`: a step is running. `writing`: text streams. */
  tone: "starting" | "working" | "writing" | "waiting";
  label: string;
}

/**
 * The one calm line of a run in flight: what the agent is doing right now, never a list.
 * `helperName` turns an agent id into a name for "Waiting for …".
 */
export function activityOf(
  view: RunView,
  helperName: (agentId: string) => string = () => "a helper",
): Activity | null {
  if (!isRunning(view)) return null;
  // Waiting for a run slot: how far back, once the run says.
  if (view.status === "queued")
    return {
      tone: "starting",
      label: view.queueAhead === null ? "Getting ready…" : queueWords(view.queueAhead),
    };
  if (pendingApproval(view)) return { tone: "waiting", label: "Needs your OK" };
  const helper = view.parts.find((p) => p.kind === "delegation" && p.state === null);
  if (helper && helper.kind === "delegation")
    return { tone: "waiting", label: `Waiting for ${helperName(helper.toAgentId)}` };
  const open = [...view.steps].reverse().find((s) => s.ok === null);
  if (open) return { tone: "working", label: open.progress ?? open.summary };
  const last = view.parts.at(-1);
  if (last?.kind === "text" && !last.done) return { tone: "writing", label: "Writing…" };
  return { tone: "working", label: "Thinking…" };
}

/**
 * What a run did last, for the one line a helper shows while it works: what it waits on (your OK,
 * a helper of its own), else its newest step in the owner's words (`activityOf`'s wording), done
 * or not. Null before its first step.
 */
export function lastActionOf(
  view: RunView,
  helperName: (agentId: string) => string = () => "a helper",
): string | null {
  const now = activityOf(view, helperName);
  if (now?.tone === "waiting") return now.label;
  const last = view.steps.at(-1);
  if (!last) return null;
  return last.ok === null ? (last.progress ?? last.summary) : last.summary;
}

/** How long the run took (or has taken so far, given `now`), in ms. Null before it started. */
export function runDurationMs(view: RunView, now?: number): number | null {
  if (view.report && isTerminalRunState(view.status)) return view.report.durationMs;
  if (!view.startedAt) return null;
  const end = view.finishedAt ? Date.parse(view.finishedAt) : now;
  return end === undefined ? null : Math.max(0, end - Date.parse(view.startedAt));
}

/** "42s", "3 min", "1 h 5 min". */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return "under a second";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}

/** "about $0.42", "$1.20", "less than 1¢". Cost in millionths of a dollar. */
export function formatCost(microusd: number, estimated = false): string {
  const usd = microusd / 1_000_000;
  if (usd > 0 && usd < 0.01) return "less than 1¢";
  const text = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(usd);
  return estimated ? `about ${text}` : text;
}

/**
 * What a run cost, for the line under its steps. Pay per use: "about $0.42". A subscription run is
 * never "spent": "Subscription · about $1.20 API-equivalent", plus whatever paid tools and helpers
 * did cost. Null when there is nothing to say.
 */
export function costLine(usage: RunUsage): string | null {
  const paid = usage.costMicrousd > 0 ? formatCost(usage.costMicrousd, usage.estimated) : null;
  if (usage.apiEquivalentMicrousd === null) return paid;
  const parts = [
    usage.apiEquivalentMicrousd > 0
      ? `Subscription · ${formatCost(usage.apiEquivalentMicrousd, true)} API-equivalent`
      : "Subscription",
  ];
  if (paid) parts.push(`${paid} for paid tools and helpers`);
  return parts.join(" · ");
}

/** What a step was asked for, where the program said: its command, file, address or search. */
function subjectOf(step: WorkStep): string | null {
  const input = step.input;
  if (typeof input !== "object" || input === null) return null;
  const fields: Record<string, unknown> = { ...input };
  for (const key of ["command", "file_path", "path", "url", "query"]) {
    const value = fields[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

/** The kind of work an allowed request was, by the verb the engine words it with. */
const ALLOWED_KINDS: Readonly<Record<string, StepKind>> = {
  Run: "terminal",
  Change: "edit",
  Read: "read",
  Fetch: "web",
  Search: "web",
  Use: "app",
};

/**
 * Every row of a run's steps, in the order they happened: its tool calls, and the requests the
 * host allowed without asking that no tool call already stands for. A request that names its call
 * (`toolCallId`) is folded into that call's row, which keeps the request's text (`allowed`). One
 * that names none (a run stored before ids, a harness that does not say) is matched by text: the
 * step's own command, file or address found in it, cut at 250 characters as the engine cuts those
 * at 300; then the step is the row and the request adds nothing. Only a request that matches
 * neither is a row of its own.
 */
export function workRows(view: RunView): WorkStep[] {
  if (view.allowed.length === 0) return view.steps;
  const ids = new Set(view.steps.map((s) => s.id));
  const named = new Map<string, RunNote>();
  for (const note of view.allowed)
    if (note.toolCallId !== null && ids.has(note.toolCallId) && !named.has(note.toolCallId))
      named.set(note.toolCallId, note);
  const steps =
    named.size === 0
      ? view.steps
      : view.steps.map((s) => {
          const note = named.get(s.id);
          return note ? { ...s, allowed: note.message } : s;
        });
  const subjects = view.steps
    .map(subjectOf)
    .filter((s): s is string => s !== null)
    .map((s) => s.slice(0, 250));
  const extra = view.allowed
    .filter((note) => note.toolCallId === null || !ids.has(note.toolCallId))
    .filter((note) => !subjects.some((s) => note.message.includes(s)))
    .map(
      (note): WorkStep => ({
        id: note.id,
        seq: note.seq,
        name: "",
        origin: "harness",
        kind: ALLOWED_KINDS[note.message.split(" ")[0] ?? ""] ?? "other",
        title: "",
        summary: allowedWords(note.message),
        progress: null,
        input: null,
        diff: null,
        output: null,
        ok: true,
        result: null,
        error: null,
        startedAt: note.at,
        durationMs: null,
        allowed: note.message,
      }),
    );
  if (extra.length === 0) return steps;
  return [...steps, ...extra].sort((a, b) => a.seq - b.seq);
}

/** One thing in a turn: something the agent said or showed, or a row of its work. */
export type TurnItem =
  | { kind: "part"; seq: number; part: RunPart }
  | { kind: "step"; seq: number; step: WorkStep };

/**
 * A turn's parts and work rows (`workRows`) in the order they happened, by the number of the event
 * that began each. A text part sits where its first delta came, so a step between two messages
 * sits between their words.
 */
export function turnItems(view: RunView): TurnItem[] {
  const items: TurnItem[] = [
    ...view.parts.map((part): TurnItem => ({ kind: "part", seq: part.seq, part })),
    ...workRows(view).map((step): TurnItem => ({ kind: "step", seq: step.seq, step })),
  ];
  return items.sort((a, b) => a.seq - b.seq);
}

/**
 * The receipt a finished run leaves at its foot, when it did any work: "Worked 42s". Its steps are
 * rows in the turn already, so they are not counted again here. Null: no work to account for.
 */
export function workLine(view: RunView): string | null {
  if (workRows(view).length === 0) return null;
  const ms = runDurationMs(view);
  const verb =
    view.status !== "cancelled"
      ? "Worked"
      : view.endReason === "shutdown"
        ? "Ended by a restart after"
        : "Stopped after";
  if (ms !== null) return `${verb} ${formatDuration(ms)}`;
  return view.status === "cancelled" ? "Stopped" : "Worked";
}

/**
 * The line under a stopped turn that has no work line: who stopped it. A turn the app's restart
 * ended (`shutdown`) is not the owner's Stop; its restart notice says so, and a turn stored
 * before the engine wrote that notice gets the same sentence here. Null: nothing to add.
 */
export function stoppedLine(view: RunView): string | null {
  if (view.status !== "cancelled" || workLine(view) !== null) return null;
  if (view.endReason !== "shutdown") return "You stopped this.";
  const noticed = view.parts.some((p) => p.kind === "notice" && p.code === "restart");
  return noticed ? null : "The app restarted while this run was active.";
}
