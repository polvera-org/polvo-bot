import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { Icon, TypingDots } from "@polvo/ui";
import type { ReactNode } from "react";

/**
 * How a state reads in words, each colour doing its one job (packages/ui/DESIGN-A.md):
 *
 * - `needs`: a lime pill. Your turn. No lime on screen means nothing waits on you.
 * - `failed`: a flame pill. It broke.
 * - `working`: sky words. Work in motion.
 * - `done`: ink, with a check.
 * - `broke`: flame words, where a pill would shout (a line inside a row).
 * - `quiet`: muted words. Nothing to report.
 *
 * Always with words: colour is never the only signal.
 */
export type StatusTone = "needs" | "failed" | "working" | "done" | "broke" | "quiet";

/** The mark in front of a status: moving dots for work in motion, else a small glyph. */
export function statusMark(tone: StatusTone): ReactNode {
  switch (tone) {
    case "working":
      return <TypingDots label="" />;
    case "done":
      return <Icon icon={CheckIcon} size={14} />;
    case "needs":
      return <Icon icon={HandPalmIcon} size={14} />;
    case "failed":
    case "broke":
      return <Icon icon={XIcon} size={14} />;
    case "quiet":
      return null;
  }
}

export function Status({
  tone,
  icon,
  children,
}: {
  tone: StatusTone;
  /** Default: the tone's own mark. Pass `null` for words alone. */
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={`chat-status chat-status--${tone}`} data-tone={tone}>
      {icon === undefined ? statusMark(tone) : icon}
      <span className="chat-status__words">{children}</span>
    </span>
  );
}
