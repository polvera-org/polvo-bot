import { useEffect, useRef, useState, type ReactNode } from "react";

import { CheckIcon, CopyIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";
import { IconButton } from "../IconButton/index.js";

export interface CodeBlockProps {
  /** Language from the fence info string, if any. */
  language?: string;
  /** Plain source, for the Copy button. */
  text: string;
  /** The (highlighted) `<code>` element. */
  children: ReactNode;
}

/** Fenced code: language label, Copy button, themed scroll. Colors come from `--polvo-syntax-*`. */
export function CodeBlock({ language, text, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="polvo-md__code">
      <div className="polvo-md__code-head">
        <span className="polvo-md__code-lang">{language}</span>
        <IconButton
          size="sm"
          aria-label={copied ? "Copied" : "Copy code"}
          icon={<Icon icon={copied ? CheckIcon : CopyIcon} size={14} />}
          onClick={copy}
        />
      </div>
      <pre className="polvo-scroll">{children}</pre>
    </div>
  );
}
