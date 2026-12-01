import { forwardRef, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

/** One line of a diff: kept as it was, added, or removed. */
export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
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
}

const count = (hunks: readonly (readonly DiffLine[])[], kind: DiffLine["kind"]) =>
  hunks.reduce((n, h) => n + h.filter((l) => l.kind === kind).length, 0);

/**
 * One file's changes: its path and counts, then its lines in a mono box, added and removed lines
 * tinted and signed. Lines never wrap: a long one scrolls sideways inside the box, never the page.
 * A file whose text is not kept is its path and one quiet line.
 */
export const Diff = forwardRef<HTMLDivElement, DiffProps>(function Diff(
  { path, hunks, note, className, ...rest },
  ref,
) {
  const shown = hunks && hunks.length > 0 ? hunks : null;
  return (
    <div {...rest} ref={ref} className={cx("polvo-diff", className)}>
      <p className="polvo-diff__head">
        <FilePath path={path} />
        {shown ? (
          <DiffCounts added={count(shown, "added")} removed={count(shown, "removed")} />
        ) : null}
      </p>
      {shown ? (
        <div
          className="polvo-diff__box polvo-scroll"
          tabIndex={0}
          role="region"
          aria-label={`Changes in ${path}`}
        >
          <div className="polvo-diff__lines">
            {shown.map((hunk, h) => (
              <div className="polvo-diff__hunk" key={h}>
                {hunk.map((line, i) => (
                  <Line key={i} line={line} />
                ))}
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

function Line({ line }: { line: DiffLine }) {
  const sign = line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " ";
  return (
    <span className="polvo-diff__line" data-kind={line.kind}>
      <span className="polvo-diff__sign" aria-hidden="true">
        {sign}
      </span>
      <span>
        {line.kind === "added" ? <span className="polvo-sr-only">Added: </span> : null}
        {line.kind === "removed" ? <span className="polvo-sr-only">Removed: </span> : null}
        {line.text === "" ? " " : line.text}
      </span>
    </span>
  );
}
