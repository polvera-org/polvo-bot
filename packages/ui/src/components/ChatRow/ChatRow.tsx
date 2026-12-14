import { forwardRef, useId, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { CountBadge } from "../CountBadge/index.js";
import { TypingDots } from "../TypingDots/index.js";

/** How the preview line reads: plain, busy (accent), needs you (warning), went wrong (danger). */
export type ChatRowTone = "default" | "accent" | "warning" | "danger";

export interface ChatRowProps extends Omit<HTMLAttributes<HTMLLIElement>, "title" | "onClick"> {
  /** Who it is. One line. */
  name: ReactNode;
  /** 44px slot: an `AgentAvatar`, or a tile with an icon for a routine. */
  avatar: ReactNode;
  /** The last line of the conversation, or what is going on right now. One line. */
  preview?: ReactNode;
  /** Quiet prefix of the preview: "You: ". */
  previewPrefix?: ReactNode;
  tone?: ChatRowTone;
  /** Animated dots before the preview: the other side is busy. */
  typing?: boolean;
  /** Short time of the last activity: "14:05", "Tue", "Oct 25". */
  time?: ReactNode;
  /** Quiet word before the time on the top line: "3 chats". It never takes room from the preview. */
  meta?: ReactNode;
  /** Unread count. 0 hides the badge. */
  unread?: number;
  /** A "needs you" mark instead of the count (an approval is waiting). */
  attention?: boolean;
  /** This conversation is the open one (`aria-current="page"`). */
  selected?: boolean;
  /** Renders a link. Give `onClick` too for client-side routing (call `preventDefault`). */
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  /** Full sentence for screen readers: "Researcher, working, 2 unread". Defaults to the name. */
  actionLabel?: string;
  /**
   * One thin line in the type of a small ghost button: the `avatar` (a small mark, centred in a
   * 16px slot), the name and, right-aligned, the short `time`. No preview or count. For a chat nested under an agent.
   */
  compact?: boolean;
}

/**
 * One conversation in the chat list: avatar, name, last line, time, unread. Render inside
 * `ChatList`. The whole row is one link (or button); nothing else in it is interactive.
 */
export const ChatRow = forwardRef<HTMLLIElement, ChatRowProps>(function ChatRow(
  {
    name,
    avatar,
    preview,
    previewPrefix,
    tone = "default",
    typing = false,
    time,
    meta,
    unread = 0,
    attention = false,
    selected = false,
    href,
    onClick,
    actionLabel,
    compact = false,
    className,
    ...rest
  },
  ref,
) {
  const nameId = useId();
  const unseen = unread > 0 || attention;
  const actionProps = {
    className: "polvo-chat-row__action",
    "aria-labelledby": actionLabel ? undefined : nameId,
    "aria-label": actionLabel,
    "aria-current": selected ? ("page" as const) : undefined,
    onClick,
  };
  return (
    <li
      {...rest}
      ref={ref}
      data-selected={selected || undefined}
      className={cx(
        "polvo-chat-row",
        `polvo-chat-row--${tone}`,
        compact && "polvo-chat-row--compact",
        selected && "polvo-chat-row--selected",
        unseen && "polvo-chat-row--unseen",
        className,
      )}
    >
      {href !== undefined ? (
        <a {...actionProps} href={href} />
      ) : (
        <button {...actionProps} type="button" />
      )}
      <span className="polvo-chat-row__avatar">{avatar}</span>
      {compact ? (
        <>
          <span id={nameId} className="polvo-chat-row__name">
            {name}
          </span>
          {time != null ? <span className="polvo-chat-row__time">{time}</span> : null}
        </>
      ) : (
      <span className="polvo-chat-row__text">
        <span className="polvo-chat-row__top">
          <span id={nameId} className="polvo-chat-row__name">
            {name}
          </span>
          {meta != null ? <span className="polvo-chat-row__meta">{meta}</span> : null}
          {time != null ? <span className="polvo-chat-row__time">{time}</span> : null}
        </span>
        <span className="polvo-chat-row__bottom">
          <span className="polvo-chat-row__preview">
            {typing ? <TypingDots label="" className="polvo-chat-row__typing" /> : null}
            {previewPrefix != null ? (
              <span className="polvo-chat-row__prefix">{previewPrefix}</span>
            ) : null}
            {preview}
          </span>
          {attention ? (
            <CountBadge dot tone="warning" />
          ) : (
            <CountBadge count={unread} tone="accent" />
          )}
        </span>
      </span>
      )}
    </li>
  );
});

export interface ChatListProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** Small heading above the rows ("Routines"). Omit for the main list. */
  title?: ReactNode;
  /** Accessible name when there is no visible title. */
  "aria-label"?: string;
  /** `ChatRow`s. */
  children?: ReactNode;
}

/** A list of `ChatRow`s, with an optional quiet group heading. */
export const ChatList = forwardRef<HTMLElement, ChatListProps>(function ChatList(
  { title, className, children, ...rest },
  ref,
) {
  const id = useId();
  return (
    <section
      {...rest}
      ref={ref}
      aria-labelledby={title != null && !rest["aria-label"] ? id : undefined}
      className={cx("polvo-chat-list", className)}
    >
      {title != null ? (
        <h2 id={id} className="polvo-chat-list__title">
          {title}
        </h2>
      ) : null}
      <ul className="polvo-chat-list__rows" role="list">
        {children}
      </ul>
    </section>
  );
});
