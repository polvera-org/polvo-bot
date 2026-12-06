import type {
  AutomationRunDto,
  CallCard,
  ChildNoteCard,
  CompactionNumbers,
  MessageDto,
  RunDto,
  RunEvent,
  RunMemoryDto,
  SessionDetail,
  ThreadDividerReason,
  ThreadItem,
  ThreadTranscript,
} from "@polvo/shared";

import { newRunView, replayRun, type RunView } from "./run";

/**
 * A thread never ends, so it is read in pages, newest first. `History` is everything read so far,
 * oldest first: the newest page (refetched whenever something happens) merged with the earlier
 * pages the owner scrolled up to.
 */
export interface History {
  items: ThreadItem[];
  runs: Record<string, RunDto>;
  events: Record<string, RunEvent[]>;
  /** Cursor of the page before the oldest one held. Null: the top of the thread is here. */
  prevCursor: string | null;
  /** `thread.clearedAt` these pages were read under; a `/clear` makes them all stale. */
  clearedAt: string | null;
}

type Page = Pick<ThreadTranscript, "items" | "runs" | "events" | "prevCursor" | "thread">;

function withPage(h: Pick<History, "runs" | "events">, page: Pick<Page, "runs" | "events">) {
  const runs = { ...h.runs };
  for (const r of page.runs) runs[r.id] = r;
  const events = { ...h.events };
  const fresh: Record<string, RunEvent[]> = {};
  for (const e of page.events) (fresh[e.runId] ??= []).push(e);
  for (const [runId, list] of Object.entries(fresh)) {
    // Keep the array we already replayed when nothing was added, so memoised turns stay put.
    if (events[runId]?.length !== list.length) events[runId] = list;
  }
  return { runs, events };
}

const fromPage = (page: Page): History => ({
  items: page.items,
  ...withPage({ runs: {}, events: {} }, page),
  prevCursor: page.prevCursor,
  clearedAt: page.thread.clearedAt,
});

/**
 * Fold the newest page into what is held. Everything from the page's first item on is replaced by
 * the page (so a message that was taken back disappears); what is before it stays. If the page no
 * longer touches what is held (a `/clear`, or more than a page arrived at once), start over from
 * the page: earlier messages are one scroll away again.
 */
export function mergeTail(held: History | null, tail: Page): History {
  if (!held || held.clearedAt !== tail.thread.clearedAt) return fromPage(tail);
  const first = tail.items[0];
  if (!first) return held.items.length === 0 ? { ...held, ...withPage(held, tail) } : fromPage(tail);
  const at = held.items.findIndex((i) => i.id === first.id);
  if (at === -1) return fromPage(tail);
  return {
    items: [...held.items.slice(0, at), ...tail.items],
    ...withPage(held, tail),
    // At index 0 the held scroll starts where the page does, and the page knows what is above.
    prevCursor: at === 0 ? tail.prevCursor : held.prevCursor,
    clearedAt: held.clearedAt,
  };
}

/** Put an earlier page above what is held. Items already held are not repeated. */
export function mergeOlder(held: History, page: Page): History {
  if (held.clearedAt !== page.thread.clearedAt) return held;
  const have = new Set(held.items.map((i) => i.id));
  return {
    items: [...page.items.filter((i) => !have.has(i.id)), ...held.items],
    ...withPage(held, page),
    prevCursor: page.prevCursor,
    clearedAt: held.clearedAt,
  };
}

/** A piece of handed-off work has no pages: its whole transcript is one history. */
export function historyOfSession(detail: SessionDetail): History {
  const finished = new Set(
    detail.runs.filter((r) => r.id !== detail.activeRun?.id).map((r) => r.id),
  );
  return {
    items: detail.messages.map((message) => ({
      kind: "message" as const,
      id: message.id,
      at: message.createdAt,
      segmentIndex: detail.session.segmentIndex,
      message,
    })),
    ...withPage(
      { runs: {}, events: {} },
      { runs: detail.runs, events: detail.events.filter((e) => finished.has(e.runId)) },
    ),
    prevCursor: null,
    clearedAt: null,
  };
}

/* ---- the scroll: history + the run in flight, as rows to draw ---- */

/** A bubble's place in a run of bubbles from the same side: decides tail and spacing. */
export interface Grouping {
  first: boolean;
  last: boolean;
}

export type Row =
  | { kind: "day"; id: string; at: string }
  | { kind: "hidden"; id: string }
  | {
      kind: "divider";
      id: string;
      at: string;
      reason: ThreadDividerReason | "compact-self";
      compaction?: CompactionNumbers;
      /** `handover`: what the chat continues on. */
      handover?: { harness: string | null; model: string | null; workspaceName: string | null };
    }
  | ({ kind: "message"; id: string; at: string; message: MessageDto } & Grouping)
  | {
      kind: "turn";
      id: string;
      at: string;
      run: RunView;
      live: boolean;
      /** The message that started the run; null for a run news about children woke. */
      prompt: MessageDto | null;
      /** The conversation the run belongs to (whose changes it can keep). */
      sessionId: string | null;
      /** What the run changed in its agent's memory; null when nothing. */
      memory: RunMemoryDto | null;
    }
  | { kind: "routine"; id: string; at: string; run: AutomationRunDto; summary: string | null }
  | { kind: "note"; id: string; at: string; note: ChildNoteCard }
  /** A voice call that ended: its card, with the message's text for a call deleted since. */
  | {
      kind: "call";
      id: string;
      at: string;
      agentId: string;
      card: CallCard;
      text: string;
      gone: boolean;
    };

/** Messages from the same side this close together read as one thought. */
export const GROUP_WINDOW_MS = 5 * 60_000;

const dayOf = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

const replays = new WeakMap<RunEvent[], RunView>();
/** Replay a finished run once per event list; scrolling and typing never redo it. */
function replayOnce(runId: string, events: RunEvent[]): RunView {
  let view = replays.get(events);
  if (!view) {
    view = replayRun(runId, events);
    replays.set(events, view);
  }
  return view;
}

export interface TimelineInput {
  history: History;
  /** The run being streamed, drawn from its live view instead of the log. */
  live: RunView | null;
}

/**
 * Rows of the scroll, oldest first: day lines, dividers, bubbles, and after each prompt the turn
 * of the run it started. A message still waiting its turn has no run and no turn yet.
 */
export function buildTimeline({ history, live }: TimelineInput): Row[] {
  const rows: Row[] = [];
  if (history.clearedAt && history.prevCursor === null) rows.push({ kind: "hidden", id: "hidden" });
  let day = "";
  const pushDay = (at: string) => {
    const d = dayOf(at);
    if (d !== day) {
      day = d;
      rows.push({ kind: "day", id: `day:${d}`, at });
    }
  };

  // Every run is drawn once: under the message or the note that started it, or, failing that, at
  // its place in time, so the agent's answer is never lost (news about children wakes the lead
  // with no message of the owner's).
  const drawn = new Set<string>();
  const turnOf = (runId: string, at: string, prompt: MessageDto | null): Row | null => {
    if (drawn.has(runId)) return null;
    const run = history.runs[runId];
    const view =
      live?.runId === runId
        ? live
        : history.events[runId]
          ? replayOnce(runId, history.events[runId])
          : run
            ? // Known but not replayable yet (it just started): an empty turn in its real state.
              newRunView(run.id, run.status)
            : null;
    if (!view) return null;
    drawn.add(runId);
    return {
      kind: "turn",
      id: `turn:${runId}`,
      at: view.startedAt ?? at,
      run: view,
      live: live?.runId === runId,
      prompt,
      sessionId: prompt?.sessionId ?? run?.sessionId ?? null,
      memory: run?.memory ?? null,
    };
  };

  for (const item of history.items) {
    pushDay(item.at);
    if (item.kind === "divider") {
      rows.push({
        kind: "divider",
        id: item.id,
        at: item.at,
        reason: item.reason,
        ...(item.compaction ? { compaction: item.compaction } : {}),
        ...(item.handover ? { handover: item.handover } : {}),
      });
      continue;
    }
    if (item.kind === "routine_run") {
      rows.push({ kind: "routine", id: item.id, at: item.at, run: item.run, summary: item.summary });
      continue;
    }
    // News about a lead's children (a report, a review decision): one card, a line per child.
    if (item.kind === "child_note") {
      rows.push({ kind: "note", id: item.id, at: item.at, note: item.note });
      const woke = item.runId ? turnOf(item.runId, item.at, null) : null;
      if (woke) rows.push(woke);
      continue;
    }
    if (item.kind === "call") {
      rows.push({
        kind: "call",
        id: item.id,
        at: item.at,
        agentId: item.agentId,
        card: item.card,
        text: item.text,
        gone: item.gone,
      });
      continue;
    }
    const { message } = item;
    rows.push({ kind: "message", id: item.id, at: item.at, message, first: true, last: true });
    const turn = message.runId ? turnOf(message.runId, item.at, message) : null;
    if (turn) rows.push(turn);
  }

  // The run in flight is always on screen, even when no item above claims it yet.
  if (live && !drawn.has(live.runId)) {
    const turn = turnOf(live.runId, live.startedAt ?? new Date().toISOString(), null);
    if (turn) rows.push(turn);
  }

  // Group neighbouring bubbles from the same author.
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind !== "message") continue;
    const prev = rows[i - 1];
    const next = rows[i + 1];
    const joins = (other: Row | undefined) =>
      other?.kind === "message" &&
      other.message.author === row.message.author &&
      other.message.status === row.message.status &&
      Math.abs(Date.parse(other.at) - Date.parse(row.at)) <= GROUP_WINDOW_MS;
    row.first = !joins(prev);
    row.last = !joins(next);
  }
  return rows;
}

/**
 * The ids the scroll is anchored on (`useThreadScroll`): what was said and done, without the day
 * lines and the cleared marker. Those are named by date and kind, so the same one can head two
 * different scrolls (cleared twice in a day) or the same scroll before and after an earlier page.
 */
export const scrollIds = (rows: readonly Row[]): string[] =>
  rows.filter((r) => r.kind !== "day" && r.kind !== "hidden").map((r) => r.id);

/** Messages of the thread still waiting their turn, oldest first. */
export const queuedMessages = (history: History): MessageDto[] =>
  history.items.flatMap((i) =>
    i.kind === "message" && i.message.status === "queued" ? [i.message] : [],
  );
