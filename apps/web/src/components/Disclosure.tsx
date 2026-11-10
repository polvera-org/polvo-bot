import { Button } from "@polvo/ui";
import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import "./disclosure.css";

/**
 * "Show more" toggle for detail most people never need (tool input/output, advanced settings).
 * The summary is the button; the content mounts only while open.
 */
export function Disclosure({
  summary,
  children,
  className,
  defaultOpen = false,
}: {
  summary: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div
      className={["disclosure", className].filter(Boolean).join(" ")}
      data-open={open || undefined}
    >
      <Button
        variant="ghost"
        size="sm"
        className="disclosure__toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        {summary}
        <ChevronRight className="disclosure__chevron" size={14} aria-hidden />
      </Button>
      {open ? (
        <div id={id} className="disclosure__content">
          {children}
        </div>
      ) : null}
    </div>
  );
}
