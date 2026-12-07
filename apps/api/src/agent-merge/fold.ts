// An agent merge's moves (#242, #260): what points at the merged agent B points at the kept agent
// A instead (its skills, team lines, routine steps and the main-agent role), then B is retired; and
// the reverse, for undo. Instructions and memory are the merge's own business, not this file's.
//
// `planFold` reads, before anything changes, everything the moves will change and undo will need:
// the `FoldRecord`. The merge stores it in its snapshot before the first change. `foldAgent` and
// `unfoldAgent` then follow the record step by step; each step is safe to run again, so a call
// that stopped half way is repeated and ends in the same state.
import { inAgentsTx, isUniqueViolation } from "@polvo/db";
import type { AgentOps } from "@polvo/db";
import type { AgentSteps } from "@polvo/automations";
import type { SpaceRef } from "@polvo/kernel";
import { checkDelegationLine } from "@polvo/shared";

import type { ApiDeps } from "../deps.js";
import { conflict, invalid, notFound } from "../http/errors.js";
import type { Market } from "../market/service.js";
import { liveEdges, rehashAgent } from "../market/service.js";
import { retireAgent } from "./retire.js";

/** A team line: the first agent hands work to the second. */
export interface FoldLine {
  fromAgentId: string;
  toAgentId: string;
}

/**
 * What a fold changes and its undo gives back. Plain JSON, ids only: no instructions, no memory,
 * no names. Written by `planFold` before anything changes.
 */
export interface FoldRecord {
  /** A: the agent kept. */
  keepAgentId: string;
  /** B: the agent merged into A, and retired. */
  fromAgentId: string;
  /** A's skills before, in order. */
  keepSkillIds: string[];
  /** B's skills, logins and folders before. */
  from: { skillIds: string[]; credentialIds: string[]; defaultWorkspaceId: string | null; extraWorkspaceIds: string[] };
  /** B's team lines before, from it and to it. */
  fromLines: FoldLine[];
  /** The lines drawn for A in their place. */
  addedLines: FoldLine[];
  /** The routine steps that ask B by id. */
  steps: AgentSteps;
  /** When B is the main agent: A becomes it. `keepCouldLead`: A's Can lead before. */
  mainAgent: { agentId: string; keepCouldLead: boolean } | null;
  /** B's chats the retire archives. */
  chatIds: string[];
}

export interface FoldDeps {
  deps: Pick<ApiDeps, "kernel" | "automations">;
  /** `makeMain`: how `POST /api/agents/:id/main` makes an agent the main agent. */
  market: Pick<Market, "makeMain">;
}

const lineKey = (l: FoldLine): string => `${l.fromAgentId}>${l.toAgentId}`;

/** B's line as A's: the end that was B is A. */
const asKeep = (l: FoldLine, r: { keepAgentId: string; fromAgentId: string }): FoldLine => ({
  fromAgentId: l.fromAgentId === r.fromAgentId ? r.keepAgentId : l.fromAgentId,
  toAgentId: l.toAgentId === r.fromAgentId ? r.keepAgentId : l.toAgentId,
});

/**
 * Draws each line in turn that is not there yet and that the delegation rule allows against the
 * lines there now (`PUT /team/edges`, `drawLeadLines`): one that would make a loop or too long a
 * chain, or join an agent to itself, is left out, never forced in. `current` is updated. Answers
 * the lines drawn. Under `lockDelegationLines`.
 */
function linesToDraw(current: FoldLine[], lines: FoldLine[]): FoldLine[] {
  const drawn: FoldLine[] = [];
  for (const line of lines) {
    if (line.fromAgentId === line.toAgentId) continue;
    if (current.some((x) => lineKey(x) === lineKey(line))) continue;
    if (checkDelegationLine(current, line)) continue;
    current.push(line);
    drawn.push(line);
  }
  return drawn;
}

/** The ids of `ids` that are skills of the space still. */
async function liveSkills(tx: AgentOps, ids: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) if (await tx.getSkill(id)) out.push(id);
  return out;
}

/**
 * What folding B into A will change, read before anything does. Refused, with nothing changed,
 * for the same agent twice, an agent that is not live, or when B is the main agent and A cannot be
 * (direct chat off: `makeMain`'s rule).
 */
export async function planFold(f: FoldDeps, space: SpaceRef, o: { keepAgentId: string; fromAgentId: string }): Promise<FoldRecord> {
  if (o.keepAgentId === o.fromAgentId) throw invalid("An agent cannot be merged into itself.");
  const record = await inAgentsTx(space, async (tx) => {
    const keep = await tx.getAgentWithGrants(o.keepAgentId);
    const from = await tx.getAgentWithGrants(o.fromAgentId);
    if (!keep || keep.agent.deletedAt || !from || from.agent.deletedAt) throw notFound("That agent");
    const main = await tx.getMainAgent();
    const isMain = main?.id === from.agent.id;
    if (isMain && !keep.agent.directChat)
      throw conflict(`${from.agent.name} is the main agent, so ${keep.agent.name} takes its place: turn on direct chat for ${keep.agent.name} first.`, { reason: "no_direct_chat" });
    // B's lines go, and A's are drawn in their place, as `foldAgent` will draw them.
    const edges = await liveEdges(tx);
    const fromLines = edges.filter((e) => e.fromAgentId === from.agent.id || e.toAgentId === from.agent.id);
    const rest = edges.filter((e) => e.fromAgentId !== from.agent.id && e.toAgentId !== from.agent.id);
    const addedLines = linesToDraw(rest, fromLines.map((l) => asKeep(l, o)));
    return {
      keepAgentId: keep.agent.id,
      fromAgentId: from.agent.id,
      keepSkillIds: keep.skillIds,
      from: {
        skillIds: from.skillIds,
        credentialIds: from.credentialIds,
        defaultWorkspaceId: from.agent.defaultWorkspaceId,
        extraWorkspaceIds: from.extraWorkspaceIds,
      },
      fromLines,
      addedLines,
      steps: [],
      mainAgent: isMain ? { agentId: from.agent.id, keepCouldLead: keep.agent.canLead } : null,
      chatIds: await tx.liveThreadIds(from.agent.id),
    } satisfies FoldRecord;
  });
  return { ...record, steps: await f.deps.automations.agentSteps(space, o.fromAgentId) };
}

/** Fold step 1: A's skills become both agents' (A's first, in order). */
async function foldSkills(_f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    const have = (await tx.listAgentSkills(r.keepAgentId)).map((s) => s.id);
    const add = (await liveSkills(tx, r.from.skillIds)).filter((id) => !have.includes(id));
    if (add.length > 0) await tx.setAgentSkills(r.keepAgentId, [...have, ...add]);
    await rehashAgent(tx, r.keepAgentId);
  });
}

/** Fold step 2: B's lines go; the record's lines are drawn for A, where the rule still allows. */
async function foldLines(_f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    await tx.lockDelegationLines();
    for (const l of r.fromLines) await tx.removeDelegationEdge(l.fromAgentId, l.toAgentId);
    for (const l of linesToDraw(await liveEdges(tx), r.addedLines)) await tx.addDelegationEdge(l.fromAgentId, l.toAgentId);
  });
}

/** Fold step 3: the routine steps that asked B ask A. */
async function foldRoutines(f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  if (r.steps.length === 0) return;
  await f.deps.automations.repointAgent(space, { from: r.fromAgentId, to: r.keepAgentId, only: r.steps });
}

/** Fold step 4: when B was the main agent, A is, as `POST /api/agents/:id/main` makes it. */
async function foldMain(f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  if (r.mainAgent) await f.market.makeMain(space, r.keepAgentId);
}

/** Fold step 5: B is retired, as a delete does. */
async function foldRetire(f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  await inAgentsTx(space, (tx) => retireAgent(tx, f.deps, space, r.fromAgentId));
}

/** The fold's steps, in order. Exported for tests that stop a fold after each one. */
export const FOLD_STEPS = [foldSkills, foldLines, foldRoutines, foldMain, foldRetire] as const;

/** Folds B into A as `planFold` recorded it. Safe to run again with the same record. */
export async function foldAgent(f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<FoldRecord> {
  for (const step of FOLD_STEPS) await step(f, space, r);
  return r;
}

/**
 * Unfold step 1: B is live again with its skills, logins and folders, and its chats. Refused,
 * with nothing changed, when a live agent has B's slug or a chat to un-archive is gone.
 */
async function unfoldAgentRow(_f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    const was = await tx.getAgentWithGrants(r.fromAgentId);
    if (!was) throw notFound("That agent");
    const back = await tx.restoreAgent(r.fromAgentId).catch((err: unknown) => {
      if (isUniqueViolation(err, "agents_slug_live_uq")) throw conflict(`Another agent has taken ${was.agent.name}'s place, so it cannot come back.`, { reason: "slug_taken" });
      throw err;
    });
    if (!back) throw notFound("That agent");
    // A deleted agent's grants stay; one goes only with its skill, login or folder. So the
    // record, less what no longer exists.
    await tx.setAgentSkills(r.fromAgentId, await liveSkills(tx, r.from.skillIds));
    await tx.setAgentCredentials(r.fromAgentId, r.from.credentialIds.filter((id) => was.credentialIds.includes(id)));
    const def = r.from.defaultWorkspaceId === was.agent.defaultWorkspaceId ? r.from.defaultWorkspaceId : was.agent.defaultWorkspaceId;
    await tx.setAgentWorkspaces(r.fromAgentId, r.from.extraWorkspaceIds.filter((id) => was.extraWorkspaceIds.includes(id)), def);
    const missing = await tx.unarchiveThreads(r.chatIds);
    if (missing.length > 0)
      throw conflict(`A chat of ${was.agent.name}'s was deleted after the merge, so it cannot come back as it was.`, { reason: "chat_gone" });
  });
}

/** Unfold step 2: the main agent is B again, and A's Can lead as it was. */
async function unfoldMain(_f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  const main = r.mainAgent;
  if (!main) return;
  await inAgentsTx(space, async (tx) => {
    const b = await tx.getAgent(main.agentId);
    if (!b || b.deletedAt) return;
    await tx.setMainAgent(b.id);
    const a = await tx.getAgent(r.keepAgentId);
    if (a && a.canLead !== main.keepCouldLead) await tx.updateAgent(a.id, { canLead: main.keepCouldLead });
  });
}

/** Unfold step 3: the recorded steps that still ask A ask B again. */
async function unfoldRoutines(f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  if (r.steps.length === 0) return;
  await f.deps.automations.repointAgent(space, { from: r.keepAgentId, to: r.fromAgentId, only: r.steps });
}

/** Unfold step 4: the lines drawn for A go; B's are drawn again, where the rule allows. */
async function unfoldLines(_f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    await tx.lockDelegationLines();
    for (const l of r.addedLines) await tx.removeDelegationEdge(l.fromAgentId, l.toAgentId);
    const live = await tx.agentNames();
    const lines = r.fromLines.filter((l) => live.has(l.fromAgentId) && live.has(l.toAgentId));
    for (const l of linesToDraw(await liveEdges(tx), lines)) await tx.addDelegationEdge(l.fromAgentId, l.toAgentId);
  });
}

/** Unfold step 5: A's skills as they were, less any deleted since. */
async function unfoldSkills(_f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    await tx.setAgentSkills(r.keepAgentId, await liveSkills(tx, r.keepSkillIds));
    await rehashAgent(tx, r.keepAgentId);
  });
}

/** The unfold's steps, in order. Exported for tests that stop an unfold after each one. */
export const UNFOLD_STEPS = [unfoldAgentRow, unfoldMain, unfoldRoutines, unfoldLines, unfoldSkills] as const;

/** Puts back what `foldAgent` changed, from its record. Safe to run again. */
export async function unfoldAgent(f: FoldDeps, space: SpaceRef, r: FoldRecord): Promise<void> {
  for (const step of UNFOLD_STEPS) await step(f, space, r);
}
