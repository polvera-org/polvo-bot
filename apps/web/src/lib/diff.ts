/** A small line diff for "what changed" and for reading a proposal against the owner's own text. */

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Longest-common-subsequence diff by line. Inputs are instructions, so a few hundred lines. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "removed", text: a[i++]! });
    } else {
      out.push({ kind: "added", text: b[j++]! });
    }
  }
  while (i < n) out.push({ kind: "removed", text: a[i++]! });
  while (j < m) out.push({ kind: "added", text: b[j++]! });
  return out;
}

/** Most cells `lineDiff`'s table may hold; past it the diff is skipped rather than freeze the page. */
export const MAX_DIFF_CELLS = 250_000;

/** True when `lineDiff(before, after)` stays within `MAX_DIFF_CELLS`. */
export const canDiff = (before: string, after: string): boolean =>
  before.split("\n").length * after.split("\n").length <= MAX_DIFF_CELLS;

export const hasChanges =(lines: DiffLine[]): boolean => lines.some((l) => l.kind !== "same");

/** A run of a diff's lines: a change with the lines around it, or unchanged lines folded away. */
export interface DiffPart {
  hidden: boolean;
  lines: DiffLine[];
}

/**
 * Every line of `lines`, in order, cut into parts: each change with up to `context` unchanged
 * lines before and after it (changes whose context overlaps or touches share one part), and the
 * unchanged lines between them hidden. A gap shorter than `minHidden` lines stays shown.
 */
export function foldDiff(lines: readonly DiffLine[], context = 5, minHidden = 2): DiffPart[] {
  const ranges: { start: number; end: number }[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === "same") continue;
    const start = Math.max(0, index - context);
    const end = Math.min(lines.length, index + context + 1);
    const last = ranges.at(-1);
    if (last && start - last.end < minHidden) last.end = end;
    else ranges.push({ start, end });
  }
  const first = ranges.at(0);
  const last = ranges.at(-1);
  if (first && first.start < minHidden) first.start = 0;
  if (last && lines.length - last.end < minHidden) last.end = lines.length;
  // Only slices below: a spread into push() overflows the stack on a change of many lines.
  const parts: DiffPart[] = [];
  let at = 0;
  for (const { start, end } of ranges) {
    if (start > at) parts.push({ hidden: true, lines: lines.slice(at, start) });
    parts.push({ hidden: false, lines: lines.slice(start, end) });
    at = end;
  }
  if (at < lines.length) {
    parts.push({ hidden: lines.length - at >= minHidden, lines: lines.slice(at) });
  }
  return parts;
}

export function diffHunks(before: string, after: string, context = 3): DiffLine[][] {
  return foldDiff(lineDiff(before, after), context, 1)
    .filter((p) => !p.hidden)
    .map((p) => p.lines);
}

export interface TrimmedDiff {
  /** Every line of the new text, with the old text's lines that go, in place. */
  lines: DiffLine[];
  /** True when what was left to compare was too large: old lines shown removed, new lines added. */
  tooLarge: boolean;
}

/**
 * The whole of `after` as a diff against `before`: lines both texts share at the top and bottom
 * are set aside first, so a local edit to a long text still diffs. If what is left in the middle
 * is too large for `lineDiff`, the old middle shows as removed and the new as added: an edit
 * never shows as only added.
 */
export function trimmedDiff(before: string, after: string): TrimmedDiff {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const midBefore = a.slice(head, a.length - tail);
  const midAfter = b.slice(head, b.length - tail);
  // A pure insertion or deletion needs no comparison.
  const fits =
    midBefore.length === 0 || midAfter.length === 0 || canDiff(midBefore.join("\n"), midAfter.join("\n"));
  const middle: DiffLine[] =
    midBefore.length && midAfter.length && fits
      ? lineDiff(midBefore.join("\n"), midAfter.join("\n"))
      : midBefore
          .map((text): DiffLine => ({ kind: "removed", text }))
          .concat(midAfter.map((text): DiffLine => ({ kind: "added", text })));
  const same = (lines: string[]): DiffLine[] => lines.map((text) => ({ kind: "same", text }));
  return {
    lines: same(a.slice(0, head)).concat(middle, same(a.slice(a.length - tail))),
    tooLarge: !fits,
  };
}
