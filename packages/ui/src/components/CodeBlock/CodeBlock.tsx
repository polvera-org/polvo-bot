import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { CheckIcon, CopyIcon } from "../../internal/icons.js";
import { Button } from "../Button/index.js";
import { Icon } from "../Icon/index.js";

/**
 * How tall the box may grow before it scrolls: `command` 18rem, `output` 16rem, `default` 12rem.
 */
export type CodeBlockSize = "default" | "command" | "output";

export interface CodeBlockProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** The small mono label over the box ("Command", "Output"). Also the box's accessible name. */
  label: string;
  /** What the box shows. */
  children: ReactNode;
  /** Text the Copy button puts on the clipboard. Absent: no Copy button. */
  copyText?: string;
  /** Opens scrolled to its end (an output's tail: the newest lines are what matter). */
  startAtEnd?: boolean;
  /** A quiet first line in the box, before its text ("… earlier output not shown"). */
  skipped?: ReactNode;
  size?: CodeBlockSize;
}

/**
 * A mono box under a label: a command, a program's output, what went wrong. It wraps long lines
 * and scrolls up and down only (never sideways), with the app's scrollbar. Copy, when given, copies
 * the exact text, which may differ from what is shown (a command laid out one statement per line).
 */
export const CodeBlock = forwardRef<HTMLDivElement, CodeBlockProps>(function CodeBlock(
  { label, children, copyText, startAtEnd = false, skipped, size = "default", className, ...rest },
  ref,
) {
  const box = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (startAtEnd && el) el.scrollTop = el.scrollHeight;
  }, [startAtEnd]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    if (copyText === undefined) return;
    void navigator.clipboard?.writeText(copyText).then(
      () => setCopied(true),
      () => undefined,
    );
  };
  return (
    <div {...rest} ref={ref} className={cx("polvo-code-block", className)}>
      <div className="polvo-code-block__bar">
        <span className="polvo-label">{label}</span>
        {copyText !== undefined ? (
          <Button
            variant="ghost"
            size="sm"
            className="polvo-code-block__copy"
            leadingIcon={<Icon icon={copied ? CheckIcon : CopyIcon} size={14} />}
            aria-label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`}
            onClick={copy}
          >
            <span aria-hidden="true">{copied ? "Copied" : "Copy"}</span>
          </Button>
        ) : null}
      </div>
      <pre
        ref={box}
        className={cx("polvo-code-block__box", "polvo-scroll", `polvo-code-block__box--${size}`)}
        tabIndex={0}
        aria-label={label}
      >
        {skipped ? (
          <>
            <span className="polvo-code-block__skip">{skipped}</span>
            {"\n"}
          </>
        ) : null}
        {children}
      </pre>
    </div>
  );
});
