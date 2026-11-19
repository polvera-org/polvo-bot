/*
 * The team chart in the first fold's Overview, without the drawing: where everything goes in a
 * pane of a given size, and each agent as one sentence. Pure, so it can be tested without a
 * browser, and so the chart and its list say the same.
 */
import type { CastId } from "./cast";
import { OFFICE, type FolderId, type ReachId } from "./content";
import { officeTiers, type OfficeAgentView, type OfficeView } from "./script";

/* ------------------------------------------------------------------ */
/* Layout: where everything is, from the pane's width and height       */
/* ------------------------------------------------------------------ */

export interface ChartSpot {
  who: CastId;
  /** The middle of the agent, and the top of its octopus. */
  x: number;
  y: number;
  /** The octopus, in pixels. */
  size: number;
  /** Room for the octopus, its name and one status word. */
  width: number;
  height: number;
  /** The one agent on top, drawn large: the one you talk to first. */
  lead: boolean;
  /** The point under it that every line to a helper leaves from. */
  out: number;
}

export interface ChartLayout {
  width: number;
  /** What the chart needs. Never more than the pane's height, down to CHART_MIN. */
  height: number;
  /** Under CHART_WIDE: smaller octopuses and smaller type. */
  compact: boolean;
  /** The middle of the chart: you sit on it. */
  cx: number;
  /** The ink disc that is you, in pixels, and where it starts. */
  you: number;
  top: number;
  /** Where your dotted line starts, under the word "You". */
  lineTop: number;
  spots: Record<CastId, ChartSpot>;
}

/** At this pane width and up, the full-size chart; under it, the compact one. */
export const CHART_WIDE = 560;
/** The smallest pane the chart still fits in without being cut: narrower or shorter is clipped. */
export const CHART_MIN = { width: 200, wide: 460, compact: 400 } as const;

/** Clear room above and below the chart. */
const PAD = 12;
/** The word "You", and the status word under a name: one line each, with its gap. */
const YOU_WORD = 20;
const TAG = 22;
/** Under an agent's words, before its lines leave. */
const FOOT = 8;
/** How far the lines and the octopuses may shrink to fit a short pane. Lines give way first. */
const MIN_DROP = 0.55;
const MIN_SIZE = 0.3;

/** A coordinate as it is written into a path: one decimal. */
export const px = (n: number) => Math.round(n * 10) / 10;

/** A soft S from a point down to a point: the same curve the app's team picture draws. */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(28, (y2 - y1) / 2);
  return `M ${px(x1)} ${px(y1)} C ${px(x1)} ${px(y1 + bend)}, ${px(x2)} ${px(y2 - bend)}, ${px(x2)} ${px(y2)}`;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** The agents in rows: the lead, then whoever it asks, then their helpers. */
export function chartRows(view: Pick<OfficeView, "agents" | "lines">): CastId[][] {
  const tiers = officeTiers(view.lines);
  const rows: CastId[][] = [];
  for (const agent of view.agents) (rows[(tiers.get(agent.who) ?? 1) - 1] ??= []).push(agent.who);
  return rows.filter(Boolean);
}

/**
 * Where everything in the chart goes, for a pane of a given size. You on top, the lead under
 * you, each helper below whoever asks it, in the middle under them.
 *
 * It is laid out from the pane's width and its height, and never the other way round: the pane's
 * size does not depend on what is drawn in it. In a short pane the lines get shorter first, then
 * the octopuses smaller; the words keep their size. Room for a status word is always kept, so
 * nothing moves when a state changes; only the point an agent's own lines leave from sits closer
 * to its name while it has no word.
 */
export function chartLayout(
  view: Pick<OfficeView, "agents" | "lines">,
  pane: { width: number; height: number },
  hasWord: (who: CastId) => boolean = () => true,
): ChartLayout {
  const width = Math.max(CHART_MIN.width, pane.width);
  const compact = width < CHART_WIDE;
  const rows = chartRows(view);
  const soloLead = rows[0]?.length === 1;
  const full = compact
    ? { you: 36, lead: 100, avatar: 54, owner: 34, drop: 66 }
    : { you: 44, lead: 132, avatar: 80, owner: 46, drop: 84 };
  const nameLine = (lead: boolean) => (lead ? 25 : compact ? 18.5 : 19.5);
  const words = (lead: boolean, word = true) => 2 + nameLine(lead) + (word ? TAG : 0) + FOOT;
  const slotOf = (row: readonly CastId[]) => Math.min(196, width / row.length);
  /* an octopus is never wider than its place in the row */
  const fullSize = (row: readonly CastId[], lead: boolean) =>
    lead ? Math.min(full.lead, width - 24) : Math.min(full.avatar, slotOf(row) - 12);

  /* what keeps its size, and what can give: the lines, then the octopuses */
  const fixed =
    2 * PAD +
    full.you +
    YOU_WORD +
    4 +
    rows.reduce((sum, _, i) => sum + words(i === 0 && soloLead), 0);
  const sizes = rows.reduce((sum, row, i) => sum + fullSize(row, i === 0 && soloLead), 0);
  const drops = full.owner + full.drop * (rows.length - 1);
  const room = pane.height - fixed;
  const drop = clamp((room - sizes) / drops, MIN_DROP, 1);
  const size = clamp((room - drops * drop) / sizes, MIN_SIZE, 1);

  const cx = width / 2;
  const lineTop = PAD + full.you + YOU_WORD;
  const spots = {} as Record<CastId, ChartSpot>;
  let y = lineTop + full.owner * drop + 4;
  rows.forEach((row, i) => {
    const lead = i === 0 && soloLead;
    const slot = lead ? Math.min(width, full.lead + 80) : slotOf(row);
    const s = Math.floor(fullSize(row, lead) * size);
    /* a row sits in the middle under whoever asks it, moved in from the chart's edges */
    const askers = view.lines.filter((l) => row.includes(l.to)).map((l) => spots[l.from]?.x ?? cx);
    const half = (row.length * slot) / 2;
    const mid = clamp(
      askers.length ? askers.reduce((a, b) => a + b, 0) / askers.length : cx,
      half,
      width - half,
    );
    row.forEach((who, n) => {
      spots[who] = {
        who,
        x: mid + (n - (row.length - 1) / 2) * slot,
        y,
        size: s,
        width: slot,
        height: s + words(lead),
        lead,
        out: y + s + words(lead, hasWord(who)),
      };
    });
    y += s + words(lead) + full.drop * drop;
  });
  return {
    width,
    height: y - full.drop * drop + PAD,
    compact,
    cx,
    you: full.you,
    top: PAD,
    lineTop,
    spots,
  };
}

/* ------------------------------------------------------------------ */
/* Words: each thing in the chart as one sentence                      */
/* ------------------------------------------------------------------ */

const w = OFFICE.words;

/** "Pixel", "Pixel and Quill", "Pixel, Quill and Polvo". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${w.and} ${names.at(-1)}`;
}

const folderName = (id: FolderId | null) => OFFICE.folders.find((f) => f.id === id)?.name;

/** Which agents can use anything of one kind (memory, skills, connections). */
export function reachOf(id: ReachId): CastId[] {
  const items = OFFICE.reach.find((r) => r.id === id)!.items;
  return OFFICE.members
    .map((m) => m.who)
    .filter((who) => items.some((item) => (item.reach as readonly CastId[]).includes(who)));
}

/** What an agent is doing, who it answers to, and where it works. */
export function agentSentence(agent: OfficeAgentView, view: OfficeView): string {
  const nameOf = (who: CastId) => view.agents.find((a) => a.who === who)?.name ?? who;
  const folder = folderName(agent.folder);
  const parts = [`${agent.name}, ${agent.role.toLowerCase()}.`];
  if (agent.state === "working" && agent.forWhom) {
    const where = folder ? `${w.workingIn} ${folder}` : w.working;
    parts.push(`${where} ${w.for} ${nameOf(agent.forWhom)}: ${agent.line}.`);
  } else if (agent.state === "needs") parts.push(`${w.needsOkCap}: ${agent.line}.`);
  else if (agent.state === "failed") parts.push(`${w.failed}.`);
  else if (agent.state === "paused") parts.push(`${w.paused}.`);
  else parts.push(/[.…]$/.test(agent.line) ? agent.line : `${agent.line}.`);

  const askers = view.lines.filter((l) => l.to === agent.who).map((l) => nameOf(l.from));
  const helpers = view.lines.filter((l) => l.from === agent.who).map((l) => nameOf(l.to));
  const chain = [
    askers.length ? `${listNames(askers)} ${w.asks} ${agent.name}` : `${w.youTalkTo} ${agent.name}`,
    helpers.length ? `${agent.name} ${w.canAsk} ${listNames(helpers)}` : "",
  ].filter(Boolean);
  parts.push(`${chain.join("; ")}.`);
  if (agent.state !== "working" && askers.length) {
    parts.push(folder ? `${w.worksIn} ${folder}.` : w.scratch);
  }
  return parts.join(" ");
}

/**
 * How many of the octopuses in the chart are at work, and how many there are: the header's
 * count, taken from what the chart draws so the two cannot disagree. The lead is one of them:
 * it is drawn like the rest, and its own run is going while it works.
 */
export function officeCount(view: OfficeView): { working: number; of: number } {
  return {
    working: view.agents.filter((agent) => agent.state === "working").length,
    of: view.agents.length,
  };
}

/** Who is at work in a folder right now. */
export const workingIn = (folder: FolderId, view: OfficeView) =>
  view.agents.filter((a) => a.folder === folder && a.state === "working");

export function folderSentence(id: FolderId, view: OfficeView): string {
  const folder = OFFICE.folders.find((f) => f.id === id)!;
  const nameOf = (who: CastId) => view.agents.find((a) => a.who === who)?.name ?? who;
  const now = workingIn(id, view).map((a) => a.name);
  return [
    `${w.folder} ${folder.name}.`,
    now.length ? `${w.hereNow} ${listNames(now)}.` : w.nobodyHere,
    `${listNames(folder.uses.map(nameOf))} ${w.canUseIt}`,
  ].join(" ");
}

export function reachSentence(id: ReachId, view: OfficeView): string {
  const reach = OFFICE.reach.find((r) => r.id === id)!;
  const nameOf = (who: CastId) => view.agents.find((a) => a.who === who)?.name ?? who;
  return `${reach.name}: ${reach.items.map((item) => item.name).join(", ")}. ${listNames(reachOf(id).map(nameOf))} ${w.canUseThem}`;
}

/** The one word under an agent's name in the chart, or none while it has nothing to say. */
export function agentWord(
  agent: OfficeAgentView,
  view: OfficeView,
): { text: string; tone: "working" | "needs" | "failed" | "quiet" } | null {
  switch (agent.state) {
    case "working": {
      const asker = view.agents.find((a) => a.who === agent.forWhom);
      return { text: asker ? `${w.for} ${asker.name}` : w.working, tone: "working" };
    }
    case "needs":
      return { text: w.needs, tone: "needs" };
    case "failed":
      return { text: w.failedWord, tone: "failed" };
    case "paused":
      return { text: w.paused, tone: "quiet" };
    case "done":
      return { text: w.done, tone: "quiet" };
    default:
      return null;
  }
}
