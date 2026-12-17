import { reviewDecisionRecordInput } from "@polvo/shared";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import {
  ApiError,
  listReviewDecisions,
  postReviewDecisions,
  type QueueEntry,
  type QueueKind,
  type ReviewDecisionAction,
  type ReviewDecisionRecord,
  type ReviewDecisionRecordInput,
} from "../../api";
import { spaceKey } from "../../api/queryClient";
import { getActiveSpaceId } from "../../state/activeSpace";

/*
 * What the owner decided on the Review page, one log per space, kept in the space's database for
 * good (#754, `GET` and `POST /api/review/decisions`). The activity matrix, the streak, the average
 * wait and the visit's progress come from here, so every device shows the same. Only decisions
 * taken on this page are counted. Days are worked out on the client, in local time.
 *
 * A decision goes to an outbox in this browser first (`polvo.review.outbox.v1:<spaceId>`), is
 * counted at once, and leaves the outbox once the server kept it. One the server could not take
 * (offline, a restart) stays and is sent again on the next visit; its id is the client's, so the
 * server keeps it once whatever the retries. A browser that kept the log locally before
 * (`polvo.review.decided.v1:<spaceId>`) sends it once as an import and then forgets it; the
 * server keeps each imported decision once, whatever the devices or tabs that send it.
 */

/** One decision: when, on what kind of entry, and how long the entry had waited. */
export interface Decision {
  /** Epoch milliseconds. */
  at: number;
  kind: QueueKind;
  /** Milliseconds from the entry's `since` to the decision. */
  waited: number;
}

type Taken = Extract<ReviewDecisionRecordInput, { source: "review" }>;

const LEGACY = "polvo.review.decided.v1:";
const OUTBOX = "polvo.review.outbox.v1:";
/** Decisions per request when the outbox is sent again: each carries its entry. */
const OUTBOX_BATCH = 50;
/** And at most this much JSON per request: well under the API's 1 MB body limit. */
const OUTBOX_BATCH_CHARS = 256 * 1024;
/** An old log in one request at most this long (the old log kept 5000). */
const IMPORT_BATCH = 5000;
const EMPTY: readonly Taken[] = Object.freeze([]);
const NO_RECORDS: readonly ReviewDecisionRecord[] = Object.freeze([]);

const outboxes = new Map<string, readonly Taken[]>();
const listeners = new Set<() => void>();
/** Spaces whose outbox is being sent, and those to send again once it is done. */
const sending = new Set<string>();
const again = new Set<string>();
/** Spaces whose old local log is being imported. */
const importing = new Set<string>();

const decisionsKey = (spaceId: string | null) => spaceKey(spaceId, "reviewDecisions");

function readOutbox(spaceId: string): readonly Taken[] {
  const hit = outboxes.get(spaceId);
  if (hit) return hit;
  let box: readonly Taken[] = EMPTY;
  try {
    const raw = localStorage.getItem(OUTBOX + spaceId);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed))
      box = parsed.filter(
        (v): v is Taken =>
          typeof v === "object" && v !== null && (v as Taken).source === "review" && typeof (v as Taken).id === "string",
      );
  } catch {
    /* storage unavailable or garbled: start empty */
  }
  outboxes.set(spaceId, box);
  return box;
}

function writeOutbox(spaceId: string, box: readonly Taken[]): void {
  outboxes.set(spaceId, box);
  try {
    if (box.length === 0) localStorage.removeItem(OUTBOX + spaceId);
    else localStorage.setItem(OUTBOX + spaceId, JSON.stringify(box));
  } catch {
    /* storage unavailable: kept in memory for this visit */
  }
  listeners.forEach((l) => l());
}

/**
 * Reads the log again. A read under way is dropped first: it may have left before the write, and a
 * first read still under way would otherwise be joined rather than started again.
 */
async function readAgain(spaceId: string, qc: QueryClient): Promise<void> {
  const queryKey = decisionsKey(spaceId);
  await qc.cancelQueries({ queryKey });
  await qc.invalidateQueries({ queryKey });
}

/**
 * A refusal that will never pass as it is: a decision that is not one (400), a body too large
 * (413), or not the owner's to record (403). Anything else may pass later.
 */
const refusedFor = (err: unknown): number | null =>
  err instanceof ApiError && (err.status === 400 || err.status === 403 || err.status === 413)
    ? err.status
    : null;

/** The head of the outbox: at most `OUTBOX_BATCH` decisions and `OUTBOX_BATCH_CHARS` of JSON. */
function headOf(box: readonly Taken[]): Taken[] {
  const batch: Taken[] = [];
  let chars = 0;
  for (const d of box) {
    const size = JSON.stringify(d).length;
    if (batch.length === OUTBOX_BATCH || (batch.length > 0 && chars + size > OUTBOX_BATCH_CHARS)) break;
    batch.push(d);
    chars += size;
  }
  return batch;
}

interface Sent {
  /** Out of the outbox: kept by the server, or refused for good. */
  settled: Taken[];
  /** Kept by the server. */
  kept: Taken[];
  /** A failure worth trying again, or the space no longer the active one: stop for this visit. */
  stop: boolean;
}

/**
 * Sends one batch. A batch refused as a whole for its content or its size (400, 413) is sent again
 * one decision at a time, so one bad decision (an old outbox the schema has moved past, a clock a
 * day ahead) or one too large drops alone and the others are kept.
 */
async function sendBatch(spaceId: string, batch: readonly Taken[]): Promise<Sent> {
  try {
    await postReviewDecisions([...batch]);
    return { settled: [...batch], kept: [...batch], stop: false };
  } catch (err) {
    const status = refusedFor(err);
    if (status === null) return { settled: [], kept: [], stop: true };
    if (status === 403 || batch.length === 1) return { settled: [...batch], kept: [], stop: false };
  }
  const out: Sent = { settled: [], kept: [], stop: false };
  for (const d of batch) {
    if (getActiveSpaceId() !== spaceId) return { ...out, stop: true };
    try {
      await postReviewDecisions([d]);
      out.kept.push(d);
    } catch (err) {
      if (refusedFor(err) === null) return { ...out, stop: true };
    }
    out.settled.push(d);
  }
  return out;
}

/** What the server now keeps, as the log lists it. */
const asRecord = (d: Taken): ReviewDecisionRecord => ({
  id: d.id,
  decidedAt: new Date(d.decidedAt).toISOString(),
  kind: d.entry.kind,
  entryId: d.entry.id,
  action: d.action,
  waitedMs: d.waitedMs,
  source: "review",
});

/**
 * Sends the space's outbox, a batch at a time, while the space is the active one (a request goes
 * to the active space). What the server kept, or refused for good, leaves the outbox; any other
 * failure leaves the rest for the next visit.
 */
async function flush(spaceId: string, qc: QueryClient): Promise<void> {
  if (sending.has(spaceId)) {
    again.add(spaceId);
    return;
  }
  sending.add(spaceId);
  try {
    for (;;) {
      const batch = headOf(readOutbox(spaceId));
      if (batch.length === 0 || getActiveSpaceId() !== spaceId) break;
      const { settled, kept, stop } = await sendBatch(spaceId, batch);
      if (kept.length > 0) {
        const key = decisionsKey(spaceId);
        // A read under way may have missed them: read again. Otherwise add them to what was read.
        if (qc.isFetching({ queryKey: key }) > 0) void readAgain(spaceId, qc);
        else
          qc.setQueryData<{ decisions: ReviewDecisionRecord[] }>(key, (old) => {
            if (!old) return old;
            const have = new Set(old.decisions.map((d) => d.id));
            return {
              decisions: [...old.decisions, ...kept.filter((d) => !have.has(d.id)).map(asRecord)],
            };
          });
      }
      if (settled.length > 0) {
        const done = new Set(settled.map((d) => d.id));
        writeOutbox(
          spaceId,
          readOutbox(spaceId).filter((d) => !done.has(d.id)),
        );
      }
      if (stop) break;
    }
  } finally {
    sending.delete(spaceId);
  }
  if (again.delete(spaceId)) await flush(spaceId, qc);
}

/** The old local log's decisions the server would take, as imports. */
function legacyImports(raw: unknown): ReviewDecisionRecordInput[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v: unknown) => {
    if (typeof v !== "object" || v === null) return [];
    const d = v as Partial<Decision>;
    const input = {
      source: "import" as const,
      decidedAt: d.at,
      kind: d.kind,
      waitedMs: typeof d.waited === "number" ? Math.max(0, Math.round(d.waited)) : d.waited,
    };
    return reviewDecisionRecordInput.safeParse(input).success
      ? [input as ReviewDecisionRecordInput]
      : [];
  });
}

/**
 * Sends the old local log of the space once, then removes it. Nothing worth keeping in it: it is
 * removed without a request. A failure keeps it for the next visit; the server keeps each imported
 * decision once, so sending it again (or from another tab or device) adds nothing.
 */
async function importLegacy(spaceId: string, qc: QueryClient): Promise<void> {
  if (importing.has(spaceId) || getActiveSpaceId() !== spaceId) return;
  let raw: string | null;
  try {
    raw = localStorage.getItem(LEGACY + spaceId);
  } catch {
    return; // storage unavailable: nothing was kept here
  }
  if (raw === null) return;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* garbled: nothing to import */
  }
  const all = legacyImports(parsed);
  importing.add(spaceId);
  try {
    for (let i = 0; i < all.length; i += IMPORT_BATCH) {
      if (getActiveSpaceId() !== spaceId) return;
      await postReviewDecisions(all.slice(i, i + IMPORT_BATCH));
    }
    localStorage.removeItem(LEGACY + spaceId);
    if (all.length > 0) await readAgain(spaceId, qc);
  } catch {
    /* kept: tried again on the next visit */
  } finally {
    importing.delete(spaceId);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab decided something, or sent its outbox: read the outbox again.
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(OUTBOX)) {
      outboxes.clear();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * What the owner wrote or picked with a decision: `note`, free text (a send back, a request for
 * changes, a GitHub answer); `choice`, the option picked in a GitHub answer.
 */
export interface DecisionText {
  note?: string;
  choice?: string;
}

/**
 * Whether the server's log is known: `loading` until its first read, `error` when that read failed
 * (nothing to show but what this browser has not sent), `ready` once read. A later read that fails
 * keeps the log read before: it is still `ready`.
 */
export type DecisionLogStatus = "loading" | "error" | "ready";

/**
 * The space's decision log (the server's, plus what this browser has not sent yet), whether the
 * server's part is known (`status`, and `retry` to read it again), and a way to add to it:
 * `record(entry, action, text?)` with the entry as the owner saw it, the button pressed and what
 * the owner wrote or picked with it.
 */
export function useDecisionLog(spaceId: string | null): {
  log: readonly Decision[];
  status: DecisionLogStatus;
  retry: () => void;
  record: (entry: QueueEntry, action: ReviewDecisionAction, text?: DecisionText) => void;
} {
  const qc = useQueryClient();
  const saved = useQuery({
    queryKey: decisionsKey(spaceId),
    queryFn: () => listReviewDecisions(),
    enabled: spaceId !== null,
    // Another device may have decided meanwhile.
    refetchOnWindowFocus: true,
  });
  const pending = useSyncExternalStore(
    subscribe,
    () => (spaceId ? readOutbox(spaceId) : EMPTY),
    () => EMPTY,
  );

  // On each visit: what this browser could not send before, and its old local log.
  useEffect(() => {
    if (!spaceId) return;
    void flush(spaceId, qc);
    void importLegacy(spaceId, qc);
  }, [spaceId, qc]);

  const records = saved.data?.decisions ?? NO_RECORDS;
  const log = useMemo(() => merge(records, pending), [records, pending]);

  const record = useCallback(
    (entry: QueueEntry, action: ReviewDecisionAction, text?: DecisionText) => {
      if (!spaceId) return;
      const at = Date.now();
      const taken: Taken = {
        source: "review",
        id: crypto.randomUUID(),
        decidedAt: at,
        action,
        waitedMs: Math.max(0, at - Date.parse(entry.since)) || 0,
        entry,
        ...(text?.note ? { note: text.note } : {}),
        ...(text?.choice ? { choice: text.choice } : {}),
      };
      writeOutbox(spaceId, [...readOutbox(spaceId), taken]);
      void flush(spaceId, qc);
    },
    [spaceId, qc],
  );
  const status: DecisionLogStatus = saved.data ? "ready" : saved.isError ? "error" : "loading";
  const { refetch } = saved;
  const retry = useCallback(() => void refetch(), [refetch]);
  return { log, status, retry, record };
}

/** The server's log and the outbox as one log, oldest first; a decision in both counts once. */
export function merge(
  records: readonly ReviewDecisionRecord[],
  pending: readonly Taken[],
): Decision[] {
  const have = new Set(records.map((r) => r.id));
  return [
    ...records.map((r) => ({ at: Date.parse(r.decidedAt), kind: r.kind, waited: r.waitedMs })),
    ...pending
      .filter((p) => !have.has(p.id))
      .map((p) => ({ at: p.decidedAt, kind: p.entry.kind, waited: p.waitedMs })),
  ].sort((a, b) => a.at - b.at);
}

/** Test seam: forget what was read and sent, so the next read goes to storage again. */
export function resetDecisionCache(): void {
  outboxes.clear();
  sending.clear();
  again.clear();
  importing.clear();
}

// ---- what the page shows, worked out from the log ----

const DAY_MS = 24 * 60 * 60 * 1000;
/** Weeks of columns in the matrix. */
export const MATRIX_WEEKS = 16;

/** A local calendar day as "YYYY-MM-DD". */
export function dayKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** One square of the matrix: a day and what was decided on it. */
export interface MatrixDay {
  key: string;
  date: Date;
  count: number;
  isToday: boolean;
}

/** How dark a square is, 0 (none) to 4. */
export function levelOf(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 8) return 3;
  return 4;
}

/**
 * The matrix's days, oldest first: whole weeks Sunday to Saturday, the last one ending today, so
 * the columns are weeks and the rows weekdays (`MATRIX_WEEKS` columns).
 */
export function buildMatrix(log: readonly Decision[], now: Date = new Date()): MatrixDay[] {
  const counts = perDay(log);
  const total = (MATRIX_WEEKS - 1) * 7 + now.getDay() + 1;
  const days: MatrixDay[] = [];
  for (let i = total - 1; i >= 0; i--) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = dayKey(date);
    days.push({ key, date, count: counts.get(key) ?? 0, isToday: i === 0 });
  }
  return days;
}

/** Decisions per day key. */
function perDay(log: readonly Decision[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const d of log) {
    const k = dayKey(new Date(d.at));
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/**
 * Days in a row with at least one decision, ending today; a day without any yet today does not
 * break it (it ends yesterday then).
 */
export function streakOf(log: readonly Decision[], now: Date = new Date()): number {
  const days = perDay(log);
  const at = (back: number) =>
    dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back));
  let back = days.has(at(0)) ? 0 : 1;
  let n = 0;
  while (days.has(at(back))) {
    n++;
    back++;
  }
  return n;
}

/** Decisions today and over the last 7 days (today included). */
export function recentCounts(
  log: readonly Decision[],
  now: Date = new Date(),
): { today: number; week: number } {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekStart = midnight - 6 * DAY_MS;
  let today = 0;
  let week = 0;
  for (const d of log) {
    if (d.at >= midnight) today++;
    if (d.at >= weekStart) week++;
  }
  return { today, week };
}

/** How long an entry waited before the owner answered, on average; `null` with no decisions. */
export function averageWait(log: readonly Decision[]): number | null {
  if (log.length === 0) return null;
  return log.reduce((s, d) => s + Math.max(0, d.waited), 0) / log.length;
}

/** "<1m", "11m", "5h", "3d". */
export function formatWait(ms: number): string {
  const min = ms / 60_000;
  if (min < 1) return "<1m";
  if (min < 60) return `${Math.round(min)}m`;
  const h = min / 60;
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}
