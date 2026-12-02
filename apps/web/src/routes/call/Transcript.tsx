import { ScrollArea } from "@polvo/ui";
import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** One finished line of the call. */
export interface CallLine {
  id: number;
  role: "owner" | "agent";
  text: string;
}

/** Something shown among the lines that nobody said (a helper's row): after line `afterLine`. */
export interface TranscriptAside {
  id: string;
  /** The line it comes after; 0 (or a line not there): before the first. */
  afterLine: number;
}

/** How close to the end (px) still counts as at the end. */
export const STICK_PX = 24;

/** Whether a scroll box is at (or within `STICK_PX` of) its end. */
export function atBottom(
  el: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX;
}

/**
 * Keeps a scroll box at its end as lines come, unless the owner scrolled up to read; scrolling back
 * to the end sticks again. `revision` changes when there is something new. `held`: the owner is in
 * there (something open, focus inside), so nothing moves under them until they leave.
 */
export function useStickToBottom(revision: unknown, pin = false, held?: () => boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  // Pinned (the agent's voice silenced, its lines are the captions): back to the newest line.
  useLayoutEffect(() => {
    if (pin) stuck.current = true;
  }, [pin]);
  const onScroll = useCallback(() => {
    if (ref.current) stuck.current = atBottom(ref.current);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stuck.current && !held?.()) el.scrollTop = el.scrollHeight;
  }, [revision, pin, held]);
  return { ref, onScroll };
}

/** What keeps the transcript still: asides held (open, focus inside), and focus in the log. */
function holdsOf() {
  const asides = new Set<string>();
  let focused = false;
  return {
    hold: (id: string, on: boolean) => {
      if (on) asides.add(id);
      else asides.delete(id);
    },
    focus: (on: boolean) => {
      focused = on;
    },
    held: () => focused || asides.size > 0,
  };
}

/**
 * The live transcript: newest at the bottom, the agent's lines under its name and yours under "You".
 * The divider and the room under it belong to a frame that does not scroll, so a line scrolled
 * half out of view is cut a space below the divider, never against it. `captions`: the agent's
 * voice is silenced, so its words are read here: the transcript goes back to the newest line and
 * the agent's latest line is set larger. `asides` (a helper's row, kept in place for the rest of
 * the call) sit between the lines where they happened; they are not lines, and are not read out as
 * the log changes. While an aside is held (`renderAside`'s `hold`: open, or focus inside) or focus
 * is anywhere in the log, a new line does not scroll it: what the owner opened stays in view.
 */
export function Transcript<A extends TranscriptAside>({
  lines,
  agentName,
  captions = false,
  asides = [],
  renderAside,
}: {
  lines: CallLine[];
  agentName: string;
  captions?: boolean;
  asides?: readonly A[];
  /** Draws an aside; it calls `hold(aside.id, true)` while it is open or has focus inside. */
  renderAside?: (aside: A, hold: (id: string, on: boolean) => void) => ReactNode;
}) {
  const [holds] = useState(holdsOf);
  // A new line or aside sticks to the end; an aside that grows (opened) does not move the scroll.
  const { ref, onScroll } = useStickToBottom(lines.length + asides.length, captions, holds.held);
  const ids = new Set(lines.map((l) => l.id));
  const after = new Map<number, A[]>();
  for (const a of asides) {
    const at = ids.has(a.afterLine) ? a.afterLine : 0;
    after.set(at, [...(after.get(at) ?? []), a]);
  }
  const aside = (a: A) => (
    <li key={`aside:${a.id}`} className="call-aside" aria-live="off">
      {renderAside?.(a, holds.hold)}
    </li>
  );
  const latest = captions ? lines.findLast((l) => l.role === "agent")?.id : undefined;
  return (
    <div
      className="call-transcript"
      data-testid="call-transcript"
      data-captions={captions || undefined}
    >
      <ScrollArea
        ref={ref}
        onScroll={onScroll}
        onFocus={() => holds.focus(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) holds.focus(false);
        }}
        className="call-transcript__scroll"
        role="log"
        aria-label="Transcript"
        aria-live="polite"
        tabIndex={0}
      >
        {lines.length === 0 && asides.length === 0 ? (
          <p className="call-transcript__empty">What you both say shows here.</p>
        ) : (
          <ol className="call-transcript__lines">
            {after.get(0)?.map(aside)}
            {lines.map((l) => (
              <Fragment key={l.id}>
                <li
                  className={`call-line call-line--${l.role}${l.id === latest ? " call-line--latest" : ""}`}
                  data-testid="call-line"
                >
                  <span className="call-line__who">{l.role === "agent" ? agentName : "You"}</span>
                  <span className="call-line__text">{l.text}</span>
                </li>
                {after.get(l.id)?.map(aside)}
              </Fragment>
            ))}
          </ol>
        )}
      </ScrollArea>
    </div>
  );
}
