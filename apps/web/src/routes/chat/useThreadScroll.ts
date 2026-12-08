import { useCallback, useEffect, useLayoutEffect, useRef, useState, type UIEvent } from "react";

import { forgetScroll, recallScroll, rememberScroll } from "./scrollMemory";
import {
  bottomOf,
  distanceFromBottom,
  isAway,
  isNearTop,
  scrollTopAfter,
  stillAtEnd,
  wasPrepended,
  wasReplaced,
  type ScrollMetrics,
} from "./scrollLogic";

const measure = (el: HTMLElement): ScrollMetrics => ({
  scrollTop: el.scrollTop,
  scrollHeight: el.scrollHeight,
  clientHeight: el.clientHeight,
});

export interface ThreadScrollOptions {
  /** Ids of the rows on screen, oldest first. */
  ids: readonly string[];
  /** Changes whenever what is drawn changes (new rows, a streamed word). */
  revision: unknown;
  /** Called when the owner gets near the top and there is more above. */
  onNearTop: (() => void) | null;
  /**
   * Remember where the owner was under this key (the thread id), so the chat opens there again
   * after a switch, while nothing new has arrived. Omit to always open at the end.
   */
  memoryKey?: string;
}

export interface ThreadScroll {
  ref: React.RefObject<HTMLDivElement | null>;
  onScroll: (e: UIEvent<HTMLDivElement>) => void;
  /** The owner scrolled well away from the end: offer "Jump to latest". */
  away: boolean;
  /** Something arrived at the end while they were away. */
  unseen: boolean;
  jumpToLatest: () => void;
  /** Follow the end again (the owner just sent something). */
  stick: () => void;
}

/**
 * Keeps a thread's scroll where a messenger keeps it: opened at the newest message, glued to the
 * end while you are reading the end, left alone while you read something older, and held still
 * when earlier messages are added above. The decisions are in `scrollLogic.ts`; this wires them
 * to the element.
 */
export function useThreadScroll({
  ids,
  revision,
  onNearTop,
  memoryKey,
}: ThreadScrollOptions): ThreadScroll {
  const ref = useRef<HTMLDivElement | null>(null);
  const memory = useRef(memoryKey);
  const stuck = useRef(true);
  const seen = useRef<{
    firstId: string | null;
    lastId: string | null;
    metrics: ScrollMetrics;
  } | null>(null);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const nearTop = useRef(onNearTop);
  useEffect(() => {
    nearTop.current = onNearTop;
  }, [onNearTop]);

  // After every change to the content, before the browser paints.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const firstId = ids[0] ?? null;
    const lastId = ids.at(-1) ?? null;
    const before = seen.current;
    if (!before) {
      // Opened again after a switch, with nothing new since: where the owner left it, not
      // following the end. The scroll event that follows sets `away`.
      const fromBottom = memory.current ? recallScroll(memory.current, lastId) : null;
      if (fromBottom !== null) {
        stuck.current = false;
        el.scrollTop = Math.max(0, bottomOf(el) - fromBottom);
      } else el.scrollTop = bottomOf(el);
    } else {
      const replaced = wasReplaced(before.firstId, ids);
      if (replaced) {
        // A new scroll (cleared elsewhere): what the owner was reading is gone, so is their place.
        stuck.current = true;
        setAway(false);
        setUnseen(false);
        if (memory.current) forgetScroll(memory.current);
      }
      const top = scrollTopAfter({
        before: before.metrics,
        after: el,
        prepended: wasPrepended(before.firstId, ids),
        stuck: stuck.current,
        replaced,
      });
      if (top !== null) el.scrollTop = top;
      if (!stuck.current && lastId !== before.lastId && lastId !== null) setUnseen(true);
    }
    seen.current = { firstId, lastId, metrics: measure(el) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  const hasRows = ids.length > 0;
  // Content that grows on its own (a picture loads, a card opens): stay at the end if we were.
  useEffect(() => {
    const el = ref.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stuck.current) el.scrollTop = bottomOf(el);
      if (seen.current) seen.current.metrics = measure(el);
    });
    observer.observe(content);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasRows]);

  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const m = measure(e.currentTarget);
    stuck.current = stillAtEnd(seen.current?.metrics ?? null, m, stuck.current);
    if (seen.current) seen.current.metrics = m;
    if (memory.current) {
      const lastId = seen.current?.lastId ?? null;
      rememberScroll(
        memory.current,
        stuck.current || !lastId ? null : { fromBottom: distanceFromBottom(m), lastId },
      );
    }
    setAway(isAway(m));
    if (stuck.current) setUnseen(false);
    if (isNearTop(m)) nearTop.current?.();
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = ref.current;
    stuck.current = true;
    setUnseen(false);
    setAway(false);
    if (el) el.scrollTop = bottomOf(el);
  }, []);

  const stick = useCallback(() => {
    stuck.current = true;
    setAway(false);
    setUnseen(false);
    if (memory.current) forgetScroll(memory.current);
    const el = ref.current;
    if (el) el.scrollTop = bottomOf(el);
  }, []);

  return { ref, onScroll, away, unseen, jumpToLatest, stick };
}
