import { ScrollArea } from "@polvo/ui";
import { useCallback, useLayoutEffect, useRef } from "react";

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
 * to the end sticks again. `revision` changes when there is something new.
 */
export function useStickToBottom(revision: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const onScroll = useCallback(() => {
    if (ref.current) stuck.current = atBottom(ref.current);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [revision]);
  return { ref, onScroll };
}

/**
 * The live transcript: newest at the bottom, the agent's lines under its name and yours under "You".
 * The divider and the room under it belong to a frame that does not scroll, so a line scrolled
 * half out of view is cut a space below the divider, never against it.
 */
export function Transcript({ lines, agentName }: { lines: CallLine[]; agentName: string }) {
  const { ref, onScroll } = useStickToBottom(lines.length);
  return (
    <div className="call-transcript" data-testid="call-transcript">
      <ScrollArea
        ref={ref}
        onScroll={onScroll}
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
              <li key={l.id} className={`call-line call-line--${l.role}`} data-testid="call-line">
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
