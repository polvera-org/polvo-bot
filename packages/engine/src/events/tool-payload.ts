// What a tool row keeps of a call's diff, input and output (tool-call-rows design 2.3). Pure
// functions: the RunLog applies them to every producer's events, so every harness gets the same
// caps. Text is redacted whole before any cut (the RunLog passes its redactor), so a cut never
// leaves part of a secret that no longer matches; the RunLog redacts the whole event again after.
import { clip, isRecord } from "@polvo/base";
import type { HarnessDiff, ToolDiff, ToolOutput } from "@polvo/kernel";

/** Lines kept around a change. */
export const DIFF_CONTEXT_LINES = 3;
/** Largest side (old or new text) of one file, after trimming. */
export const MAX_DIFF_SIDE = 24_000;
/** Most text one call keeps across all its diffs, start and updates together. */
export const MAX_DIFF_TOTAL = 64_000;
/** Files kept per diff; the run's report still lists every file. */
export const MAX_DIFF_FILES = 50;
/** Longest path kept for a diff entry; every kept path counts against the call's total. */
export const MAX_DIFF_PATH = 1_024;
/** Longest summary a call's row keeps, as ACP clips a title. */
export const MAX_TOOL_SUMMARY = 200;
/** Output read before redaction: the last 64 KiB, from its first whole line. */
export const MAX_OUTPUT_RAW = 65_536;
/** Output kept: the last 4096 characters. */
export const MAX_OUTPUT_TAIL = 4_096;
/** A cut tail starts at its first line when one begins this close to the cut. */
export const OUTPUT_LINE_CUT = 200;

/** The input keys that name the one file a call works on (`notebook_path`: NotebookEdit). */
const PATH_KEYS = ["file_path", "path", "notebook_path", "filePath"] as const;

interface TextDiff {
  path: string;
  oldText?: string;
  newText: string;
  startLine?: number;
}

/** `oldText` and `newText` trimmed to the changed lines plus context, with where they start. */
function trimmed(path: string, oldText: string, newText: string): TextDiff {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const max = Math.min(a.length, b.length);
  let head = 0;
  while (head < max && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const from = Math.max(0, head - DIFF_CONTEXT_LINES);
  const cut = Math.max(0, tail - DIFF_CONTEXT_LINES);
  return {
    path,
    oldText: a.slice(from, a.length - cut).join("\n"),
    newText: b.slice(from, b.length - cut).join("\n"),
    startLine: from + 1,
  };
}

/**
 * A call's diff as a tool row keeps it, entry by entry: a sensitive path or a binary text keeps
 * its path only, an edit is redacted side by side and then trimmed to its change, and a side over
 * 24 000 characters or one past the call's 64 000 character total is too large. Redacting before
 * the trim keeps a private key's armour line with its body. Every path is clipped to 1 KB and
 * counts against the total, an omitted entry's too.
 *
 * The total is the sum of the latest size per path: an agent sends every file of a call again on
 * each update (ACP: the latest text per path), so a file sent again replaces its earlier charge
 * instead of adding to it. `before` is what the call kept so far, per path; `sizes` the same after
 * this diff, for its next update, and `kept` their sum. A path twice in one diff counts twice.
 */
export function boundDiff(
  raw: readonly (HarnessDiff | ToolDiff)[],
  isSensitive: (path: string) => boolean,
  redact: (s: string) => string,
  before: ReadonlyMap<string, number> = new Map(),
): { diff: ToolDiff[]; kept: number; sizes: Map<string, number> } {
  const diff: ToolDiff[] = [];
  const sizes = new Map(before);
  let kept = 0;
  for (const size of sizes.values()) kept += size;
  const seen = new Set<string>();
  for (const d of raw.slice(0, MAX_DIFF_FILES)) {
    const path = clip(redact(d.path), MAX_DIFF_PATH);
    if (!seen.has(path)) {
      // Sent again: its earlier charge goes, the new one below replaces it.
      seen.add(path);
      kept -= sizes.get(path) ?? 0;
      sizes.delete(path);
    }
    const charge = (n: number) => {
      kept += n;
      sizes.set(path, (sizes.get(path) ?? 0) + n);
    };
    charge(path.length);
    if ("omitted" in d) {
      diff.push({ path, omitted: d.omitted });
      continue;
    }
    if (isSensitive(d.path)) {
      diff.push({ path, omitted: "sensitive" });
      continue;
    }
    if (d.newText.includes("\u0000") || d.oldText?.includes("\u0000")) {
      diff.push({ path, omitted: "binary" });
      continue;
    }
    const newText = redact(d.newText);
    const entry: TextDiff =
      d.oldText === undefined ? { path, newText } : trimmed(path, redact(d.oldText), newText);
    const oldSize = entry.oldText?.length ?? 0;
    const newSize = entry.newText.length;
    if (oldSize > MAX_DIFF_SIDE || newSize > MAX_DIFF_SIDE || kept + oldSize + newSize > MAX_DIFF_TOTAL) {
      diff.push({ path, omitted: "too_large" });
      continue;
    }
    charge(oldSize + newSize);
    diff.push(entry);
  }
  return { diff, kept, sizes };
}

/** A call's summary as its row keeps it: redacted whole, then clipped to 200 characters. */
export function boundSummary(summary: string, redact: (s: string) => string): string {
  return clip(redact(summary), MAX_TOOL_SUMMARY);
}

/** The one file an input names (a key of `PATH_KEYS`), or null. */
function inputPath(input: unknown): string | null {
  if (!isRecord(input)) return null;
  for (const k of PATH_KEYS) if (typeof input[k] === "string") return input[k];
  return null;
}

/**
 * True when a call works on a sensitive file (SAFE-5): a path of its diff, or the file its input
 * names. Its input is then cut to `pathOnly`, so a `Write .env` never stores the file's content.
 */
export function touchesSensitive(
  input: unknown,
  diff: readonly { path: string }[] | undefined,
  isSensitive: (path: string) => boolean,
): boolean {
  const path = inputPath(input);
  return (path !== null && isSensitive(path)) || (diff ?? []).some((d) => isSensitive(d.path));
}

/** What splits a command into words: whitespace and shell operators (`;&|<>()`, backticks, `=`). */
const COMMAND_WORD_SPLIT = /[\s;&|<>()`=]+/;

/**
 * True when a terminal call's command names a sensitive file (SAFE-5) as one of its words, as in
 * `cat ~/.aws/credentials` or `head -5 .netrc && echo ok`: its output would be that file's content,
 * which no redaction shape is sure to cover. `command` is a string, or an argv (`["sh", "-c", …]`).
 * Quotes are stripped, so `cat ".env"` counts. The input itself is not cut: the command stays on
 * its row, only its output goes.
 */
export function commandNamesSensitive(input: unknown, isSensitive: (path: string) => boolean): boolean {
  if (!isRecord(input)) return false;
  const { command } = input;
  const text =
    typeof command === "string"
      ? command
      : Array.isArray(command)
        ? command.filter((w): w is string => typeof w === "string").join(" ")
        : null;
  if (text === null) return false;
  return text
    .split(COMMAND_WORD_SPLIT)
    .map((w) => w.replace(/['"]/g, ""))
    .some((w) => w !== "" && isSensitive(w));
}

/** An input with only the keys that name its file. */
export function pathOnly(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(input)) return out;
  for (const k of PATH_KEYS) if (typeof input[k] === "string") out[k] = input[k];
  return out;
}

/** A private key's armour lines, PEM or PGP (`… PRIVATE KEY BLOCK-----`), as the redactor's shape. */
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

/**
 * The last 64 KiB of an output, made safe to redact: started at its first whole line (unless only
 * whitespace follows it, as after one long line, which is then kept as cut), and, when the cut fell
 * inside a private key (an END line before any BEGIN), started after that key's END line. The
 * redactor needs a key's BEGIN line to find it; a key without one would be kept as is.
 */
function outputWindow(raw: string): string {
  let window = raw.slice(-MAX_OUTPUT_RAW);
  const nl = window.indexOf("\n");
  if (nl !== -1 && /\S/.test(window.slice(nl + 1))) window = window.slice(nl + 1);
  const end = PEM_END.exec(window);
  if (!end) return window;
  const begin = PEM_BEGIN.exec(window);
  if (begin && begin.index < end.index) return window;
  const after = window.indexOf("\n", end.index);
  return after === -1 ? "" : window.slice(after + 1);
}

/**
 * What a terminal call printed, as a tool row keeps it: the last 64 KiB (from a whole line, never
 * inside a private key) redacted whole, then its last 4096 characters, started at a line when one
 * begins near the cut. Redacting before the cut means a secret is never split by it and missed.
 */
export function boundOutput(raw: string, redact: (s: string) => string, exitCode?: number): ToolOutput {
  let truncated = raw.length > MAX_OUTPUT_RAW;
  let text = redact(truncated ? outputWindow(raw) : raw);
  if (text.length > MAX_OUTPUT_TAIL) {
    truncated = true;
    text = text.slice(-MAX_OUTPUT_TAIL);
    const nl = text.indexOf("\n");
    if (nl !== -1 && nl < OUTPUT_LINE_CUT) text = text.slice(nl + 1);
  }
  return {
    text,
    truncated,
    ...(exitCode !== undefined && Number.isInteger(exitCode) ? { exitCode } : {}),
  };
}
