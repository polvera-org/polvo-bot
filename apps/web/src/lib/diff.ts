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

export function diffHunks(before: string, after: string, context = 3): DiffLine[][] {
  const lines = lineDiff(before, after);
  const ranges: { start: number; end: number }[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.kind === "same") continue;
    const start = Math.max(0, index - context);
    const end = index + context + 1;
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  }
  return ranges.map(({ start, end }) => lines.slice(start, end));
}
