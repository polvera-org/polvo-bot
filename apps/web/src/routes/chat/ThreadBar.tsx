import { CaretLeftIcon } from "@phosphor-icons/react/dist/csr/CaretLeft";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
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

/** Where the agent starts, and how many more folders it can use. Opens "Works in". Desktop only. */
export function FolderButton({
  name,
  extra,
  onClick,
}: {
  name: string;
  extra: readonly { name: string }[];
  onClick: () => void;
}) {
  const more = extra.length > 0 ? ` +${extra.length}` : "";
  return (
    <Button
      variant="ghost"
      size="sm"
      className="on-band thread-folder"
      leadingIcon={<Icon icon={FolderIcon} size={16} />}
      aria-label={`Works in ${name}${more}`}
      title={
        extra.length > 0
          ? `Starts in ${name}. Can also use ${extra.map((f) => f.name).join(", ")}.`
          : `Starts in ${name}.`
      }
      onClick={onClick}
    >
      {name}
      {more}
    </Button>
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
