import {
  forwardRef,
  useMemo,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import {
  HIGHLIGHT_MAX_CHARS,
  highlightLines,
  languageForPath,
  type CodeToken,
  type DiffLang,
} from "./highlight.js";

/**
 * One line of a diff: kept as it was, added, or removed. `oldNo` and `newNo` are its line in the
 * file before and after (a removed line has no new one, an added line no old one).
 */
export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** "+4 −3": lines added and removed, each in its diff colour. The sign says which. */
export function DiffCounts({
  added,
  removed,
  className,
}: {
  added: number;
  removed: number;
  className?: string;
}) {
  return (
    <span className={cx("polvo-diff-counts", className)}>
      <span className="polvo-diff-counts__add">+{added}</span>
      <span className="polvo-diff-counts__del">−{removed}</span>
    </span>
  );
}

/** A file's path, its folder quiet and its name in ink: "site/src/lib/" "date.ts". */
export function FilePath({ path, className }: { path: string; className?: string }) {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return (
    <span className={cx("polvo-file-path", className)}>
      {at >= 0 ? <span className="polvo-file-path__dir">{path.slice(0, at + 1)}</span> : null}
      {path.slice(at + 1)}
    </span>
  );
}

export interface DiffProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  path: string;
  /**
   * The changed parts, each a block of lines; blocks are set a little apart. Absent: the text is
   * not shown, and `note` says why.
   */
  hunks?: readonly (readonly DiffLine[])[];
  /** Instead of the lines: why they are not shown ("Contents not shown: a sensitive file"). */
  note?: string;
  /** Draws each line's `oldNo` and `newNo` in two columns before the sign. */
  showNumbers?: boolean;
  /** Colours the code: in `language`, else the one `path`'s extension names, else not at all. */
  highlight?: boolean;
  /** The language to colour in when `highlight` is on, whatever the path says. */
  language?: DiffLang;
  /**
   * Notes on lines, by the line's `newNo`: each is a full-width row right after that line (never
   * after a removed one), which stays in view when the lines scroll sideways.
   */
  notes?: Readonly<Record<number, ReactNode>>;
  /** Leaves out the path and counts, for a screen that shows them its own way. */
  hideHeader?: boolean;
}

type Hunks = readonly (readonly DiffLine[])[];

const count = (hunks: Hunks, kind: DiffLine["kind"]) =>
  hunks.reduce((n, h) => n + h.filter((l) => l.kind === kind).length, 0);

/**
 * One file's changes: its path and counts, then its lines in a mono box, added and removed lines
 * tinted and signed. Lines never wrap: a long one scrolls sideways inside the box, never the page.
 * A file whose text is not kept is its path and one quiet line.
 */
export const Diff = forwardRef<HTMLDivElement, DiffProps>(function Diff(
  {
    path,
    hunks,
    note,
    showNumbers = false,
    highlight = false,
    language,
    notes,
    hideHeader = false,
    className,
    ...rest
  },
  ref,
) {
  const shown = hunks && hunks.length > 0 ? hunks : null;
  const lang = highlight ? (language ?? languageForPath(path)) : undefined;
  const coloured = useMemo(() => (shown && lang ? colour(shown, lang) : null), [shown, lang]);
  const chars = showNumbers && shown ? numberChars(shown) : 0;
  const drawn = new Set<number>();
  return (
    <div {...rest} ref={ref} className={cx("polvo-diff", className)}>
      {hideHeader ? null : (
        <p className="polvo-diff__head">
          <FilePath path={path} />
          {shown ? (
            <DiffCounts added={count(shown, "added")} removed={count(shown, "removed")} />
          ) : null}
        </p>
      )}
      {shown ? (
        <div
          className="polvo-diff__box polvo-scroll"
          tabIndex={0}
          role="region"
          aria-label={`Changes in ${path}`}
          data-notes={notes ? "" : undefined}
        >
          <div
            className="polvo-diff__lines"
            data-numbers={showNumbers ? "" : undefined}
            style={showNumbers ? ({ "--polvo-diff-no-chars": chars } as CSSProperties) : undefined}
          >
            {shown.map((hunk, h) => (
              <div className="polvo-diff__hunk" key={h}>
                {hunk.map((line, i) => {
                  const n = line.kind === "removed" ? undefined : line.newNo;
                  const noted = notes && n !== undefined && notes[n] != null && !drawn.has(n);
                  if (noted) drawn.add(n);
                  return [
                    <Line key={i} line={line} numbers={showNumbers} tokens={coloured?.[h]?.[i]} />,
                    noted ? (
                      <div className="polvo-diff__note-row" key={`note-${i}`}>
                        {notes[n]}
                      </div>
                    ) : null,
                  ];
                })}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="polvo-diff__note">{note ?? "Contents not shown"}</p>
      )}
    </div>
  );
});

/** The widest line number's digits, at least 2, so both columns line up on every line. */
function numberChars(hunks: Hunks): number {
  let max = 0;
  for (const hunk of hunks) {
    for (const l of hunk) max = Math.max(max, l.oldNo ?? 0, l.newNo ?? 0);
  }
  return Math.max(2, String(max).length);
}

/**
 * Each line's tokens, by hunk and line. Each side of a hunk is coloured as one block (a removed
 * line in the old file's context, the rest in the new file's), so a comment that opens on one line
 * colours the next. A file past `HIGHLIGHT_MAX_CHARS` in all stays plain (null).
 */
function colour(hunks: Hunks, lang: DiffLang): CodeToken[][][] | null {
  let total = 0;
  for (const hunk of hunks) for (const l of hunk) total += l.text.length + 1;
  if (total > HIGHLIGHT_MAX_CHARS) return null;
  return hunks.map((hunk) => {
    const oldAt: number[] = [];
    const newAt: number[] = [];
    hunk.forEach((l, i) => {
      if (l.kind !== "added") oldAt.push(i);
      if (l.kind !== "removed") newAt.push(i);
    });
    const textOf = (at: number[]) => at.map((i) => hunk[i]!.text);
    const out: CodeToken[][] = [];
    if (hunk.some((l) => l.kind === "removed")) {
      const old = highlightLines(textOf(oldAt), lang);
      oldAt.forEach((i, j) => {
        if (hunk[i]!.kind === "removed") out[i] = old[j]!;
      });
    }
    const now = highlightLines(textOf(newAt), lang);
    newAt.forEach((i, j) => {
      out[i] = now[j]!;
    });
    return out;
  });
}

function Line({
  line,
  numbers,
  tokens,
}: {
  line: DiffLine;
  numbers: boolean;
  tokens: readonly CodeToken[] | undefined;
}) {
  const sign = line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " ";
  return (
    <span className="polvo-diff__line" data-kind={line.kind}>
      {numbers ? (
        <>
          <span className="polvo-diff__no" aria-hidden="true">
            {line.oldNo ?? ""}
          </span>
          <span className="polvo-diff__no" aria-hidden="true">
            {line.newNo ?? ""}
          </span>
        </>
      ) : null}
      <span className="polvo-diff__sign" aria-hidden="true">
        {sign}
      </span>
      <span>
        {line.kind === "added" ? <span className="polvo-sr-only">Added: </span> : null}
        {line.kind === "removed" ? <span className="polvo-sr-only">Removed: </span> : null}
        {line.text === "" ? " " : tokens ? <Tokens tokens={tokens} /> : line.text}
      </span>
    </span>
  );
}

/** Code as text nodes, each coloured run in its own span: never markup. */
function Tokens({ tokens }: { tokens: readonly CodeToken[] }) {
  return tokens.map((t, i) =>
    t.kind ? (
      <span key={i} className={`polvo-code--${t.kind}`}>
        {t.text}
      </span>
    ) : (
      t.text
    ),
  );
}
