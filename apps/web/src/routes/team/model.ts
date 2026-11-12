/**
 * The team as the screen sees it: who is in it, who can ask whom, in which order to draw them,
 * and the sentences that say so. Pure, so the picture, the list and the sheet agree, and so it
 * can be tested without a browser.
 */
import {
  checkDelegationLine,
  DELEGATION_MAX_DEPTH,
  type DelegationLine,
  type DelegationRefusal,
} from "@polvo/shared";

import type { Agent, DelegationEdge, OfficeAgentDto, OfficeDto } from "../../api";
import { agentSeed } from "../../lib/agents";

export interface Member {
  id: string;
  name: string;
  seed: string;
  job: string;
  /** Not in the owner's chats: only other agents talk to it. */
  helperOnly: boolean;
}

export interface Team {
  members: Member[];
  byId: Map<string, Member>;
  lines: DelegationEdge[];
  /** Rows to draw, top to bottom: those nobody asks first, each helper below everyone who asks it. */
  tiers: Member[][];
  helpersOf: (id: string) => Member[];
  askersOf: (id: string) => Member[];
  /** The line is being used right now (a helper is working for the agent that asked). */
  inUse: (fromId: string, toId: string) => boolean;
  /** Everyone this agent is working for right now, you first; empty when it is not. */
  workingFor: (id: string) => Asker[];
  /** How many runs of this agent go at once, and wait. Known only on the office. */
  runsOf: (id: string) => Runs | undefined;
  has: (fromId: string, toId: string) => boolean;
}

/** Someone an agent is working for: you, or another agent that handed it work. */
export type Asker =
  { kind: "owner"; id: null; name: string } | { kind: "agent"; id: string; name: string };

export interface Runs {
  /** Runs in a slot now. */
  running: number;
  /** Runs queued for a slot. */
  waiting: number;
}

const lineKey = (from: string, to: string) => `${from}>${to}`;

/**
 * `office`: who is running right now (`GET /api/office`). A line is in use when its edge says so
 * or when its helper runs for the agent at its top; an agent works for everyone the office
 * names, plus the agents on its lines in use. A run in a child chat thus lights its lead's line
 * too, which the edges alone do not know about.
 */
export function buildTeam(
  agents: readonly Agent[],
  edges: readonly DelegationEdge[],
  office?: OfficeDto,
): Team {
  const members: Member[] = agents.map((a) => ({
    id: a.id,
    name: a.name,
    seed: agentSeed(a),
    job: a.job,
    helperOnly: !a.directChat,
  }));
  const byId = new Map(members.map((m) => [m.id, m]));
  const now = office ? new Map(office.agents.map((a) => [a.agentId, a])) : null;
  // A line is in use while its helper runs for the agent at its top.
  const servedBy = (from: string, to: string) => {
    const a = now?.get(to);
    return (
      !!a && a.running > 0 && a.workingFor.some((w) => w.kind === "agent" && w.agentId === from)
    );
  };
  // A line to an agent that is gone (or not loaded yet) draws nothing.
  const lines = edges
    .filter((e) => byId.has(e.fromAgentId) && byId.has(e.toAgentId))
    .map((e) =>
      now && !e.inUse && servedBy(e.fromAgentId, e.toAgentId) ? { ...e, inUse: true } : e,
    );
  const keys = new Set(lines.map((l) => lineKey(l.fromAgentId, l.toAgentId)));
  const busy = new Set(
    lines.filter((l) => l.inUse).map((l) => lineKey(l.fromAgentId, l.toAgentId)),
  );
  const order = new Map(members.map((m, i) => [m.id, i]));
  const byOrder = (a: Member, b: Member) => order.get(a.id)! - order.get(b.id)!;

  const helpersOf = (id: string) =>
    lines
      .filter((l) => l.fromAgentId === id)
      .map((l) => byId.get(l.toAgentId)!)
      .sort(byOrder);
  const askersOf = (id: string) =>
    lines
      .filter((l) => l.toAgentId === id)
      .map((l) => byId.get(l.fromAgentId)!)
      .sort(byOrder);

  return {
    members,
    byId,
    lines,
    tiers: arrange(members, lines),
    helpersOf,
    askersOf,
    inUse: (from, to) => busy.has(lineKey(from, to)),
    workingFor: (id) => {
      const named = askersFromOffice(now?.get(id), byId);
      // The lines in use add every agent that handed this one work, in the members' order.
      const onLines = lines
        .filter((x) => x.inUse && x.toAgentId === id)
        .map((x) => byId.get(x.fromAgentId)!)
        .sort(byOrder)
        .filter((m) => !named.some((a) => a.id === m.id))
        .map((m) => ({ kind: "agent" as const, id: m.id, name: m.name }));
      return [...named, ...onLines];
    },
    runsOf: (id) => {
      if (!now) return undefined;
      const a = now.get(id);
      return { running: a?.running ?? 0, waiting: a?.waiting ?? 0 };
    },
    has: (from, to) => keys.has(lineKey(from, to)),
  };
}

/**
 * Who a running agent works for, as the office says: you first, then the agents, each once. An
 * agent that is gone keeps the name the office gave it. Nothing while it only waits.
 */
function askersFromOffice(a: OfficeAgentDto | undefined, byId: Map<string, Member>): Asker[] {
  if (!a || a.running === 0) return [];
  const seen = new Set<string>();
  const out: Asker[] = [];
  if (a.workingFor.some((w) => w.kind === "owner"))
    out.push({ kind: "owner", id: null, name: "you" });
  for (const w of a.workingFor) {
    if (w.kind !== "agent" || !w.agentId || seen.has(w.agentId)) continue;
    seen.add(w.agentId);
    out.push({ kind: "agent", id: w.agentId, name: byId.get(w.agentId)?.name ?? w.name });
  }
  return out;
}

/**
 * Tiers by the longest chain of askers above each agent, then ordered so lines cross as little
 * as they can (each agent drifts towards the middle of the ones it is joined to). Same input,
 * same picture: nothing depends on time or randomness.
 */
export function arrange(members: readonly Member[], lines: readonly DelegationLine[]): Member[][] {
  const askers = new Map<string, string[]>();
  const helpers = new Map<string, string[]>();
  for (const l of lines) {
    askers.set(l.toAgentId, [...(askers.get(l.toAgentId) ?? []), l.fromAgentId]);
    helpers.set(l.fromAgentId, [...(helpers.get(l.fromAgentId) ?? []), l.toAgentId]);
  }
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // a loop in old data: draw it, do not hang
    visiting.add(id);
    const d = Math.max(-1, ...(askers.get(id) ?? []).map(depthOf)) + 1;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  const tiers: Member[][] = [];
  for (const m of members) (tiers[depthOf(m.id)] ??= []).push(m);
  const rows = tiers.filter((t) => t !== undefined);

  // Agents with helpers lead the top row, so the busiest families sit in the middle of the eye.
  rows[0]?.sort((a, b) => (helpers.get(b.id)?.length ?? 0) - (helpers.get(a.id)?.length ?? 0));

  const pos = new Map<string, number>();
  const place = (row: Member[]) =>
    row.forEach((m, i) => pos.set(m.id, row.length === 1 ? 0.5 : i / (row.length - 1)));
  rows.forEach(place);
  const centre = (ids: string[] | undefined, fallback: number) => {
    const xs = (ids ?? []).map((id) => pos.get(id)).filter((x): x is number => x !== undefined);
    return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : fallback;
  };
  const sortBy = (row: Member[], neighbours: Map<string, string[]>) => {
    const keyed = row.map((m, i) => ({ m, k: centre(neighbours.get(m.id), pos.get(m.id) ?? i) }));
    keyed.sort((a, b) => a.k - b.k);
    row.splice(0, row.length, ...keyed.map((x) => x.m));
    place(row);
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < rows.length; i++) sortBy(rows[i]!, askers);
    for (let i = rows.length - 2; i >= 0; i--) sortBy(rows[i]!, helpers);
  }
  return rows;
}

// ---- words -------------------------------------------------------------------------------------

/** "Noor", "Noor and Scout", "Noor, Scout and Bram". */
export function names(list: readonly { name: string }[]): string {
  const n = list.map((m) => m.name);
  if (n.length <= 1) return n[0] ?? "";
  return `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

/** "Juno can ask Noor and Scout for help." */
export function canAskSentence(team: Team, m: Member): string {
  const h = team.helpersOf(m.id);
  return h.length
    ? `${m.name} can ask ${names(h)} for help.`
    : `${m.name} doesn't ask anyone for help yet.`;
}

/** "Juno and Quill can ask Scout." */
export function askedBySentence(team: Team, m: Member): string {
  const a = team.askersOf(m.id);
  if (a.length) return `${names(a)} can ask ${m.name}.`;
  return m.helperOnly
    ? `Nobody can ask ${m.name} yet, and it isn't in your chats, so it has nothing to do.`
    : `No other agent asks ${m.name}. You talk to it in your chats.`;
}

/**
 * What an agent is doing right now, when the app knows: from its chat and from whether it can
 * work at all. `state` is what its avatar draws (a face, a pose and a glyph).
 */
export interface Live {
  state: "idle" | "working" | "needs-you" | "failed" | "sleeping";
  /** The same in words, as the agent's profile says it: "Needs your OK". */
  line: string;
}
/** Looks an agent's live state up by id; undefined while nothing is known about it. */
export type LiveOf = (id: string) => Live | undefined;

/** The one quiet word under an agent's name, and the state its avatar shows. */
export interface MemberNow {
  state: Live["state"];
  /** Short enough to sit under a name: "for Juno", "Needs you", "helper only". */
  word: string | null;
  /** How the word is printed: sky for work in motion, lime for your turn, flame for a failure. */
  tone: "working" | "needs-you" | "failed" | "quiet";
  /** A full sentence for screen readers, or null when there is nothing to add. */
  sentence: string | null;
}

/**
 * The word under a name for who an agent works for: "for Polvo", "for Polvo, Juno",
 * "for Polvo, Juno +2", "for you, Polvo". Null when it works for you alone (the word is then
 * "Working") or for nobody.
 */
export function forWord(askers: readonly Asker[]): string | null {
  if (askers.length === 0 || (askers.length === 1 && askers[0]!.kind === "owner")) return null;
  const n = askers.map((a) => a.name);
  return n.length <= 2 ? `for ${n.join(", ")}` : `for ${n[0]}, ${n[1]} +${n.length - 2}`;
}

/** "Working for Polvo and Juno", for a row; null when it works for nobody. */
export function forLine(askers: readonly Asker[]): string | null {
  return askers.length ? `Working for ${names(askers)}` : null;
}

/** "Working for Polvo and Juno right now.", "Working for you right now." */
export function forSentence(askers: readonly Asker[]): string {
  return `${forLine(askers) ?? "Working"} right now.`;
}

/** "1 run waits for a free place.", "2 more wait for a free place." */
function waitingSentence(waiting: number, running: boolean): string {
  const what = running ? `${waiting} more` : `${waiting} ${waiting === 1 ? "run" : "runs"}`;
  return `${what} ${waiting === 1 ? "waits" : "wait"} for a free place.`;
}

/** Runs going or waiting, when they decide what to show; null to let the agent's own state say. */
function runsNow(team: Team, m: Member, live?: Live): MemberNow | null {
  const busy = team.workingFor(m.id);
  const runs = team.runsOf(m.id);
  const running = busy.length > 0 || (runs?.running ?? 0) > 0;
  const waits = runs && runs.waiting > 0 ? ` ${waitingSentence(runs.waiting, running)}` : "";
  const yourTurn = live?.state === "needs-you" || live?.state === "failed";
  if (running && (busy.some((a) => a.kind === "agent") || !yourTurn))
    return {
      state: "working",
      word: forWord(busy) ?? "Working",
      tone: "working",
      sentence: `${forSentence(busy)}${waits}`,
    };
  if (waits && !running && !yourTurn && live?.state !== "sleeping")
    return { state: "idle", word: "Waiting", tone: "quiet", sentence: waits.trim() };
  return null;
}

/**
 * What to show for one agent. A hand-off in progress comes first (the picture is about who asks
 * whom), then the agent's own state, then "helper only". On the office, runs for you alone say
 * "Working" unless the agent needs you or failed, and runs that only wait say "Waiting".
 */
export function memberNow(team: Team, m: Member, live?: Live): MemberNow {
  const quiet = m.helperOnly ? "helper only" : null;
  const runs = runsNow(team, m, live);
  if (runs) return runs;
  switch (live?.state) {
    case "working":
      return { state: "working", word: "Working", tone: "working", sentence: "Working right now." };
    case "needs-you":
      return {
        state: "needs-you",
        word: "Needs you",
        tone: "needs-you",
        sentence: `${live.line}.`,
      };
    case "failed":
      return {
        state: "failed",
        word: live.line.length <= 14 ? live.line : "Didn't finish",
        tone: "failed",
        sentence: `${live.line}.`,
      };
    case "sleeping":
      return { state: "sleeping", word: "Paused", tone: "quiet", sentence: "Paused." };
    default:
      return { state: "idle", word: quiet, tone: "quiet", sentence: null };
  }
}

/** One line per agent: what the picture shows, for screen readers and the list. */
export function summary(team: Team, m: Member, live?: Live): string {
  const now = memberNow(team, m, live);
  const parts = [canAskSentence(team, m), askedBySentence(team, m)];
  if (m.helperOnly) parts.push("Not in your chats.");
  if (now.sentence) parts.push(now.sentence);
  return parts.join(" ");
}

/** Why a line cannot be drawn, in a short phrase for a row, and in full for a message. */
export interface RefusalWords {
  short: string;
  full: string;
}

export function refusalWords(
  refusal: DelegationRefusal,
  nameOf: (id: string) => string,
): RefusalWords {
  const n = refusal.path.map(nameOf);
  switch (refusal.reason) {
    case "self":
      return { short: "Can't ask itself", full: "An agent can't ask itself for help." };
    case "loop": {
      // path: from, to, …, from
      const from = n[0]!;
      const to = n[1]!;
      const between = n.slice(2, -1);
      return {
        short: "Would make a circle",
        full: between.length
          ? `${to} can already pass work to ${from} through ${names(between.map((name) => ({ name })))}. That would let them pass work in a circle.`
          : `${to} can already ask ${from}. That would let them pass work in a circle.`,
      };
    }
    case "too_long":
      return {
        short: "Chain would be too long",
        full: `That would make a chain of ${n.length - 1} hand-offs: ${n.join(" → ")}. Work can be handed on at most ${DELEGATION_MAX_DEPTH} times in a row, so the last one could never be asked.`,
      };
    case "in_use":
      return {
        short: "Working on it now",
        full: `${n[1]} is working on something ${n[0]} handed over. You can change this once it's done.`,
      };
  }
}

/** Why `from` may not ask `to` with these lines, or null when it may. */
export function whyNot(team: Team, from: string, to: string): RefusalWords | null {
  const refusal = checkDelegationLine(team.lines, { fromAgentId: from, toAgentId: to });
  return refusal ? refusalWords(refusal, (id) => team.byId.get(id)?.name ?? "an agent") : null;
}

/** The set as plain lines, for `PUT /team/edges`. */
export const asLines = (lines: readonly DelegationLine[]): DelegationLine[] =>
  lines.map(({ fromAgentId, toAgentId }) => ({ fromAgentId, toAgentId }));
