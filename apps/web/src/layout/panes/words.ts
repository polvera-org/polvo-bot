import { MAX_PANES, MAX_TABS } from "@polvo/shared";

import type { Refusal } from "./ops";
import type { PaneDir } from "./tree";

/**
 * The sentences of the tabs and panes, from the mockup's toasts (docs/design/multiplexing). One
 * place, so the ops' refusals and the stage's notices read the same everywhere.
 */

/** Why an op changed nothing. `dir` is the split asked for (for `no-room`). */
export function refusalWords(refused: Refusal, dir: PaneDir = "row"): string {
  switch (refused) {
    case "cap":
      return `${MAX_PANES} panes is the limit for one group. Close one first, or zoom the one you need.`;
    case "no-room":
      return `No room to split this pane ${dir === "row" ? "sideways" : "downwards"} and keep both readable. Try the other direction or another pane.`;
    case "group-in-group":
      return "A group cannot go inside another group. Drag one of its panes instead.";
    case "nothing-to-evict":
      return `${MAX_TABS} tabs is the limit, and none of them can close by itself. Close one first.`;
    case "bad-content":
      return "This cannot open in a tab.";
    case "already-in-group":
      return "This group shows that already. Drop it on another group, or its own tab.";
  }
}

/** An open that went to the content where it already was, in a group. */
export const tookYouThere = (label: string, group: string) =>
  `${label} is open in "${group}". Took you there.`;

/** An open beside, or into a pane, of a content already in this tab. */
export const alreadyHere = (label: string, where: "group" | "tab") =>
  `${label} is already in this ${where}.`;

/** A group closed down to one pane. */
export const plainAgain = (name: string | null) =>
  name ? `"${name}" is a plain tab again: one pane left.` : "One pane left: a plain tab again.";

/**
 * A group's automatic name from its panes' labels, in reading order (empty panes left out):
 * "Ayan + tabs.ts", "Ayan, Vero +2", or "New group" when every pane is empty.
 */
export function autoName(labels: readonly string[]): string {
  if (labels.length === 0) return "New group";
  if (labels.length <= 2) return labels.join(" + ");
  return `${labels.slice(0, 2).join(", ")} +${labels.length - 2}`;
}

/** An empty pane, as its pane header and the strip say it (the mockup's "New pane"). */
export const emptyPaneWords = { label: "New pane", spoken: "An empty pane" } as const;
