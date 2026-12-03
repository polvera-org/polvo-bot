// The Work loop's goals (work loop first run design 2.1): one rule, read from `work-loop.md` in the
// space's shared memory folder, shared by the gate (`work_status`), the lead's door and the web.
// A note that is missing, has no numbered goals, or holds only the template's `<...>` placeholders
// has no goals, and the loop starts nothing. Every state but `set` fails closed: a bug here can
// only make the loop quieter, never build without goals.
import type { SpaceRef } from "@polvo/kernel";

import type { SharedNote } from "../runs/memory.js";

/** The Work loop's settings note, in the space's shared memory folder. */
export const WORK_LOOP_NOTE = "work-loop.md";
export const WORK_GOAL_STATES = ["set", "missing", "empty", "placeholder", "unreadable"] as const;
export type WorkGoalState = (typeof WORK_GOAL_STATES)[number];
/** `goals` holds the counted goals, in order, only when `state` is `set`. */
export interface WorkGoals {
  state: WorkGoalState;
  goals: string[];
}

/** Goals kept at most; the rest are dropped. */
export const WORK_GOALS_MAX = 10;
/** The longest goal kept; the rest of it is cut. */
export const WORK_GOAL_MAX_CHARS = 300;

const HEADER = /^\s*(?:[-*+]\s+|#{1,6}\s+)?(?:short-term\s+)?goals\b/i;
const HEADING = /^#{1,6}\s/;
const TOP_BULLET = /^[-*+]\s/;
const GOAL = /^\s*\d+[.)]\s+(\S.*)$/;
const PLACEHOLDER = /<[^<>\n]+>/;

/** Lines after a leading front matter block (`---` … `---`); all lines when it has none or never closes. */
function body(lines: string[]): string[] {
  if (lines[0]?.trim() !== "---") return lines;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  return end < 0 ? lines : lines.slice(end + 1);
}

/** Pure. The note's text to its goals. Never answers `missing` or `unreadable`: those are the reader's. */
export function readWorkGoals(text: string): WorkGoals {
  const lines = body(text.replace(/\r\n?/g, "\n").split("\n"));
  const at = lines.findIndex((l) => HEADER.test(l));
  if (at < 0) return { state: "empty", goals: [] };
  const found: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (HEADING.test(line) || TOP_BULLET.test(line)) break;
    const m = GOAL.exec(line);
    if (m) found.push(m[1]!.trim());
  }
  if (!found.length) return { state: "empty", goals: [] };
  const goals = found.filter((g) => !PLACEHOLDER.test(g));
  if (!goals.length) return { state: "placeholder", goals: [] };
  return { state: "set", goals: goals.slice(0, WORK_GOALS_MAX).map((g) => g.slice(0, WORK_GOAL_MAX_CHARS)) };
}

/** Reads one note of the space's shared memory folder (`EngineMemory.sharedNote`). */
export type ReadSharedNote = (space: SpaceRef, name: string) => Promise<SharedNote>;

/**
 * The space's goals now, with the note's last change (null when it is not there). A note that is
 * not there is `missing`; a refused or failed read is `unreadable`. Never throws.
 */
export async function readNoteGoals(
  read: ReadSharedNote,
  space: SpaceRef,
): Promise<WorkGoals & { modifiedAt: string | null }> {
  let note: SharedNote;
  try {
    note = await read(space, WORK_LOOP_NOTE);
  } catch {
    // ignore: a read that fails is the `unreadable` state, which keeps the loop quiet (fails closed)
    return { state: "unreadable", goals: [], modifiedAt: null };
  }
  if (!note.ok) return { state: note.reason === "not_found" ? "missing" : "unreadable", goals: [], modifiedAt: null };
  return { ...readWorkGoals(note.text), modifiedAt: note.modifiedAt };
}
