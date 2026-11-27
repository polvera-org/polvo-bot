import type { CompactionNumbers, ReportFile, ThreadDividerReason } from "@polvo/shared";

import type { Harness } from "../../api";

/** Words and small formatters the chat screens share. No jargon: see docs/design/ux.md, "Words". */

/** "14:05" in the owner's own clock. */
export function clock(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );
}

/** What can happen to a file: a turn's changes, plus `type_changed` from a memory commit. */
export type FileStatus = ReportFile["status"] | "type_changed";

const FILE_VERBS: Record<FileStatus, string> = {
  added: "New",
  modified: "Edited",
  deleted: "Removed",
  renamed: "Renamed",
  type_changed: "Replaced",
};

/** "Edited", "New", "Removed", "Renamed", "Replaced" (a file that became a link, or the other way
    round): what happened to a file, as a word. */
export const fileVerb = (status: FileStatus): string => FILE_VERBS[status];

/** "notes.md" from "docs/drafts/notes.md"; the folder is shown apart, quieter. */
export function splitPath(path: string): { folder: string; name: string } {
  const at = path.lastIndexOf("/");
  return at === -1 ? { folder: "", name: path } : { folder: path.slice(0, at + 1), name: path.slice(at + 1) };
}

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** "Changed 3 files" (private files, which are never shown or kept, are not counted). */
export function changesHeadline(files: readonly ReportFile[]): string {
  const shown = files.filter((f) => !f.hidden).length;
  return shown === 0 ? "Changed a private file" : `Changed ${plural(shown, "file")}`;
}

/**
 * What a conversation thinks with, in the names the owner knows: "Claude Sonnet",
 * "Cursor · GPT-5". Falls back to the raw ids when the program is not switched on any more.
 */
export function thinksWith(
  harnesses: readonly Harness[] | undefined,
  harness: string,
  model: string,
): string {
  const program = harnesses?.find((h) => h.id === harness);
  const modelName = program?.models.find((m) => m.id === model)?.name ?? model;
  const programName = program?.name ?? harness;
  return modelName.toLowerCase().includes(programName.toLowerCase())
    ? modelName
    : `${programName} · ${modelName}`;
}

export type DividerKind = ThreadDividerReason | "compact-self" | "compacting" | "hidden";

/** "16,006 tokens → about 601", or null when neither side is known. */
export function compactionNumbers(c: CompactionNumbers | undefined): string | null {
  if (!c || (c.tokensBefore === null && c.tokensAfter === null)) return null;
  const n = (v: number) => v.toLocaleString("en-US");
  const before = c.tokensBefore === null ? "?" : `${n(c.tokensBefore)} tokens`;
  const after = c.tokensAfter === null ? "?" : `about ${n(c.tokensAfter)}`;
  return `${before} → ${after}`;
}

/** The line a divider draws, and the one sentence behind it. */
export function dividerWords(kind: DividerKind, agent: string): { label: string; why: string } {
  switch (kind) {
    case "new":
      return {
        label: "New conversation",
        why: `${agent} started fresh here and does not remember what is above this line. You can still read it.`,
      };
    case "compacting":
      return {
        label: "Compacting the conversation…",
        why: `${agent} is summing up the conversation so far. You can send a message again when it is done.`,
      };
    case "compact":
    case "compact-self":
      return {
        label: "Conversation compacted here",
        why: `The messages above were summed up, and ${agent} carries on from that summary. Nothing you see was removed.`,
      };
    case "workspace-changed":
      return {
        label: "Moved to another folder",
        why: `From here ${agent} works in a different folder, so it started a new conversation.`,
      };
    case "hidden":
      return {
        label: "Earlier messages hidden",
        why: "You cleared this chat. The earlier messages are hidden; what the agent made (files, pages) is still there.",
      };
  }
}
