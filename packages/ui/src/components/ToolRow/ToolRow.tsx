import {
  forwardRef,
  useId,
  useState,
  type HTMLAttributes,
  type LiHTMLAttributes,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { CaretRightIcon } from "../../internal/icons.js";
import { Button } from "../Button/index.js";
import { Icon, type IconGlyph } from "../Icon/index.js";
import { StatusPill } from "../StatusPill/index.js";
import { TypingDots } from "../TypingDots/index.js";

/**
 * Where one piece of work is: at it (`running`), over (`done`), broken (`failed`), or stopped at a
 * question for the owner (`needs`).
 */
export type ToolRowState = "running" | "done" | "failed" | "needs";

/** The state in words, for a screen reader where the row does not print it. */
const SAID: Record<ToolRowState, string> = {
  running: "Running",
  done: "Done",
  failed: "Didn't work",
  needs: "Needs your OK",
};

export interface ToolRowProps extends Omit<LiHTMLAttributes<HTMLLIElement>, "children"> {
  /** What kind of work it is. It never changes with the state. */
  icon: IconGlyph;
  /** One line of plain words. Cut with an ellipsis while closed, whole once open. */
  words: ReactNode;
  state?: ToolRowState;
  /**
   * Quiet facts on the right, in mono: a duration, a count, `+4 −3`. Running: the time so far,
   * after the moving dots. Failed and needs show their pill instead.
   */
  meta?: ReactNode;
  /** Failed: what went wrong, one line under the words, shown without a tap. */
  why?: ReactNode;
  /** Controlled open state. Leave out for the row to keep its own (closed at first). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The details, drawn under the words only while open. None: a still row with nothing to open. */
  children?: ReactNode;
  /** The details are a `ToolRows` of their own (a folded run), set in on a rule. */
  group?: boolean;
}

/**
 * One tool call in a conversation, printed as a line of the page: the kind's icon, plain words, a
 * quiet fact on the right and a caret. A tap (or Enter, or Space) opens what it really did under
 * it; a second closes it. No card, no box: open is a sunken fill and ink words.
 */
export const ToolRow = forwardRef<HTMLLIElement, ToolRowProps>(function ToolRow(
  {
    icon,
    words,
    state = "done",
    meta,
    why,
    open: openProp,
    onOpenChange,
    children,
    group = false,
    className,
    ...rest
  },
  ref,
) {
  const id = useId();
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const has = children !== undefined && children !== null && children !== false;
  const shown = has && open;
  const toggle = () => {
    const next = !open;
    if (openProp === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  return (
    <li
      {...rest}
      ref={ref}
      className={cx("polvo-tool-row", group && "polvo-tool-row--group", className)}
      data-state={state}
    >
      <Button
        variant="ghost"
        size="sm"
        className="polvo-tool-row__head"
        aria-expanded={has ? shown : undefined}
        aria-controls={shown ? id : undefined}
        disabled={!has}
        onClick={has ? toggle : undefined}
      >
        <span className="polvo-tool-row__icon">
          <Icon icon={icon} size={16} />
        </span>
        <span className="polvo-tool-row__words">
          {words}
          {state === "running" || state === "done" ? (
            <span className="polvo-sr-only">. {SAID[state]}.</span>
          ) : null}
        </span>
        <Meta state={state} meta={meta} />
        {has ? (
          <span className="polvo-tool-row__caret">
            <Icon icon={CaretRightIcon} size={12} />
          </span>
        ) : null}
      </Button>
      {why ? <p className="polvo-tool-row__why">{why}</p> : null}
      {shown ? (
        <div id={id} className="polvo-tool-row__more">
          {children}
        </div>
      ) : null}
    </li>
  );
});

function Meta({ state, meta }: { state: ToolRowState; meta: ReactNode }) {
  if (state === "failed" || state === "needs")
    return (
      <span className="polvo-tool-row__meta">
        <StatusPill tone={state} size="xs">
          {SAID[state]}
        </StatusPill>
      </span>
    );
  if (state === "running")
    return (
      <span className="polvo-tool-row__meta polvo-tool-row__meta--live">
        <TypingDots label="" />
        {meta}
      </span>
    );
  return meta === undefined || meta === null ? null : (
    <span className="polvo-tool-row__meta">{meta}</span>
  );
}

export type ToolRowsProps = HTMLAttributes<HTMLOListElement>;

/** Tool calls in a row, in the order they happened: one column as wide as the turn. */
export const ToolRows = forwardRef<HTMLOListElement, ToolRowsProps>(function ToolRows(
  { className, ...rest },
  ref,
) {
  return <ol {...rest} ref={ref} role="list" className={cx("polvo-tool-rows", className)} />;
});
