import type { CallLineDto } from "@polvo/shared";
import { ScrollArea } from "@polvo/ui";

import { formatDate } from "../lib/dates";

import "./call-log.css";

/** Lines past which the transcript scrolls in place instead of growing. */
const SCROLL_AFTER = 8;

/**
 * A finished call's transcript (voice calls plan §7): one line per thing said, with who said it
 * ("You" or the agent's name) and when. The chat's call card unfolds it, and so does a call in the
 * Calls list. A long one scrolls in place with the app's scrollbar.
 */
export function CallLog({ lines, agentName }: { lines: readonly CallLineDto[]; agentName: string }) {
  if (lines.length === 0) return <p className="call-log__empty">Nothing was said on this call.</p>;
  const list = (
    <ol className="call-log" data-testid="call-log">
      {lines.map((l) => (
        <li key={l.id} className={`call-log__line call-log__line--${l.speaker}`}>
          <span className="call-log__who">
            {l.speaker === "agent" ? agentName : "You"}
            <time dateTime={l.at}>{formatDate(l.at, { hour: "2-digit", minute: "2-digit" })}</time>
          </span>
          <span className="call-log__text">{l.text}</span>
        </li>
      ))}
    </ol>
  );
  return lines.length > SCROLL_AFTER ? (
    <ScrollArea maxHeight={320} className="call-log__scroll" tabIndex={0} role="region" aria-label="Transcript">
      {list}
    </ScrollArea>
  ) : (
    list
  );
}
