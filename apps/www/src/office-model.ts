/*
 * The office under the water, without the drawing: where everything is at a given width, and
 * each thing in the picture as one sentence. Pure, so it can be tested without a browser, and so
 * the picture, its readout and its list say the same.
 */
import type { CastId } from "./cast";
import { OFFICE, type FolderId, type KelpId } from "./content";
import type { OfficeAgentView, OfficeView } from "./script";

/* ------------------------------------------------------------------ */
/* Layout: where everything is, from the width alone                   */
/* ------------------------------------------------------------------ */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AgentSpot {
  /** The middle of the octopus. */
  cx: number;
  cy: number;
  size: number;
  /** Where its words go: beside it, or under it. */
  label: "side" | "under";
  /** The octopus and its words together. */
  box: Box;
}

export interface OfficeLayout {
  wide: boolean;
  width: number;
  /** The picture's height, without the readout under it. */
  height: number;
  waterline: number;
  /** The dashed lines between the depths. */
  contours: readonly number[];
  seabed: number;
  you: { cx: number; cy: number; size: number };
  /** Where the first "waiting for you" chip starts. */
  chips: { x: number; y: number };
  agents: Record<CastId, AgentSpot>;
  caves: Record<FolderId, Box>;
  kelp: Record<KelpId, { x: number; height: number }>;
}

/** At this pane width and up, the wide picture; under it, the compact one. */
export const OFFICE_WIDE = 560;

interface SpotAt {
  cx: number;
  cy: number;
  size: number;
}

/** An octopus at a point, with room for its words beside or under it. */
function spot(at: SpotAt, label: "side" | "under", labelW: number, labelH: number): AgentSpot {
  const { cx, cy, size } = at;
  return {
    ...at,
    label,
    box:
      label === "side"
        ? { x: cx - size / 2, y: cy - size / 2, w: size + 8 + labelW, h: Math.max(size, labelH) }
        : { x: cx - labelW / 2, y: cy - size / 2, w: labelW, h: size + 2 + labelH },
  };
}

export function officeLayout(width: number): OfficeLayout {
  const W = Math.max(260, Math.round(width));
  const mid = W / 2;
  if (W >= OFFICE_WIDE) {
    const studio: Box = { x: 0.36 * W, y: 176, w: 0.28 * W, h: 228 };
    const plans: Box = { x: 0.68 * W, y: 176, w: 0.29 * W, h: 124 };
    const inCave = (cave: Box) => cave.w - 36 - 26 - 8 - 8;
    return {
      wide: true,
      width: W,
      height: 492,
      waterline: 44,
      contours: [168, 300],
      seabed: 412,
      you: { cx: mid, cy: 22, size: 32 },
      chips: { x: mid + 62, y: 5 },
      agents: {
        polvo: spot({ cx: mid, cy: 104, size: 72 }, "side", 132, 72),
        scout: spot({ cx: 0.16 * W, cy: 204, size: 52 }, "under", Math.min(150, 0.3 * W), 70),
        pixel: spot({ cx: studio.x + 36, cy: 212, size: 52 }, "side", inCave(studio), 92),
        quill: spot({ cx: studio.x + 36, cy: 340, size: 52 }, "side", inCave(studio), 86),
        juno: spot({ cx: plans.x + 36, cy: 214, size: 52 }, "side", inCave(plans), 76),
      },
      caves: { "studio-site": studio, "class-plans": plans },
      kelp: {
        memory: { x: 0.09 * W, height: 92 },
        skills: { x: 0.27 * W, height: 92 },
        connections: { x: 0.84 * W, height: 92 },
      },
    };
  }
  const studio: Box = { x: 0.31 * W, y: 160, w: 0.32 * W, h: 202 };
  const plans: Box = { x: 0.66 * W, y: 160, w: 0.32 * W, h: 102 };
  const labelW = Math.min(96, studio.w - 4);
  return {
    wide: false,
    width: W,
    height: 428,
    waterline: 42,
    contours: [140, 264],
    seabed: 368,
    you: { cx: 24, cy: 21, size: 28 },
    chips: { x: 78, y: 4 },
    agents: {
      polvo: spot({ cx: mid - 36, cy: 92, size: 56 }, "side", 100, 56),
      scout: spot(
        { cx: Math.max(38, 0.15 * W), cy: 190, size: 46 },
        "under",
        Math.min(96, 0.3 * W - 4),
        40,
      ),
      pixel: spot({ cx: studio.x + studio.w / 2, cy: 190, size: 46 }, "under", labelW, 40),
      quill: spot({ cx: studio.x + studio.w / 2, cy: 296, size: 46 }, "under", labelW, 40),
      juno: spot({ cx: plans.x + plans.w / 2, cy: 190, size: 46 }, "under", labelW, 40),
    },
    caves: { "studio-site": studio, "class-plans": plans },
    kelp: {
      memory: { x: 0.08 * W, height: 62 },
      skills: { x: 0.22 * W, height: 62 },
      connections: { x: 0.84 * W, height: 62 },
    },
  };
}

/* ------------------------------------------------------------------ */
/* Words: each thing in the picture as one sentence                    */
/* ------------------------------------------------------------------ */

const w = OFFICE.words;

/** "Pixel", "Pixel and Quill", "Pixel, Quill and Polvo". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${w.and} ${names.at(-1)}`;
}

const folderName = (id: FolderId | null) => OFFICE.folders.find((f) => f.id === id)?.name;

/** Which stands an agent can reach, and which agents a stand reaches. */
export const reaches = (kelp: KelpId, who: CastId) =>
  OFFICE.kelp.find((k) => k.id === kelp)!.blades.some((blade) => blade.reach.includes(who));

export function reachOf(kelp: KelpId): CastId[] {
  return OFFICE.members.map((m) => m.who).filter((who) => reaches(kelp, who));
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

export function askSentence(ask: OfficeView["asks"][number], view: OfficeView): string {
  const name = view.agents.find((a) => a.who === ask.who)?.name ?? ask.who;
  return `${name} ${w.needsOk}: ${ask.action}. ${ask.summary}`;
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

export function kelpSentence(id: KelpId, view: OfficeView): string {
  const kelp = OFFICE.kelp.find((k) => k.id === id)!;
  const nameOf = (who: CastId) => view.agents.find((a) => a.who === who)?.name ?? who;
  return `${kelp.name}: ${kelp.blades.map((b) => b.name).join(", ")}. ${listNames(reachOf(id).map(nameOf))} ${w.canUseThem}`;
}
