import { runImageType, type StepKind, type ToolDiff } from "@polvo/shared";

import { lineDiff, type DiffLine } from "../../lib/diff";
import {
  formatDuration,
  isRunning,
  pendingApproval,
  turnItems,
  type RunPart,
  type RunView,
  type WorkStep,
} from "./run";
import { plural } from "./words";

/**
 * A turn as the conversation prints it: what the agent said and showed, and its tool calls as rows
 * between, in the order they happened. Calls in a row with nothing said between them are one list;
 * a long finished list folds into one line (`foldRun`).
 */

/** Where one call is. `needs`: the run is stopped at a question for the owner about it. */
export type RowState = "running" | "done" | "failed" | "needs";

export interface StepEntry {
  kind: "step";
  step: WorkStep;
  state: RowState;
}
/** Calls folded into one line: the same rows, under it, once opened. */
export interface FoldEntry {
  kind: "fold";
  /** The first call's id: the fold keeps it while it grows. */
  id: string;
  steps: StepEntry[];
}
/**
 * Pictures the agent read one after another, shown, not folded (#343): one picture open at
 * first, more as a grid. `runId`: the run whose folders they are served from.
 */
export interface ImagesEntry {
  kind: "images";
  /** The first read's id: the grid keeps it while it grows. */
  id: string;
  runId: string;
  steps: StepEntry[];
}
export type RowEntry = StepEntry | FoldEntry | ImagesEntry;

export type TurnBlock =
  | { kind: "part"; part: RunPart; first: boolean; last: boolean }
  | { kind: "rows"; id: string; rows: RowEntry[] };

/**
 * The call the run is stopped at, waiting for the owner: the one its approval names, else the
 * newest call still open when it asked. Null when nothing waits.
 */
function askingStep(view: RunView): string | null {
  if (!isRunning(view)) return null;
  const asked = pendingApproval(view);
  if (!asked) return null;
  if (asked.toolCallId && view.steps.some((s) => s.id === asked.toolCallId && s.ok === null))
    return asked.toolCallId;
  const open = view.steps.filter((s) => s.ok === null && s.seq < asked.seq).at(-1);
  return open?.id ?? null;
}

/**
 * A call's state. A call left open when its run ended (a restart) is not running any more: it is
 * over, with no word on how it went (`done`; its row says "Stopped").
 */
export function stepState(step: WorkStep, view: RunView, asking = askingStep(view)): RowState {
  if (step.id === asking) return "needs";
  if (step.ok === false) return "failed";
  if (step.ok === null) return isRunning(view) ? "running" : "done";
  return "done";
}

/** A list of this many finished calls, or more, folds once it is over. */
const FOLD_AT = 4;
/** While the agent works, the newest calls of the list it is adding to stay rows. */
const KEEP_LIVE = 3;

/**
 * One list of calls in a row, folded where the rule says. `growing`: the agent is still adding to
 * this list (the newest list of a turn that runs).
 *
 * - A list of 3 or fewer is plain rows.
 * - A finished list of 4 or more folds into one line.
 * - While growing, the newest 3 stay rows; older finished ones fold above them (two or more: one
 *   alone stays a row).
 * - A failure, a question for the owner and a running call never fold: each ends the list there,
 *   and the calls after it start a new one.
 * - Order never changes.
 */
export function foldRun(run: readonly StepEntry[], growing: boolean): RowEntry[] {
  const keepFrom = growing ? Math.max(0, run.length - KEEP_LIVE) : run.length;
  const out: RowEntry[] = [];
  let pack: StepEntry[] = [];
  const flush = (min: number) => {
    if (pack.length >= min) out.push({ kind: "fold", id: pack[0]!.step.id, steps: pack });
    else out.push(...pack);
    pack = [];
  };
  for (const entry of run.slice(0, keepFrom)) {
    if (entry.state === "done") {
      pack.push(entry);
    } else {
      flush(FOLD_AT);
      out.push(entry);
    }
  }
  // What is left touches the rows kept for the live list (growing), or ends the list (over).
  flush(growing ? 2 : FOLD_AT);
  out.push(...run.slice(keepFrom));
  return out;
}

/**
 * The picture a read call looked at, or null when it is not one. The one place that tells: every
 * harness reports a read as kind `read` (its own name, or ACP's kind) with the file in its input
 * (`pathOf`), and the file's extension says whether it is a picture (`runImageType`).
 */
export function imagePathOf(step: WorkStep): string | null {
  if (step.kind !== "read") return null;
  const path = pathOf(step);
  return path && runImageType(path) ? path : null;
}

/** A picture read that worked: the only kind shown as a picture. */
const shownPicture = (e: StepEntry): boolean =>
  e.state === "done" && e.step.ok === true && imagePathOf(e.step) !== null;

/**
 * One list of calls with its pictures drawn: each run of pictures read one after another is one
 * `images` entry, and the calls between them fold by `foldRun`. Only the list's last stretch can
 * still be growing.
 */
function withPictures(run: readonly StepEntry[], growing: boolean, runId: string): RowEntry[] {
  const out: RowEntry[] = [];
  let calls: StepEntry[] = [];
  let pictures: StepEntry[] = [];
  const flushPictures = () => {
    if (pictures.length > 0) out.push({ kind: "images", id: pictures[0]!.step.id, runId, steps: pictures });
    pictures = [];
  };
  for (const entry of run) {
    if (shownPicture(entry)) {
      if (calls.length > 0) out.push(...foldRun(calls, false));
      calls = [];
      pictures.push(entry);
    } else {
      flushPictures();
      calls.push(entry);
    }
  }
  flushPictures();
  if (calls.length > 0) out.push(...foldRun(calls, growing));
  return out;
}

/** The turn, in order: parts, and lists of calls folded where the rule says. */
export function turnBlocks(view: RunView): TurnBlock[] {
  const items = turnItems(view);
  const asking = askingStep(view);
  const live = isRunning(view);
  const isText = (i: number) => {
    const item = items[i];
    return item?.kind === "part" && item.part.kind === "text";
  };
  const blocks: TurnBlock[] = [];
  let run: StepEntry[] = [];
  const close = (growing: boolean) => {
    if (run.length === 0) return;
    blocks.push({ kind: "rows", id: run[0]!.step.id, rows: withPictures(run, growing, view.runId) });
    run = [];
  };
  items.forEach((item, i) => {
    if (item.kind === "step") {
      run.push({ kind: "step", step: item.step, state: stepState(item.step, view, asking) });
      return;
    }
    close(false);
    blocks.push({ kind: "part", part: item.part, first: !isText(i - 1), last: !isText(i + 1) });
  });
  close(live);
  return blocks;
}

/* ---- times ---- */

/** A finished call's time: "0.4s", "1.1s", "18s", "15 min". */
export function stepTime(ms: number): string {
  if (ms < 100) return "<0.1s";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  return formatDuration(ms);
}

/** A running call's time so far, ticking: "0:09", "1:42", "12:05". */
export function liveTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** From the first call's start to the last one's end: calls may overlap. Null: none finished. */
export function spanMs(steps: readonly WorkStep[]): number | null {
  let start = Infinity;
  let end = -Infinity;
  for (const s of steps) {
    const at = Date.parse(s.startedAt);
    if (Number.isNaN(at)) continue;
    start = Math.min(start, at);
    end = Math.max(end, at + (s.durationMs ?? 0));
  }
  return end >= start ? end - start : null;
}

/* ---- a folded list in words ---- */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The file a call is about, where its input names one. */
export function pathOf(step: WorkStep): string {
  const input = isRecord(step.input) ? step.input : {};
  return text(input.file_path) || text(input.path) || text(input.notebook_path);
}

const fileName = (path: string): string => path.replace(/[/\\]+$/, "").split(/[/\\]/).at(-1) ?? path;

/** A path that starts from a root or home: `/…`, `~…`, `C:…`, `\\box\…`. */
const isAbsolutePath = (path: string): boolean => /^(?:[/\\~]|[A-Za-z]:)/.test(path);

/**
 * The path a chat's change pane can name for a file an edit touched: relative to the folder, as
 * the session's diff lists it. Null for a path from a root or home, or one that leaves the folder.
 */
export function changePathOf(path: string): string | null {
  const rel = path.replace(/^(?:\.[/\\])+/, "").replaceAll("\\", "/");
  if (rel === "" || isAbsolutePath(rel) || rel.split("/").includes("..")) return null;
  return rel;
}

/**
 * How a picture the agent read is named under it (#376). A path relative to the run's folder, as
 * it was given; anything else by its file name alone, so the server's own folders (a checkout is
 * three lines of ids) never show. The full path stays in its `title`.
 */
export function pictureLabel(path: string): string {
  const rel = path.replace(/^(?:\.[/\\])+/, "");
  if (isAbsolutePath(rel) || rel.split(/[/\\]/).includes("..")) return fileName(path);
  return rel;
}

const times = (n: number, verb: string, what: string): string =>
  n === 1 ? `${verb} ${what}` : n === 2 ? `${verb} ${what} twice` : `${verb} ${what} ${n} times`;

/** One kind's share of a folded list: files by distinct path, everything else by call. */
function kindWords(kind: StepKind, steps: readonly WorkStep[]): string {
  const n = steps.length;
  const files = (verb: string) => {
    const paths = new Set(steps.map(pathOf));
    if (paths.size === 1 && !paths.has("")) return `${verb} ${fileName([...paths][0]!)}`;
    const count = paths.has("") ? n : paths.size;
    return `${verb} ${count === 1 ? "a file" : `${count} files`}`;
  };
  switch (kind) {
    case "read":
      return files("read");
    case "edit":
      return files("edited");
    case "search":
      return n === 1 ? "searched the files" : n === 2 ? "searched twice" : `searched ${n} times`;
    case "terminal":
      return n === 1 ? "ran a command" : `ran ${n} commands`;
    case "web":
      return times(n, "used", "the web");
    case "skill":
      return n === 1 ? "used a skill" : `used ${n} skills`;
    case "app":
      return n === 1 ? "used a tool" : `used ${n} tools`;
    case "other":
      return n === 1 ? "took one more step" : `took ${n} more steps`;
  }
}

/** "Read 5 files, searched twice, ran 2 commands, edited date.ts": by kind, in order of first use. */
export function foldWords(steps: readonly WorkStep[]): string {
  const byKind = new Map<StepKind, WorkStep[]>();
  for (const s of steps) byKind.set(s.kind, [...(byKind.get(s.kind) ?? []), s]);
  const words = [...byKind].map(([kind, list]) => kindWords(kind, list)).join(", ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "10 steps", and how long they took ("21s"), apart so a phone can drop it. */
export function foldMeta(steps: readonly WorkStep[]): { count: string; time: string | null } {
  const ms = spanMs(steps);
  return { count: plural(steps.length, "step"), time: ms === null ? null : stepTime(ms) };
}

/* ---- an edit's files ---- */

export interface DiffFileView {
  path: string;
  /** Blocks of lines, one per changed region. Null: its text is not shown (`note`). */
  hunks: DiffLine[][] | null;
  note: string | null;
  added: number;
  removed: number;
}

const OMITTED: Record<Extract<ToolDiff, { omitted: string }>["omitted"], string> = {
  sensitive: "Contents not shown: a sensitive file",
  binary: "Contents not shown: a binary file",
  too_large: "Contents not shown: too large to show",
};

function regionLines(d: Extract<ToolDiff, { newText: string }>): DiffLine[] {
  // A new file (or one the harness gave no before for): every line is new.
  if (d.oldText === undefined)
    return d.newText === "" ? [] : d.newText.split("\n").map((t) => ({ kind: "added", text: t }));
  return lineDiff(d.oldText, d.newText);
}

/**
 * An edit call's files, one each, in the order first named: its regions as blocks of lines, or why
 * they are not shown. No line numbers: an edit's numbers are its fragment's, not the file's.
 */
export function diffFiles(diffs: readonly ToolDiff[]): DiffFileView[] {
  const files = new Map<string, DiffFileView>();
  for (const d of diffs) {
    const file = files.get(d.path) ?? { path: d.path, hunks: null, note: null, added: 0, removed: 0 };
    files.set(d.path, file);
    if ("omitted" in d) {
      if (!file.hunks) file.note = OMITTED[d.omitted];
      continue;
    }
    const lines = regionLines(d);
    file.hunks = [...(file.hunks ?? []), lines];
    file.note = null;
    file.added += lines.filter((l) => l.kind === "added").length;
    file.removed += lines.filter((l) => l.kind === "removed").length;
  }
  return [...files.values()];
}

/** An edit call's lines added and removed, over all its files. Null: no diff said. */
export function diffTotals(diffs: readonly ToolDiff[] | null): { added: number; removed: number } | null {
  if (!diffs || diffs.length === 0) return null;
  const files = diffFiles(diffs);
  if (files.every((f) => f.hunks === null)) return null;
  return files.reduce(
    (t, f) => ({ added: t.added + f.added, removed: t.removed + f.removed }),
    { added: 0, removed: 0 },
  );
}
