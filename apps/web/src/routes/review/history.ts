import { useCallback, useSyncExternalStore } from "react";

import type { QueueKind } from "../../api";

/*
 * What the owner decided on the Review page, kept in this browser, one log per space. The server
 * keeps no history of decisions across approvals, review items, children and proposals that the
 * web can read, so the activity matrix, the streak and the visit's progress come from here: they
 * count decisions taken on this page, in this browser, and say so on the page.
 */

/** One decision: when, on what kind of entry, and how long the entry had waited. */
export interface Decision {
  /** Epoch milliseconds. */
  at: number;
  kind: QueueKind;
  /** Milliseconds from the entry's `since` to the decision. */
  waited: number;
}

const PREFIX = "polvo.review.decided.v1:";
/** The matrix shows 16 weeks; a little more is kept so a week's edge never loses a day. */
const KEEP_MS = 17 * 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 5000;
const EMPTY: readonly Decision[] = Object.freeze([]);

/** When this page load began: the visit's progress counts decisions from here. */
export const VISIT_START = Date.now();

const cache = new Map<string, readonly Decision[]>();
const listeners = new Set<() => void>();

const isDecision = (v: unknown): v is Decision =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as Decision).at === "number" &&
  typeof (v as Decision).kind === "string" &&
  typeof (v as Decision).waited === "number";

function read(spaceId: string): readonly Decision[] {
  const hit = cache.get(spaceId);
  if (hit) return hit;
  let log: readonly Decision[] = EMPTY;
  try {
    const raw = localStorage.getItem(PREFIX + spaceId);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) log = parsed.filter(isDecision);
  } catch {
    /* storage unavailable or garbled: start empty */
  }
  cache.set(spaceId, log);
  return log;
}

/** Keeps what the matrix can show, newest `MAX_ENTRIES` at most. */
export function prune(log: readonly Decision[], now: number): Decision[] {
  return log.filter((d) => d.at > now - KEEP_MS && d.at <= now + 60_000).slice(-MAX_ENTRIES);
}

/** Adds a decision to the space's log. Kept in memory when storage is unavailable. */
export function recordDecision(spaceId: string, decision: Decision): void {
  const next = prune([...read(spaceId), decision], decision.at);
  cache.set(spaceId, next);
  try {
    localStorage.setItem(PREFIX + spaceId, JSON.stringify(next));
  } catch {
    /* storage unavailable: this visit still counts it */
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab decided something: read the log again.
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) {
      cache.clear();
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The space's decision log, and a way to add to it. */
export function useDecisionLog(spaceId: string | null): {
  log: readonly Decision[];
  record: (decision: Decision) => void;
} {
  const log = useSyncExternalStore(
    subscribe,
    () => (spaceId ? read(spaceId) : EMPTY),
    () => EMPTY,
  );
  const record = useCallback(
    (decision: Decision) => {
      if (spaceId) recordDecision(spaceId, decision);
    },
    [spaceId],
  );
  return { log, record };
}

/** Test seam: forget what was read, so the next read goes to storage again. */
export function resetDecisionCache(): void {
  cache.clear();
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
