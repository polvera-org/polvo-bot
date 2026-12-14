import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { cx } from "../../internal/cx.js";
import { CheckIcon, CopyIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";
import { IconButton } from "../IconButton/index.js";
import { loadHighlighter } from "./lazy.js";

export interface CodeViewProps {
  text: string;
  /** Highlight language; none: plain. */
  language?: string;
  /** Accessible name. */
  label: string;
  /** What Copy puts on the clipboard; default `text`. */
  copyText?: string;
  /** Past this many bytes the text is shown plain. Default 200_000. */
  highlightMaxBytes?: number;
  /** Past this many lines the text is shown plain. Default 5_000. */
  highlightMaxLines?: number;
  className?: string;
}

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  // a closing newline ends the last line, it does not open another
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Read-only code: line numbers, optional highlighting, Copy. Shows plain text at once and swaps in
 * the highlighted tree when the grammar loads. No language, an unknown one, or text past the caps
 * stays plain (no auto-detect). Line numbers are not selectable and never copied.
 */
export function CodeView({
  text,
  language,
  label,
  copyText,
  highlightMaxBytes = 200_000,
  highlightMaxLines = 5_000,
  className,
}: CodeViewProps) {
  const lines = useMemo(() => splitLines(text), [text]);
  const withinCaps =
    lines.length <= highlightMaxLines && new TextEncoder().encode(text).length <= highlightMaxBytes;
  const wanted = language && withinCaps ? language : undefined;

  // keyed by what it was made from: a stale tree is never shown for new text
  const [done, setDone] = useState<{ text: string; language: string; node: ReactNode } | null>(
    null,
  );
  const highlighted = done && done.text === text && done.language === wanted ? done.node : null;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    loadHighlighter()
      .then((h) => {
        if (!live) return;
        const tree = h.highlight(wanted, text);
        if (tree)
          setDone({
            text,
            language: wanted,
            node: toJsxRuntime(tree, { Fragment, jsx, jsxs }) as ReactNode,
          });
      })
      .catch(() => {
        // the grammar chunk failed to load: plain text is a complete answer
      });
    return () => {
      live = false;
    };
  }, [wanted, text]);

  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard?.writeText(copyText ?? text).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className={cx("polvo-code", className)}>
      <div className="polvo-code__copy">
        <IconButton
          size="sm"
          aria-label={copied ? "Copied" : "Copy code"}
          icon={<Icon icon={copied ? CheckIcon : CopyIcon} size={14} />}
          onClick={copy}
        />
      </div>
      <div
        className="polvo-code__scroll polvo-scroll"
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        <div className="polvo-code__body">
          <pre className="polvo-code__gutter" aria-hidden="true">
            {lines.map((_, i) => i + 1).join("\n")}
          </pre>
          <pre className="polvo-code__text">
            <code>{highlighted ?? lines.join("\n")}</code>
          </pre>
        </div>
      </div>
    </div>
  );
}
