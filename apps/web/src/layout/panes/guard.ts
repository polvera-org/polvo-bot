import { useSyncExternalStore } from "react";

/**
 * Unsaved text in the panes on stage, and the one question about it (multiplexing blueprint 2.6,
 * rule 5). A pane screen reports through `usePaneDirty`; the pane host reads it for the guard on
 * leaving the tab, and the stage's close actions ask through `ask` before they unmount a pane that
 * holds some. One store per window: only the tab on stage is mounted, so only its panes can be
 * dirty.
 */

/** A question waiting for the owner: what is lost, and what to do on "Leave". */
export interface LeaveQuestion {
  description: string;
  proceed: () => void;
}

interface GuardState {
  /** Pane id to what the question says about it, in the order they became dirty. */
  dirty: ReadonlyMap<string, string>;
  question: LeaveQuestion | null;
}

let state: GuardState = { dirty: new Map(), question: null };
/** True for the moves "Leave" starts: the guard on leaving the tab lets them through. */
let passing = false;
const listeners = new Set<() => void>();

const set = (next: GuardState) => {
  state = next;
  listeners.forEach((l) => l());
};
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
const read = () => state;

/** A pane's unsaved text (`null`: none any more). */
export function reportDirty(leafId: string, description: string | null): void {
  if ((state.dirty.get(leafId) ?? null) === description) return;
  const dirty = new Map(state.dirty);
  if (description === null) dirty.delete(leafId);
  else dirty.set(leafId, description);
  set({ ...state, dirty });
}

/**
 * What the question says when several panes hold unsaved text: the active pane's first, then the
 * others in reading order (`order`), each its own sentence. Panes outside `order` come last, in
 * the order they became dirty. Null when none of them is dirty.
 */
export function describeDirty(
  dirty: ReadonlyMap<string, string>,
  order: readonly string[],
  active: string | null,
): string | null {
  const ids = [...new Set([...(active === null ? [] : [active]), ...order, ...dirty.keys()])];
  const said = ids.flatMap((id) => {
    const d = dirty.get(id);
    return d === undefined ? [] : [d];
  });
  return said.length === 0 ? null : said.join(" ");
}

/** The dirty panes among `leafIds`, in that order. */
export const dirtyAmong = (leafIds: readonly string[]): string[] =>
  leafIds.filter((id) => state.dirty.has(id));

/**
 * Runs `proceed` at once when none of `leafIds` holds unsaved text; else asks first, saying what
 * is lost (active pane first, as `describeDirty`), and runs it on "Leave". The moves `proceed`
 * starts pass the guard on leaving the tab: the owner already answered.
 */
export function ask(leafIds: readonly string[], active: string | null, proceed: () => void): void {
  const description = describeDirty(
    new Map(dirtyAmong(leafIds).map((id) => [id, state.dirty.get(id)!])),
    leafIds,
    active,
  );
  if (description === null) {
    proceed();
    return;
  }
  set({ ...state, question: { description, proceed } });
}

/** The owner's answer to the question: "Leave" runs what asked, "Stay" drops it. */
export function answer(leave: boolean): void {
  const q = state.question;
  if (!q) return;
  set({ ...state, question: null });
  if (!leave) return;
  passing = true;
  try {
    q.proceed();
  } finally {
    // The navigation `proceed` starts checks the guard before it returns; later ones ask again.
    passing = false;
  }
}

/** A move the owner already said "Leave" to is under way. */
export const isPassing = (): boolean => passing;

/** The dirty panes and the open question, following changes. */
export function useGuard(): GuardState {
  return useSyncExternalStore(subscribe, read, read);
}
