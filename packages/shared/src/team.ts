import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * The delegation hierarchy: a directed edge says `fromAgentId` may delegate work to `toAgentId`.
 * Delegation goes through the host (an MCP tool), which enforces these edges and limits the
 * child to the grants it shares with its parent (architecture section 8).
 *
 * The screen calls an edge "X can ask Y" and never says edge, node or graph.
 */

/**
 * How many hand-offs in a row the engine allows, counted from the owner's chat (DEL-6: a child
 * deeper than 3 is refused). A chain of lines longer than this could never be used to the end, so
 * the team screen refuses it up front.
 */
export const DELEGATION_MAX_DEPTH = 3;

export const delegationEdgeSchema = z.object({
  id: z.uuid(),
  fromAgentId: z.uuid(),
  toAgentId: z.uuid(),
  createdAt: isoDate,
  /**
   * The helper is working right now on something the asking agent handed over along this line
   * (a child run that has not ended). Such a line cannot be removed until it ends. Provisional:
   * the real API derives it from `runs.parent_run_id` and the sessions' agents.
   */
  inUse: z.boolean().optional(),
});
export type DelegationEdgeDto = z.infer<typeof delegationEdgeSchema>;

export const delegationEdgeInput = z
  .object({ fromAgentId: z.uuid(), toAgentId: z.uuid() })
  .refine((v) => v.fromAgentId !== v.toAgentId, { message: "An agent cannot delegate to itself" });
export type DelegationEdgeInput = z.infer<typeof delegationEdgeInput>;

/**
 * `PUT /team/edges`: replace the whole set (architecture 12.2). Lines already present keep their
 * id. A set with a loop or a chain longer than `DELEGATION_MAX_DEPTH` is refused with
 * `validation_error` and `details: DelegationRefusal`; removing a line in use is refused with
 * `conflict` and the same details.
 */
export const delegationSetInput = z.object({
  lines: z
    .array(z.object({ fromAgentId: z.uuid(), toAgentId: z.uuid() }))
    .max(500)
    .refine((ls) => ls.every((l) => l.fromAgentId !== l.toAgentId), {
      message: "An agent cannot delegate to itself",
    }),
});
export type DelegationSetInput = z.infer<typeof delegationSetInput>;

/**
 * `GET /team/suggested`: the bundled catalog's team shape, limited to the lines whose two agents
 * are in this space (`catalog.teamFor(installedKeys)` in `@polvo/bundles`). Empty when fewer
 * than two bundled agents are present.
 */
export const teamSuggestionSchema = z.object({
  lines: z.array(
    z.object({
      fromAgentId: z.uuid(),
      toAgentId: z.uuid(),
      /** One sentence from the catalog: "The main agent asks the researcher to look something up or check a fact." */
      why: z.string(),
    }),
  ),
});
export type TeamSuggestion = z.infer<typeof teamSuggestionSchema>;

/** A line as the rules see it. */
export interface DelegationLine {
  fromAgentId: string;
  toAgentId: string;
}

/**
 * Why a line or a set was refused. `path` is the agents involved, in order: for a loop it starts
 * and ends with the same agent; for a long chain it is the whole chain; for `in_use` it is the
 * asking agent then the helper.
 */
export const delegationRefusalSchema = z.object({
  reason: z.enum(["self", "loop", "too_long", "in_use"]),
  path: z.array(z.uuid()),
});
export type DelegationRefusal = z.infer<typeof delegationRefusalSchema>;

// ---- rules, shared by the API and the screen so both refuse the same things ----------------

const key = (l: DelegationLine) => `${l.fromAgentId}>${l.toAgentId}`;

function outMap(lines: readonly DelegationLine[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of lines) out.set(l.fromAgentId, [...(out.get(l.fromAgentId) ?? []), l.toAgentId]);
  return out;
}

/** A route along the lines from `from` to `to` (both included), or null. Breadth first: shortest. */
export function delegationPath(
  lines: readonly DelegationLine[],
  from: string,
  to: string,
): string[] | null {
  const out = outMap(lines);
  const prev = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length > 0) {
    const at = queue.shift()!;
    if (at === to) {
      const path: string[] = [];
      for (let p: string | null = at; p !== null; p = prev.get(p) ?? null) path.unshift(p);
      return path;
    }
    for (const next of out.get(at) ?? []) {
      if (!prev.has(next)) {
        prev.set(next, at);
        queue.push(next);
      }
    }
  }
  return null;
}

/** The longest chain of lines that ends at `id` (agents in order, `id` last). Assumes no loop. */
function longestInto(
  lines: readonly DelegationLine[],
  id: string,
  seen = new Set<string>(),
): string[] {
  let best: string[] = [id];
  if (seen.has(id)) return best;
  seen.add(id);
  for (const l of lines) {
    if (l.toAgentId !== id) continue;
    const before = longestInto(lines, l.fromAgentId, seen);
    if (before.length + 1 > best.length) best = [...before, id];
  }
  seen.delete(id);
  return best;
}

/** The longest chain of lines that starts at `id` (agents in order, `id` first). Assumes no loop. */
function longestFrom(
  lines: readonly DelegationLine[],
  id: string,
  seen = new Set<string>(),
): string[] {
  let best: string[] = [id];
  if (seen.has(id)) return best;
  seen.add(id);
  for (const l of lines) {
    if (l.fromAgentId !== id) continue;
    const after = longestFrom(lines, l.toAgentId, seen);
    if (after.length + 1 > best.length) best = [id, ...after];
  }
  seen.delete(id);
  return best;
}

/**
 * May `line` be added to `lines`? Null when it may, else why not. Checked in the engine's order:
 * itself, then a loop, then the chain length. A line that already exists is fine (nothing to add).
 */
export function checkDelegationLine(
  lines: readonly DelegationLine[],
  line: DelegationLine,
  maxDepth = DELEGATION_MAX_DEPTH,
): DelegationRefusal | null {
  if (line.fromAgentId === line.toAgentId)
    return { reason: "self", path: [line.fromAgentId, line.toAgentId] };
  if (lines.some((l) => key(l) === key(line))) return null;
  const back = delegationPath(lines, line.toAgentId, line.fromAgentId);
  if (back) return { reason: "loop", path: [line.fromAgentId, ...back] };
  const chain = [...longestInto(lines, line.fromAgentId), ...longestFrom(lines, line.toAgentId)];
  if (chain.length - 1 > maxDepth) return { reason: "too_long", path: chain };
  return null;
}

/** The first problem in a whole set, or null. Lines are tried in order, as if added one by one. */
export function checkDelegationSet(
  lines: readonly DelegationLine[],
  maxDepth = DELEGATION_MAX_DEPTH,
): DelegationRefusal | null {
  const kept: DelegationLine[] = [];
  for (const l of lines) {
    const refusal = checkDelegationLine(kept, l, maxDepth);
    if (refusal) return refusal;
    if (!kept.some((k) => key(k) === key(l))) kept.push(l);
  }
  return null;
}
