import type { CompactionNumbers, ReportFile, ThreadDividerReason } from "@polvo/shared";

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

export type DividerKind = ThreadDividerReason | "compact-self" | "compacting" | "hidden";

/**
 * What a compaction did to the context, in one quantity (tokens held by the conversation):
 * "136,307 → 28,400 tokens", "136,307 → ~28,400 tokens" for an estimate. A side nobody measured
 * says so (#632): "136,307 tokens → size unknown" when the after is not measured or is not smaller
 * than the before, "Size unknown → 28,400 tokens" when the before is not, "Size unknown" when
 * neither is. A missing count (or a 0) is never drawn as 0 or "?". Null when there was no
 * compaction.
 */
export function compactionNumbers(c: CompactionNumbers | undefined): string | null {
  if (!c) return null;
  const n = (v: number) => v.toLocaleString("en-US");
  // A report of 0 (a refused turn) is no count either.
  const known = (v: number | null) => (v !== null && v > 0 ? v : null);
  const before = known(c.tokensBefore);
  let after = known(c.tokensAfter);
  // An after that is not smaller than the before is no compaction result worth drawing (Codex's
  // estimate runs high): the size after is taken as unknown. The API keeps the honest numbers.
  if (before !== null && after !== null && after >= before) after = null;
  if (before === null && after === null) return "Size unknown";
  const mark = c.tokensAfterEstimated ? "~" : "";
  if (before !== null && after !== null) return `${n(before)} → ${mark}${n(after)} tokens`;
  if (before !== null) return `${n(before)} tokens → size unknown`;
  return `Size unknown → ${mark}${n(after as number)} tokens`;
}

/** The line a divider draws, and the one sentence behind it. */
export function dividerWords(
  kind: DividerKind,
  agent: string,
  /** `handover`: where it continues, "on Codex · Auto, in docs-site" (`continueWords`). */
  where?: string,
): { label: string; why: string } {
  switch (kind) {
    case "handover":
      return {
        label: where ? `${agent} continues ${where}, from a summary` : `${agent} continues from a summary`,
        why: `The chat moved to another program, model or start folder. ${agent} carries on from a summary of the conversation above, so some detail may not have made it.`,
      };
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
