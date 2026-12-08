/**
 * The arithmetic of a chat scroll, kept apart from the DOM so it can be tested: when the view is
 * "at the bottom" (and should follow new messages), when it is near the top (and should fetch
 * earlier ones), and where to put the scroll after rows were added above so nothing jumps.
 */

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Closer than this to the end counts as "reading the latest": new content keeps you there. */
export const STICK_PX = 96;
/** Further than this from the end, "Jump to latest" shows. */
export const AWAY_PX = 320;
/** Closer than this to the top, the page before is fetched. */
export const LOAD_PX = 480;

export const distanceFromBottom = (m: ScrollMetrics): number =>
  Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);

export const isAtBottom = (m: ScrollMetrics): boolean => distanceFromBottom(m) <= STICK_PX;
export const isAway = (m: ScrollMetrics): boolean => distanceFromBottom(m) > AWAY_PX;
export const isNearTop = (m: ScrollMetrics): boolean => m.scrollTop <= LOAD_PX;

/**
 * Still reading the end after a scroll event? At the end, yes. Away from it, only if the owner was
 * at the end and did not scroll up: content that grew between keeping the end and the event of
 * keeping it (a picture that loaded) moves the end away, and that is not the owner leaving.
 * `before`: the last place measured; null when none was.
 */
export function stillAtEnd(before: ScrollMetrics | null, now: ScrollMetrics, wasAtEnd: boolean): boolean {
  if (isAtBottom(now)) return true;
  return wasAtEnd && before !== null && now.scrollTop >= before.scrollTop;
}

/** The scrollTop that shows the very end. */
export const bottomOf = (m: Pick<ScrollMetrics, "scrollHeight" | "clientHeight">): number =>
  Math.max(0, m.scrollHeight - m.clientHeight);

export interface ScrollChange {
  /** Measured before the content changed. */
  before: ScrollMetrics;
  /** Measured after it changed, before the browser painted. */
  after: Pick<ScrollMetrics, "scrollHeight" | "clientHeight">;
  /** Rows were added above what was showing (an earlier page arrived). */
  prepended: boolean;
  /** The owner was reading the latest when the change came. */
  stuck: boolean;
  /** The rows were replaced altogether (a `/clear` from elsewhere): a new scroll. */
  replaced?: boolean;
}

/**
 * Where the scroll should be after the content changed. Null: leave it alone.
 *
 * - Earlier messages arrived above: move down by exactly what was added, so the message under
 *   the owner's eyes stays under them.
 * - The owner was at the end: stay at the end (a reply streams, a card grows, a picture loads).
 * - The rows were replaced: a new scroll opens at its end, wherever the old one was read.
 * - Otherwise they are reading something older: do not move them.
 */
export function scrollTopAfter(c: ScrollChange): number | null {
  if (c.prepended) {
    const added = c.after.scrollHeight - c.before.scrollHeight;
    return added === 0 ? null : Math.max(0, c.before.scrollTop + added);
  }
  if (c.stuck || c.replaced) return bottomOf(c.after);
  return null;
}

/**
 * Did rows arrive above? True when the row that used to be first is still there, further down.
 * (A different first row with the old one gone is a new scroll: a `/clear`, another thread.)
 */
export function wasPrepended(beforeFirstId: string | null, ids: readonly string[]): boolean {
  if (beforeFirstId === null || ids.length === 0 || ids[0] === beforeFirstId) return false;
  return ids.includes(beforeFirstId);
}

/**
 * Was the scroll replaced altogether? True when the row that used to be first is gone (a `/clear`
 * from another tab or device). Rows added above or below keep it.
 */
export function wasReplaced(beforeFirstId: string | null, ids: readonly string[]): boolean {
  return beforeFirstId !== null && !ids.includes(beforeFirstId);
}
