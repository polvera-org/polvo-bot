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

/**
 * A goals header: a line that is only a goals label, on a heading (`## Goals`), a bullet
 * (`- Short-term goals (most important first):`) or alone (`**Goals**`), bold or not, with at most
 * one word before "goals" (`Sprint goals`, `Current goals`). `# Goals and settings` is a title, not
 * a header.
 */
const HEADER =
  /^(\s*)(#{1,6}\s+|[-*+]\s+)?(?:\*\*|__)?(?:[\w-]+\s+)?goals(?:\*\*|__)?\s*(?:\([^)]*\))?\s*:?\s*(?:\*\*|__)?\s*$/i;
const HEADING = /^#{1,6}\s/;
/** A list item: a number (`1.`, `2)`) or a bullet, with an optional task box (`- [ ]`). */
const ITEM = /^(\s*)(?:\d+[.)]|[-*+])\s+(?:\[[ xX]\]\s+)?(\S.*)$/;
/**
 * The template's own placeholders: `<goal>`, `<what GitHub shows, …>`, `<e.g. …>`. Never an
 * autolink (`<https://…>`), a type (`Result<T>`) or a comparison (`p95 < 200ms … > 99.9%`).
 */
const PLACEHOLDER = /<(?:goal|what GitHub shows[^<>]*|e\.g\.[^<>]*)>/i;

const indentOf = (s: string) => s.replace(/\t/g, "    ").length;

/** Lines after a leading front matter block (`---` … `---`); all lines when it has none or never closes. */
function body(lines: string[]): string[] {
  if (lines[0]?.trim() !== "---") return lines;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  return end < 0 ? lines : lines.slice(end + 1);
}

/**
 * The goals under the header at `at`: its list's shallowest items, in order (sub-steps under a
 * goal are not goals). Under a bullet header the list is the lines indented below it, up to the
 * next line as shallow as the header; under a heading or a lone label, up to the next heading, or
 * to a line of text at the margin once the list has begun (`**Preferences**`).
 */
function section(lines: string[], at: number): string[] {
  const head = HEADER.exec(lines[at]!)!;
  const bullet = head[2] !== undefined && !HEADING.test(head[2]);
  const depth = indentOf(head[1]!);
  const items: { indent: number; text: string }[] = [];
  for (const line of lines.slice(at + 1)) {
    if (HEADING.test(line)) break;
    if (line.trim() === "") continue;
    const lead = indentOf(/^\s*/.exec(line)![0]);
    if (bullet && lead <= depth) break;
    if (HEADER.test(line)) break;
    const m = ITEM.exec(line);
    if (m) items.push({ indent: indentOf(m[1]!), text: m[2]!.trim() });
    else if (!bullet && lead === 0 && items.length) break;
  }
  const top = Math.min(...items.map((i) => i.indent));
  return items.filter((i) => i.indent === top).map((i) => i.text);
}

/**
 * Pure. The note's text to its goals. Never answers `missing` or `unreadable`: those are the
 * reader's. When in doubt it reads goals as set: a false "none" quietly stops the owner's loop.
 * Each header is tried in order; the first with a real goal wins.
 */
export function readWorkGoals(text: string): WorkGoals {
  const lines = body(text.replace(/\r\n?/g, "\n").split("\n"));
  let placeholders = false;
  for (let at = 0; at < lines.length; at++) {
    if (!HEADER.test(lines[at]!)) continue;
    const found = section(lines, at);
    const goals = found.filter((g) => !PLACEHOLDER.test(g));
    if (goals.length)
      return { state: "set", goals: goals.slice(0, WORK_GOALS_MAX).map((g) => g.slice(0, WORK_GOAL_MAX_CHARS)) };
    if (found.length) placeholders = true;
  }
  return { state: placeholders ? "placeholder" : "empty", goals: [] };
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
