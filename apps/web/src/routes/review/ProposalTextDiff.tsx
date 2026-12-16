import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Markdown, SegmentedControl } from "@polvo/ui";

import { LineDiff } from "../../components/WritingHelp";
import { foldDiff, type DiffLine } from "../../lib/diff";

/** Unchanged lines kept on each side of a change; the rest folds behind a button. */
const CONTEXT = 5;

const VIEWS = [
  { value: "lines", label: "Line changes" },
  { value: "formatted", label: "Formatted" },
] as const;
type View = (typeof VIEWS)[number]["value"];

const NO_GAPS: ReadonlySet<number> = new Set();

const hiddenWords = (n: number) => `Show ${n} unchanged ${n === 1 ? "line" : "lines"}`;

/**
 * The changes with five unchanged lines around each, and a button at each folded gap that shows
 * what it hides. Every line stays reachable: nothing is cut, only folded. The gaps opened (`open`,
 * by part index) are kept by the caller; a revealed gap takes the keyboard focus its button had.
 */
function FoldedLines({
  lines,
  label,
  open,
  onOpen,
}: {
  lines: DiffLine[];
  label: string;
  open: ReadonlySet<number>;
  onOpen: (part: number) => void;
}) {
  const parts = useMemo(() => foldDiff(lines, CONTEXT), [lines]);
  const box = useRef<HTMLDivElement>(null);
  // The gap just opened, until its lines are drawn and take the focus.
  const revealed = useRef<number | null>(null);
  // Where each shown part starts: the block it is drawn in and its first line there.
  const startOf = new Map<number, { block: number; line: number }>();
  const blocks: ReactNode[] = [];
  let run: DiffLine[][] = [];
  let count = 0;
  const flush = () => {
    if (run.length > 0)
      blocks.push(
        <div key={`lines-${blocks.length}`} data-block={blocks.length}>
          <LineDiff lines={run.flat()} />
        </div>,
      );
    run = [];
    count = 0;
  };
  parts.forEach((part, i) => {
    if (!part.hidden || open.has(i)) {
      startOf.set(i, { block: blocks.length, line: count });
      run.push(part.lines);
      count += part.lines.length;
      return;
    }
    flush();
    blocks.push(
      <Button
        key={`gap-${i}`}
        className="review-text__gap"
        size="sm"
        variant="ghost"
        onClick={() => {
          revealed.current = i;
          onOpen(i);
        }}
      >
        {hiddenWords(part.lines.length)}
      </Button>,
    );
  });
  flush();
  useLayoutEffect(() => {
    const target = revealed.current === null ? undefined : startOf.get(revealed.current);
    if (!target) return;
    revealed.current = null;
    const line = box.current
      ?.querySelector(`[data-block="${target.block}"]`)
      ?.querySelectorAll<HTMLElement>(".line-diff__line")[target.line];
    if (line) {
      line.tabIndex = -1;
      line.focus();
    }
  });
  return (
    <div ref={box} className="review-text__lines" role="group" aria-label={label}>
      {blocks}
    </div>
  );
}

function Formatted({ title, text }: { title: string; text: string }) {
  return (
    <section className="review-text__side" aria-label={title}>
      <h4 className="review-text__title">{title}</h4>
      <div className="review-text__page polvo-scroll">
        <Markdown compact topHeading={3}>
          {text}
        </Markdown>
      </div>
    </section>
  );
}

/**
 * A Markdown text in a proposal: by default its line changes (exact, whitespace and syntax
 * included), folded around the changes; or both versions formatted side by side, to read them
 * as they will show. `before` is null when there is no old text (a new skill, an unreadable one).
 */
export function ProposalTextDiff({
  label,
  lines,
  before,
  after,
}: {
  label: string;
  lines: DiffLine[];
  before: string | null;
  after: string;
}) {
  const [view, setView] = useState<View>("lines");
  // The gaps opened belong to this text: a new text starts folded, so no old index opens a gap.
  const [opened, setOpened] = useState({ before, after, at: NO_GAPS });
  const isThis = (o: typeof opened) => o.before === before && o.after === after;
  const open = isThis(opened) ? opened.at : NO_GAPS;
  return (
    <div className="review-text">
      <SegmentedControl
        className="review-text__views"
        size="sm"
        aria-label={`How to show ${label}`}
        options={VIEWS}
        value={view}
        onValueChange={(v) => setView(v as View)}
      />
      {view === "lines" ? (
        <FoldedLines
          lines={lines}
          label={label}
          open={open}
          onOpen={(part) =>
            setOpened((o) => ({ before, after, at: new Set(isThis(o) ? o.at : NO_GAPS).add(part) }))
          }
        />
      ) : (
        <div className="review-text__formatted">
          {before !== null && <Formatted title="Before" text={before} />}
          <Formatted title="After" text={after} />
        </div>
      )}
    </div>
  );
}
