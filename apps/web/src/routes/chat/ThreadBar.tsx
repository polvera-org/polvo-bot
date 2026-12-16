import { useSyncExternalStore } from "react";

import { CaretLeftIcon } from "@phosphor-icons/react/dist/csr/CaretLeft";
import { Button, Icon, StatusPill, TypingDots, type StatusTone as PillTone } from "@polvo/ui";

import type { StatusTone } from "./ThreadScreen";

/**
 * The chat's own controls, now that it has no header of its own on wide screens: they sit at the
 * end of the shell's top bar (docs/plans/chat-shell.design.md, section 1). On a phone the chat
 * keeps one header row, with the same words in its sub-line.
 */

/** The state in words, or null while idle: nothing to report is said by saying nothing. */
export function barStatus(a: {
  tone: StatusTone;
  gone: boolean;
  reconnecting: boolean;
  paused: boolean;
  compacting: boolean;
}): { tone: PillTone; words: string } | null {
  if (a.gone) return { tone: "quiet", words: "Deleted" };
  if (a.reconnecting) return { tone: "quiet", words: "Reconnecting…" };
  switch (a.tone) {
    case "working":
      return { tone: "working", words: a.compacting ? "Compacting…" : "Working" };
    case "needs":
      return { tone: "needs", words: "Needs your OK" };
    case "failed":
      return { tone: "failed", words: "Couldn't finish" };
    case "plain":
      return a.paused ? { tone: "quiet", words: "Paused" } : null;
  }
}

/**
 * Under 480px the header's row has no room for a status word beside its buttons (#726): the
 * sub-line moves to its own line under the bar (`Screen`'s `belowBar`). From 480px it stays in the
 * row. Without `matchMedia` (a test's jsdom) it stays in the row.
 */
export const NARROW_PHONE_QUERY = "(max-width: 479px)";
const canMatch = () => typeof window !== "undefined" && typeof window.matchMedia === "function";
function subscribeNarrow(onChange: () => void): () => void {
  if (!canMatch()) return () => undefined;
  const list = window.matchMedia(NARROW_PHONE_QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}
export function useIsNarrowPhone(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => canMatch() && window.matchMedia(NARROW_PHONE_QUERY).matches,
    () => false,
  );
}

/** The status in the top bar: the kit's pill. Hidden under 1100px (the tab's mark says it). */
export function ThreadStatus({ status }: { status: ReturnType<typeof barStatus> }) {
  if (!status) return null;
  return (
    <StatusPill tone={status.tone} className="thread-status" data-testid="thread-status">
      {status.words}
    </StatusPill>
  );
}

/**
 * The phone's sub-line under the agent's name: the chat's own title (not on the main chat), then
 * the status. Never the agent's description.
 */
export function PhoneSubLine({
  title,
  status,
  tone,
}: {
  title: string | null;
  status: ReturnType<typeof barStatus>;
  tone: StatusTone;
}) {
  if (!title && !status) return null;
  return (
    <span className={`thread-sub thread-sub--${status ? tone : "plain"}`} data-tone={tone}>
      {title ? <span className="thread-sub__where">{title}</span> : null}
      {title && status ? <span className="thread-sub__dot">·</span> : null}
      {status?.tone === "working" ? <TypingDots label="" /> : null}
      {status ? <span className="thread-sub__status">{status.words}</span> : null}
    </span>
  );
}

/** A child's way back to the lead's chat, first in the bar, named after it. */
export function ParentLink({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="on-band thread-parent"
      leadingIcon={<Icon icon={CaretLeftIcon} size={16} />}
      aria-label={`Back to ${name}`}
      title={`Back to ${name}`}
      data-testid="parent-link"
      onClick={onClick}
    >
      <span className="thread-parent__name">{name}</span>
    </Button>
  );
}
