import { ScrollArea } from "@polvo/ui";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** One finished line of the call. */
export interface CallLine {
  id: number;
  role: "owner" | "agent";
  text: string;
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

/** What keeps the transcript still: focus in the log. */
function holdsOf() {
  let focused = false;
  return {
    focus: (on: boolean) => {
      focused = on;
    },
    held: () => focused,
  };
}

/**
 * The live transcript: newest at the bottom, the agent's lines under its name and yours under "You".
 * The divider and the room under it belong to a frame that does not scroll, so a line scrolled
 * half out of view is cut a space below the divider, never against it. `captions`: the agent's
 * voice is silenced, so its words are read here: the transcript goes back to the newest line and
 * the agent's latest line is set larger. While focus is anywhere in the log, a new line does not
 * scroll it: what the owner is reading stays in view.
 */
export function Transcript({
  lines,
  agentName,
  captions = false,
}: {
  lines: CallLine[];
  agentName: string;
  captions?: boolean;
}) {
  const [holds] = useState(holdsOf);
  // A new line sticks to the end.
  const { ref, onScroll } = useStickToBottom(lines.length, captions, holds.held);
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
        {lines.length === 0 ? (
          <p className="call-transcript__empty">What you both say shows here.</p>
        ) : (
          <ol className="call-transcript__lines">
            {lines.map((l) => (
              <li
                key={l.id}
                className={`call-line call-line--${l.role}${l.id === latest ? " call-line--latest" : ""}`}
                data-testid="call-line"
              >
                <span className="call-line__who">{l.role === "agent" ? agentName : "You"}</span>
                <span className="call-line__text">{l.text}</span>
              </li>
            ))}
          </ol>
        )}
      </ScrollArea>
    </div>
  );
}
