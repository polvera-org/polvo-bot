import { CodeIcon } from "@phosphor-icons/react/dist/csr/Code";
import { LinkIcon } from "@phosphor-icons/react/dist/csr/Link";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { TextBIcon } from "@phosphor-icons/react/dist/csr/TextB";
import { TextHTwoIcon } from "@phosphor-icons/react/dist/csr/TextHTwo";
import { Icon, IconButton, SuggestionChip, Textarea, useToast } from "@polvo/ui";
import type { KeyboardEvent, RefObject } from "react";

import { applyFormat, type Format } from "./format";
import { TEMPLATES, type Template } from "./templates";

const TOOLS: { kind: Format; label: string; icon: React.ReactNode }[] = [
  { kind: "heading", label: "Heading", icon: <Icon icon={TextHTwoIcon} /> },
  { kind: "bold", label: "Bold", icon: <Icon icon={TextBIcon} /> },
  { kind: "list", label: "Bulleted list", icon: <Icon icon={ListBulletsIcon} /> },
  { kind: "code", label: "Code", icon: <Icon icon={CodeIcon} /> },
  { kind: "link", label: "Link", icon: <Icon icon={LinkIcon} /> },
];

/**
 * The writing surface: a roomy plain-text page with a few formatting buttons. The text stays
 * exactly as typed (it is the SKILL.md body), so what the owner writes is what the agent reads.
 */
export function Writing({
  value,
  error,
  onChange,
  onTemplate,
  textRef,
  helper,
}: {
  value: string;
  error?: string | undefined;
  onChange: (v: string) => void;
  onTemplate: (t: Template) => void;
  textRef: RefObject<HTMLTextAreaElement | null>;
  /** The "Help me write it" button and its proposal, drawn by the parent. */
  helper: React.ReactNode;
}) {
  const { toast } = useToast();

  const format = (kind: Format) => {
    const el = textRef.current;
    if (!el) return;
    const r = applyFormat(el.value, el.selectionStart, el.selectionEnd, kind);
    onChange(r.value);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(r.start, r.end);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    const kind: Format | null = k === "b" ? "bold" : k === "k" ? "link" : null;
    if (!kind) return;
    e.preventDefault();
    format(kind);
  };

  const empty = value.trim() === "";
  const pick = (t: Template) => {
    onTemplate(t);
    toast({ title: `Started from "${t.label}"`, description: "Change anything you like." });
    requestAnimationFrame(() => textRef.current?.focus());
  };

  return (
    <div className="skill-editor__write">
      <div className="skill-editor__tools" role="toolbar" aria-label="Formatting">
        {TOOLS.map((t) => (
          <IconButton
            key={t.kind}
            size="sm"
            icon={t.icon}
            aria-label={t.label}
            onClick={() => format(t.kind)}
          />
        ))}
      </div>
      <Textarea
        ref={textRef}
        aria-label="The skill"
        className="skill-editor__page"
        autosize
        rows={16}
        spellCheck
        value={value}
        error={error}
        onKeyDown={onKeyDown}
        placeholder={
          "What should the agent do, and how?\n\nWrite it the way you would explain it to a new colleague: the steps, what a good result looks like, what to avoid."
        }
        onChange={(e) => onChange(e.target.value)}
      />
      {empty ? (
        <div className="skill-editor__starts">
          <p className="skill-editor__muted">Not sure how to begin? Start from one of these.</p>
          <div className="skill-editor__chips">
            {TEMPLATES.map((t) => (
              <SuggestionChip key={t.id} title={t.hint} onClick={() => pick(t)}>
                {t.label}
              </SuggestionChip>
            ))}
          </div>
        </div>
      ) : null}
      <div className="skill-editor__helpers">{helper}</div>
    </div>
  );
}
