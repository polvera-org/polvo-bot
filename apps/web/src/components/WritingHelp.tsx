import { AgentAvatar, Banner, Button, Textarea, TypingDots } from "@polvo/ui";
import { Link } from "react-router";

import { ApiError } from "../api/client";
import { hasChanges, lineDiff, type DiffLine } from "../lib/diff";

import "./writing-help.css";

/**
 * Writing help ("Write it for me", "Help me write it"): the pieces every editor that offers it
 * shares, so a suggestion looks and behaves the same wherever the owner meets one. The owner's
 * own text is never replaced until they say so.
 */

/** The server has no model key to write with (503 `not_configured`). */
export const helpIsOff = (err: unknown): boolean =>
  err instanceof ApiError && (err.code === "not_configured" || err.status === 503);

const SEEN_KEY = "polvo.writingHelp.explained";

/**
 * True once the "writing help is off" explanation has been shown on this device. The server is
 * still asked every time; this only decides whether the explanation is repeated.
 */
export function offWasExplained(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remember that the explanation was shown, so the next try goes straight to the manual path. */
export function markOffExplained(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* storage may be blocked: the explanation is then simply shown again */
  }
}

/** Forget it: writing help answered, so a later failure deserves its explanation again. */
export function resetOffExplained(): void {
  try {
    window.localStorage.removeItem(SEEN_KEY);
  } catch {
    /* nothing to forget */
  }
}

/** What an outline's summary says when it stands in for writing help that is off. */
export const OFF_OUTLINE_NOTE = "Writing help is still off, so this is a plain outline.";

/** Lines of a diff. Added and removed lines are marked with a bar, a tint and a spoken word. */
export function LineDiff({
  lines,
  onlyChanges = false,
  label,
}: {
  lines: readonly DiffLine[];
  /** Leave out the lines that did not change (a list of what changed, not a document). */
  onlyChanges?: boolean;
  label?: string;
}) {
  const shown = onlyChanges ? lines.filter((l) => l.kind !== "same") : lines;
  return (
    <div className="line-diff polvo-scroll" role={label ? "group" : undefined} aria-label={label}>
      {shown.map((l, i) => (
        <p key={i} className={`line-diff__line line-diff__line--${l.kind}`}>
          {l.kind !== "same" ? (
            <span className="polvo-sr-only">{l.kind === "added" ? "Added: " : "Removed: "}</span>
          ) : null}
          {l.text || " "}
        </p>
      ))}
    </div>
  );
}

/** The helper is writing: who is at it, what it is doing, and a way to stop. */
export function SuggestionWorking({
  seed,
  label,
  onStop,
}: {
  /** Whose face is busy (the agent being made, or a neutral helper). */
  seed: string;
  label: string;
  onStop: () => void;
}) {
  return (
    <div className="suggestion suggestion--working" role="status">
      <AgentAvatar seed={seed} size="sm" state="working" />
      <span>{label}</span>
      <TypingDots />
      <Button variant="ghost" size="sm" onClick={onStop}>
        Stop
      </Button>
    </div>
  );
}

/**
 * A suggestion beside the owner's text: what would change (as a line diff when there is text
 * already), then Use this / Edit it first / Not this.
 */
export function SuggestionCard({
  title = "A suggestion",
  summary,
  current,
  text,
  result = text,
  editing,
  rows = 8,
  onEdit,
  onText,
  onUse,
  onReject,
}: {
  title?: string;
  /** One sentence on what was written and from what. */
  summary: string;
  /** The owner's text now. */
  current: string;
  /** The suggestion as the owner may edit it. */
  text: string;
  /** What "Use this" will put in, when that is more than `text` (style lines added back). */
  result?: string;
  editing: boolean;
  rows?: number;
  onEdit: (editing: boolean) => void;
  onText: (text: string) => void;
  onUse: () => void;
  onReject: () => void;
}) {
  const replacing = current.trim() !== "";
  const lines = replacing ? lineDiff(current, result) : [];
  const showDiff = replacing && !editing && hasChanges(lines);
  return (
    <div className="suggestion suggestion--ready" role="group" aria-label="Suggestion">
      <p className="suggestion__title">{title}</p>
      <p className="suggestion__note">{summary} Yours stays as it is until you use this.</p>
      {editing ? (
        <Textarea
          aria-label="Edit the suggestion"
          autosize
          rows={rows}
          value={text}
          onChange={(e) => onText(e.target.value)}
        />
      ) : showDiff ? (
        <LineDiff lines={lines} label="Your text with the suggested changes" />
      ) : (
        <div className="suggestion__draft polvo-scroll">{result}</div>
      )}
      <div className="suggestion__actions">
        <Button size="sm" variant="primary" onClick={onUse}>
          {replacing ? "Use this instead" : "Use this"}
        </Button>
        <Button size="sm" onClick={() => onEdit(!editing)}>
          {editing ? "Done editing" : "Edit it first"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onReject}>
          Not this
        </Button>
      </div>
    </div>
  );
}

/**
 * Writing help is off because no model key was added. Said once, in plain words: the way to do
 * it by hand comes first, then where the key goes.
 */
export function WritingHelpOff({
  onOutline,
  outlineHint,
  onDismiss,
}: {
  /** Start from a plain outline instead. Omit where an outline makes no sense (a revision). */
  onOutline?: (() => void) | undefined;
  /** What the outline is built from: "built from your name and job". */
  outlineHint?: string | undefined;
  onDismiss: () => void;
}) {
  return (
    <Banner
      tone="info"
      title="Writing help isn't switched on here"
      action={
        onOutline ? (
          <Button size="sm" onClick={onOutline}>
            Use an outline
          </Button>
        ) : undefined
      }
      onDismiss={onDismiss}
    >
      {onOutline
        ? `Write it yourself, or start from a plain outline${outlineHint ? ` ${outlineHint}` : ""}.`
        : "Write the change yourself above."}{" "}
      To have polvo write for you, add a model key in{" "}
      <Link className="suggestion__link" to="/settings/credentials">
        Settings › Keys &amp; logins
      </Link>
      .
    </Banner>
  );
}

/** The helper did not answer. Nothing changed; one way forward. */
export function WritingHelpFailed({
  onRetry,
  onDismiss,
}: {
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return (
    <Banner
      tone="warning"
      title="The writing help didn't answer"
      action={
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      }
      onDismiss={onDismiss}
    >
      Nothing was changed. Your text is as you left it.
    </Banner>
  );
}
