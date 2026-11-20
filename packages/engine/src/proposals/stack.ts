// Stacked proposals (pr-proposals design 2.5): a stacked child's proposal sits on its lead's
// proposal. Its base on the remote is the lower proposal's `polvo/*` branch, it publishes only once
// the lower one is open with all its commits out, and its CI guard and numbers are measured from
// the lower one's pinned commit. Pure helpers: the service does the reads and writes.
//
// "All its commits out" (review M1): a lower proposal whose pull request is open but has new
// commits waiting for the owner (`tipSha` ≠ `pushedSha`) is not ready. An upper branch cut from
// those commits would otherwise carry them to the remote under the upper's approval, while its
// numbers (measured from the lower one's pinned commit) leave them out. It waits until the lower
// one's update went out; then the remote base holds what the numbers were measured from.
import type { Proposal, ProposalState } from "@polvo/db";

/** States of a lower proposal under which an upper one can still go out later. */
export const LOWER_LIVE: readonly ProposalState[] = [
  "proposed",
  "approved",
  "publishing",
  "open",
  "failed",
];

/** States a proposal is in when the one under it no longer lands: it becomes `blocked`. */
export const BLOCKABLE: readonly ProposalState[] = ["proposed", "approved", "failed"];

/** The lower proposal ended without landing: rejected, withdrawn, closed unmerged, or blocked itself. */
export const lowerWontLand = (s: ProposalState): boolean =>
  s === "rejected" || s === "withdrawn" || s === "closed" || s === "blocked";

/**
 * Where a proposal goes out, resolved: `folder` into the folder's base branch, or `stack` on the
 * lower proposal's remote branch. `guardBase` is what the push's CI guard and the numbers are
 * measured from: the folder's base branch, or the lower proposal's pinned commit.
 */
export interface ResolvedBase {
  baseKind: "folder" | "stack";
  parent: Proposal | null;
  baseBranch: string;
  guardBase: string;
}

export function folderBase(baseBranch: string): ResolvedBase {
  return { baseKind: "folder", parent: null, baseBranch, guardBase: baseBranch };
}

/** On `parent`: its remote branch (chosen when it was proposed) and its pinned commit. */
export function stackBase(parent: Proposal, folderBaseBranch: string): ResolvedBase {
  return {
    baseKind: "stack",
    parent,
    // A lower proposal always has a remote name; the folder base is only a guard against a row
    // written before that rule.
    baseBranch: parent.remoteBranch ?? folderBaseBranch,
    guardBase: parent.tipSha,
  };
}

/** The base a proposal publishes with, from its row and its lower one's row as they are now. */
export function baseOfRow(row: Proposal, parent: Proposal | null): ResolvedBase {
  if (row.baseKind === "stack" && parent)
    return {
      baseKind: "stack",
      parent,
      baseBranch: parent.remoteBranch ?? row.baseBranch,
      guardBase: parent.tipSha,
    };
  return folderBase(row.baseBranch);
}

/**
 * Whether `row` may publish now: a folder proposal always, a stacked one once its lower one is open
 * and nothing of the lower one waits to be pushed.
 */
export const parentReady = (row: Proposal, parent: Proposal | null): boolean =>
  row.baseKind !== "stack" ||
  (parent !== null && parent.state === "open" && parent.pushedSha === parent.tipSha);

/** The lower one is open but has new commits not pushed yet: the upper waits for them. */
export const lowerUnpushed = (parent: Proposal | null): boolean =>
  parent !== null && parent.state === "open" && parent.pushedSha !== parent.tipSha;

/**
 * The rows bottom-up: every proposal after the one it sits on, siblings oldest first. Rows whose
 * lower proposal is not in `rows` count as bottoms.
 */
export function stackOrder<T extends Pick<Proposal, "id" | "parentId" | "createdAt">>(
  rows: T[],
): T[] {
  const ids = new Set(rows.map((r) => r.id));
  const above = new Map<string, T[]>();
  const bottoms: T[] = [];
  const byAge = (a: T, b: T) =>
    a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const r of rows) {
    if (r.parentId && ids.has(r.parentId) && r.parentId !== r.id) {
      const list = above.get(r.parentId) ?? [];
      list.push(r);
      above.set(r.parentId, list);
    } else bottoms.push(r);
  }
  const out: T[] = [];
  const seen = new Set<string>();
  const walk = (r: T) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push(r);
    for (const up of (above.get(r.id) ?? []).sort(byAge)) walk(up);
  };
  for (const b of bottoms.sort(byAge)) walk(b);
  // A cycle (never written by the engine) still lists every row once.
  for (const r of rows) walk(r);
  return out;
}

/**
 * The chain from the bottom of `id`'s stack up to `id`: what "Approve stack" approves, in that
 * order. `byId` holds the rows to look the lower ones up in.
 */
export function chainTo(byId: ReadonlyMap<string, Proposal>, id: string): Proposal[] {
  const out: Proposal[] = [];
  const seen = new Set<string>();
  let at = byId.get(id) ?? null;
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    out.unshift(at);
    at = at.parentId ? (byId.get(at.parentId) ?? null) : null;
  }
  return out;
}
