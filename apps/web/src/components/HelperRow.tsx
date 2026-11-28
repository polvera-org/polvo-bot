import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import {
  AgentAvatar,
  Button,
  Icon,
  ScrollArea,
  statusMark,
  type AgentAvatarState,
  type StatusTone,
} from "@polvo/ui";
import { useId, type FocusEventHandler, type ReactNode } from "react";
import { Link } from "react-router";

import type { AgentLook } from "../lib/agents";

import "./helper-row.css";

/** Where a helper is: at it, done, failed, or stopped with no word on how it went. */
export type HelperState = "working" | "done" | "failed" | "stopped";

/** The state in words, the hand-off's own ("Working", "Done", "Didn't work"). */
export const HELPER_WORD: Record<HelperState, string> = {
  working: "Working",
  done: "Done",
  failed: "Didn't work",
  stopped: "Stopped",
};
const TONE: Record<HelperState, StatusTone> = {
  working: "working",
  done: "done",
  failed: "failed",
  stopped: "quiet",
};
const FACE: Record<HelperState, AgentAvatarState> = {
  working: "working",
  done: "done",
  failed: "failed",
  stopped: "idle",
};

/** The line as a sentence: a stop after it, unless it ends on one ("Couldn't finish."). */
const asSentence = (line: string) => (/[.!?…]$/.test(line) ? line : `${line}.`);

export interface HelperRowProps {
  look: AgentLook;
  state: HelperState;
  /** The one line of status: its last action while it works, how it ended after. */
  line: string;
  open: boolean;
  /** Opens and closes its run; absent: a still row, its line only, with no caret and no run. */
  onToggle?: () => void;
  /** The helper's work on a screen of its own ("Open"); null: no link. */
  href: string | null;
  /** The helper's run, drawn only while open. */
  children?: ReactNode;
  /**
   * Where this row is, said at the end of its toggle's name ("in the transcript"), where the same
   * helper's row is drawn twice on one screen: the two are not named alike for a screen reader.
   */
  where?: string;
  className?: string;
  testId?: string;
  onFocus?: FocusEventHandler<HTMLDivElement>;
  onBlur?: FocusEventHandler<HTMLDivElement>;
}

/**
 * Another agent a run handed work to, printed as one plain line: its face wearing its state, its
 * name and one line of status, cut to fit; the caret opens its whole run under it, read-only, in a
 * scroll area of its own, with a quiet "Open" to its own screen. No box, no strip. Closed by
 * default; it never opens on its own. Open, its line shows whole, wrapped onto as many lines as it
 * needs. With no `onToggle` it is a still row: the same line, with nothing to open. The chat and the
 * call screen both draw it.
 */
export function HelperRow({
  look,
  state,
  line,
  open,
  onToggle,
  href,
  children,
  where,
  className,
  testId = "helper-row",
  onFocus,
  onBlur,
}: HelperRowProps) {
  const id = useId();
  const word = HELPER_WORD[state];
  const sentence = `${look.name}, ${word}: ${asSentence(line)}`;
  const shown = Boolean(open && onToggle);
  const face = (
    <>
      <AgentAvatar
        className="helper-row__face"
        seed={look.seed}
        size={24}
        state={FACE[state]}
        animated={false}
      />
      <span className="helper-row__name">{look.name}</span>
      <span className="helper-row__line" data-tone={TONE[state]}>
        {statusMark(TONE[state])}
        <span className="helper-row__words" data-full={shown || undefined}>
          {line}
        </span>
      </span>
    </>
  );
  return (
    <div
      className={["helper-row", className].filter(Boolean).join(" ")}
      data-testid={testId}
      data-state={state}
      data-open={shown || undefined}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {onToggle ? (
        <Button
          variant="ghost"
          size="sm"
          className="helper-row__toggle"
          aria-expanded={shown}
          aria-controls={shown ? id : undefined}
          aria-label={`${sentence} Its work${where ? `, ${where}` : ""}`}
          onClick={onToggle}
        >
          {face}
          <Icon icon={CaretRightIcon} size={14} className="helper-row__caret" />
        </Button>
      ) : (
        <div className="helper-row__toggle helper-row__still" role="group" aria-label={sentence}>
          {face}
        </div>
      )}
      {shown ? (
        <div id={id} className="helper-row__open">
          {href ? (
            <Link className="polvo-link helper-row__go" to={href}>
              Open
            </Link>
          ) : null}
          <ScrollArea
            className="helper-row__work"
            role="region"
            aria-label={`${look.name}'s work`}
            tabIndex={0}
          >
            {children}
          </ScrollArea>
        </div>
      ) : null}
    </div>
  );
}
