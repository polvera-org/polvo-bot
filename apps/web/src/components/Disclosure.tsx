import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { Button, Icon } from "@polvo/ui";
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
        <Icon icon={CaretRightIcon} size={14} className="disclosure__chevron" />
      </Button>
      {open ? (
        <div id={id} className="disclosure__content">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** The summary of an "Advanced" disclosure, saying how many settings inside differ from their default. */
export function advancedSummary(changed: number | undefined): string {
  if (changed === undefined) return "Advanced";
  if (changed === 0) return "Advanced · nothing changed";
  return `Advanced · ${changed} changed`;
}

/**
 * "Advanced", the same everywhere: what most owners never change, with how much of it was. It
 * never opens by itself for a change: the count says it, and a risky value is also named outside.
 */
export function AdvancedDisclosure({
  changed,
  defaultOpen,
  className,
  children,
}: {
  /** How many settings inside differ from their default. Omit where no default is known. */
  changed?: number;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Disclosure summary={advancedSummary(changed)} defaultOpen={defaultOpen} className={className}>
      {children}
    </Disclosure>
  );
}
