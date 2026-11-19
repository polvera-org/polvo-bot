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

export type Pt = readonly [number, number];

/** The top of a rock, seen from three quarters: a diamond, by its middle and its half-widths. */
export interface Tile {
  c: Pt;
  r: Pt;
}

/** The rocks of the office: the lead's, the open one, a room per folder, and the step under one. */
export type TileId = "lookout" | "open" | FolderId | "nook";

export interface AgentSpot {
  /** Where it stands on its floor. */
  x: number;
  y: number;
  size: number;
  /** The octopus itself: what a pointer or a press lands on. */
  box: Box;
}

export interface OfficeLayout {
  wide: boolean;
  width: number;
  /** The picture's height, without the readout under it. */
  height: number;
  /** One unit of the drawing in pixels: props and line work are sized in it. */
  unit: number;
  waterline: number;
  /** Your boat, on the water. */
  you: { cx: number; cy: number; size: number };
  tiles: Record<TileId, Tile>;
  /** How high a room's back walls stand. */
  wall: number;
  agents: Record<CastId, AgentSpot>;
  /** Where each agent's buoy surfaces when it waits on you. */
  buoys: Record<CastId, number>;
}

/** At this pane width and up, the wide picture; under it, the compact one. */
export const OFFICE_WIDE = 560;

/** How high the readout under the picture is, at the least (wide) or exactly (compact). */
export const OFFICE_FOOT = { wide: 46, compact: 78 } as const;

/**
 * The room the office has: the outer size of its pane. It is set from outside (the mock's fixed
 * height, the column's width) and nothing drawn in the pane can change it, a scrollbar least of
 * all. Every choice that could feed back into the layout is made from it alone.
 */
export interface OfficePane {
  width: number;
  height: number;
}

interface Plan {
  w: number;
  h: number;
  /** Size of props and line work, against the wide plan. */
  k: number;
  surf: number;
  boat: number;
  tiles: Record<TileId, Tile>;
  size: Record<CastId, number>;
  buoys: Record<CastId, number>;
}

/* Drawn at 940 x 680 and at 440 x 700, then scaled to the pane. Height is rank: the lead's rock
   is the highest, the agents it asks stand one level down, their helper one more. */
const WIDE_PLAN: Plan = {
  w: 940,
  h: 680,
  k: 1,
  surf: 66,
  boat: 470,
  tiles: {
    lookout: { c: [470, 238], r: [120, 50] },
    open: { c: [156, 408], r: [128, 54] },
    "class-plans": { c: [788, 414], r: [146, 61] },
    "studio-site": { c: [486, 456], r: [178, 74] },
    nook: { c: [318, 570], r: [102, 42] },
  },
  size: { polvo: 124, scout: 96, pixel: 96, juno: 96, quill: 88 },
  buoys: { polvo: 570, scout: 96, pixel: 668, juno: 838, quill: 240 },
};
const COMPACT_PLAN: Plan = {
  w: 440,
  h: 700,
  k: 0.62,
  surf: 56,
  boat: 220,
  tiles: {
    lookout: { c: [220, 190], r: [84, 35] },
    open: { c: [70, 356], r: [64, 27] },
    "class-plans": { c: [354, 356], r: [84, 35] },
    "studio-site": { c: [222, 432], r: [116, 48] },
    nook: { c: [132, 552], r: [72, 30] },
  },
  size: { polvo: 92, scout: 72, pixel: 72, juno: 72, quill: 68 },
  buoys: { polvo: 286, scout: 40, pixel: 300, juno: 396, quill: 150 },
};

/** Where each agent stands: on which rock, and how far from its middle (in plan units). */
const STANDS: Record<CastId, { tile: TileId; dx: number; dy: number }> = {
  polvo: { tile: "lookout", dx: 0, dy: 8 },
  scout: { tile: "open", dx: 4, dy: 8 },
  pixel: { tile: "studio-site", dx: 34, dy: 4 },
  quill: { tile: "nook", dx: 2, dy: 6 },
  juno: { tile: "class-plans", dx: 4, dy: 6 },
};

/** The rock an agent stands on. Quill's is the step cut into the room of its folder. */
export const tileOf = (who: CastId): TileId => STANDS[who].tile;

/** Whether a point is on the top of a rock. */
export function onTile(tile: Tile, x: number, y: number): boolean {
  return Math.abs(x - tile.c[0]) / tile.r[0] + Math.abs(y - tile.c[1]) / tile.r[1] <= 1;
}

/**
 * Where everything is, `width` pixels across. With a `pane`, the picture is fitted to it:
 *
 * - wide or compact is decided by the pane's own width, never by `width`, which is narrower by a
 *   scrollbar when the compact picture scrolls;
 * - the wide picture is also held to the pane's height less the readout, so it always fits and
 *   its pane never scrolls. (Sized by width alone it could be a few pixels too tall: a scrollbar
 *   came, the picture got narrower and so shorter, it fitted, the scrollbar left, and round
 *   again, many times a second.)
 */
export function officeLayout(width: number, pane?: OfficePane): OfficeLayout {
  const W = Math.max(260, Math.round(width));
  const wide = (pane ? Math.round(pane.width) : W) >= OFFICE_WIDE;
  const plan = wide ? WIDE_PLAN : COMPACT_PLAN;
  /* the tallest the wide picture may be; the compact one scrolls in a gutter kept for it */
  const room = wide && pane ? Math.max(120, Math.floor(pane.height) - OFFICE_FOOT.wide) : Infinity;
  /* the compact plan never grows past its own size: on a wide phone it sits in the middle */
  const s = wide ? Math.min(W / plan.w, room / plan.h) : Math.min(1, W / plan.w);
  const left = (W - plan.w * s) / 2;
  const unit = plan.k * s;
  const scale = ({ c, r }: Tile): Tile => ({
    c: [left + c[0] * s, c[1] * s],
    r: [r[0] * s, r[1] * s],
  });
  const tiles = Object.fromEntries(
    Object.entries(plan.tiles).map(([id, tile]) => [id, scale(tile)]),
  ) as Record<TileId, Tile>;
  const agents = Object.fromEntries(
    (Object.keys(STANDS) as CastId[]).map((who) => {
      const stand = STANDS[who];
      const tile = tiles[stand.tile];
      const size = Math.round(plan.size[who] * s);
      const x = tile.c[0] + stand.dx * unit;
      const y = tile.c[1] + stand.dy * unit;
      return [who, { x, y, size, box: { x: x - size / 2, y: y - size * 0.9, w: size, h: size } }];
    }),
  ) as Record<CastId, AgentSpot>;
  const youSize = Math.round(30 * unit + 6);
  return {
    wide,
    width: W,
    height: Math.min(Math.round(plan.h * s), room),
    unit,
    waterline: plan.surf * s,
    you: { cx: left + plan.boat * s, cy: plan.surf * s - youSize / 2 - 4 * unit, size: youSize },
    tiles,
    wall: 74 * unit,
    agents,
    buoys: Object.fromEntries(
      Object.entries(plan.buoys).map(([who, x]) => [who, left + x * s]),
    ) as Record<CastId, number>,
  };
}

/** One character of the mono label face is about this wide, with its tracking, in ems. */
const MONO_EM = 0.66;

/**
 * A folder's name cut to fit its tab: as it is when it fits in `max` pixels at `size`, else cut
 * with an ellipsis. Returns the words to print and how wide they are.
 */
export function fitLabel(name: string, size: number, max: number): { text: string; width: number } {
  const widthOf = (text: string) => text.length * size * MONO_EM;
  if (widthOf(name) <= max) return { text: name, width: widthOf(name) };
  let cut = name;
  while (cut.length > 1 && widthOf(`${cut}…`) > max) cut = cut.slice(0, -1);
  return { text: `${cut}…`, width: widthOf(`${cut}…`) };
}

/** How wide a room's folder tab may be, as a share of its back wall: past it the name is cut. */
export const TAB_MAX = 0.92;

/** A folder's tab on the left back wall of its room: what the drawing needs, and the box it fills. */
export interface TabShape {
  /** The name's type size. */
  size: number;
  pad: number;
  slant: number;
  /** How far the tab stands over the wall. */
  tab: number;
  /** Where it starts and how far it runs along the wall's top, as shares of the wall. */
  start: number;
  span: number;
  label: { text: string; width: number };
  /** Everything the tab and its name cover, upright. */
  box: Box;
  /** The wall's top under the tab: its height at the box's left edge, and how it climbs per pixel
      to the right (negative: up). At any x the tab covers from that line up to `tab` over it. */
  y0: number;
  slope: number;
}

export function officeTab(
  tile: Tile,
  name: string,
  layout: Pick<OfficeLayout, "unit" | "wall">,
): TabShape {
  const u = layout.unit;
  const rx = tile.r[0];
  const size = Math.round(Math.max(7.5, 11 * u + 1) * 10) / 10;
  const pad = 4 * u + 2;
  const slant = 3 * u + 2;
  const tab = size + 7 * u + 3;
  const start = 0.08;
  const label = fitLabel(name, size, TAB_MAX * rx - 2 * pad - 2 * slant);
  const span = Math.max(0.3, (label.width + 2 * pad + 2 * slant) / rx);
  /* the wall's top runs from the rock's left corner up to its back corner */
  const left = tile.c[0] - rx;
  const rise = (share: number) => tile.c[1] - tile.r[1] * share - layout.wall;
  return {
    size,
    pad,
    slant,
    tab,
    start,
    span,
    label,
    box: {
      x: left + rx * start,
      y: rise(start + span) - tab,
      w: rx * span,
      h: rise(start) - (rise(start + span) - tab),
    },
    y0: rise(start),
    slope: -tile.r[1] / rx,
  };
}

/** The tab of each folder's room. */
export function officeTabs(layout: OfficeLayout): Record<FolderId, TabShape> {
  return Object.fromEntries(
    OFFICE.folders.map((folder) => [
      folder.id,
      officeTab(layout.tiles[folder.id], folder.name, layout),
    ]),
  ) as Record<FolderId, TabShape>;
}

/** The step a working agent wears over its head: its type, and the most room it may take. */
export const OFFICE_STEP = {
  wide: { max: 200, size: 10.5 },
  compact: { max: 132, size: 9.5 },
  /** Under this width it is not worth reading, so it is never cut shorter. */
  min: 84,
  lineHeight: 1.4,
  pad: 7,
  /** How far it keeps from a tab and from the picture's edge. */
  gap: 5,
} as const;

/** Where an agent's step is printed: from which point, grown which way, and how wide at most. */
export interface StepSpot {
  /** The point it is hung from, in the picture. */
  x: number;
  /** Its lower edge. */
  bottom: number;
  /** Centred on `x`, or growing right from it, or growing left from it. */
  align: "center" | "left" | "right";
  max: number;
  /** The most its one line can cover, however long its words. */
  box: Box;
}

/** Whether a box keeps `gap` clear of a tab: of the slanted band it is, not of the box around it. */
function clearOf(box: Box, tab: TabShape, gap: number): boolean {
  const from = Math.max(box.x, tab.box.x - gap);
  const to = Math.min(box.x + box.w, tab.box.x + tab.box.w + gap);
  if (from >= to) return true;
  const edge = (x: number) => tab.y0 + tab.slope * (x - tab.box.x);
  /* over those pixels the tab runs from its top at the far end down to the wall at the near end */
  return box.y >= edge(from) + gap || box.y + box.h <= edge(to) - tab.tab - gap;
}

/**
 * Where an agent's step goes so that it never lies on a folder's tab and never leaves the
 * picture: over its head when there is room; else moved along to where the tab's wall has climbed
 * clear of it, or beside the tab; narrower (cut with an ellipsis) when that is what it takes; and
 * on a very narrow picture, over the tab. Its one line is what is placed: when you are on its
 * agent the earlier steps open upward from there, over whatever is behind them.
 */
export function stepSpot(who: CastId, layout: OfficeLayout): StepSpot {
  const k = OFFICE_STEP;
  const mode = layout.wide ? k.wide : k.compact;
  const head = layout.agents[who];
  const bottom = head.box.y + head.box.h * 0.03;
  const height = mode.size * k.lineHeight + k.pad;
  const tabs = Object.values(officeTabs(layout));
  const lo = k.gap;
  const hi = layout.width - k.gap;
  const spot = (x: number, align: StepSpot["align"], max: number, low = bottom): StepSpot => {
    const from = align === "center" ? x - max / 2 : align === "left" ? x : x - max;
    return { x, bottom: low, align, max, box: { x: from, y: low - height, w: max, h: height } };
  };
  const free = (s: StepSpot) =>
    s.box.x >= lo &&
    s.box.x + s.box.w <= hi &&
    s.box.y >= 0 &&
    tabs.every((tab) => clearOf(s.box, tab, k.gap));
  const most = Math.min(mode.max, hi - lo);
  const sizes = [most, most * 0.8, most * 0.62, k.min].filter((max) => max >= k.min);
  const over = (max: number, low = bottom) =>
    spot(Math.max(lo + max / 2, Math.min(hi - max / 2, head.x)), "center", max, low);
  /* over its head, moved in from the picture's edge */
  if (free(over(most))) return over(most);
  /* else narrower, or along from a tab in its way: to where the wall under the tab has climbed
     clear of the line, or past either end of the tab */
  const beside = sizes
    .flatMap((max) => [
      over(max),
      ...tabs.flatMap((tab) => {
        const climbed = tab.box.x + (bottom - height - 2 * k.gap - tab.y0) / tab.slope;
        const end = tab.box.x + tab.box.w + 2 * k.gap;
        return [
          spot(Math.min(Math.max(climbed, tab.box.x), end), "left", max),
          spot(end, "left", max),
          spot(tab.box.x - 2 * k.gap, "right", max),
        ];
      }),
    ])
    .filter(free);
  /* how far a line is from being over its agent: nothing, when it is */
  const away = (s: StepSpot) => Math.max(s.box.x - head.x, head.x - (s.box.x + s.box.w), 0);
  /* the nearest, then the widest; `sort` keeps the order they were tried in for the rest */
  const best = (spots: StepSpot[]) =>
    [...spots].sort((a, b) => away(a) - away(b) || b.max - a.max)[0];
  const level = best(beside.filter((s) => away(s) === 0));
  if (level) return level;
  /* no room over its agent on its own level (a narrow phone): over the tab, the lowest that fits */
  const raised = sizes
    .flatMap((max) => tabs.map((tab) => over(max, tab.box.y - 2 * k.gap)))
    .filter((s) => s.bottom < bottom && free(s) && away(s) === 0)
    .sort((a, b) => b.bottom - a.bottom || b.max - a.max)[0];
  return raised ?? best(beside) ?? over(sizes.at(-1) ?? k.min);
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

/**
 * How many of the octopuses in the picture are at work, and how many there are: the header's
 * count, taken from what the picture draws so the two cannot disagree. The lead is one of them:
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

export function kelpSentence(id: KelpId, view: OfficeView): string {
  const kelp = OFFICE.kelp.find((k) => k.id === id)!;
  const nameOf = (who: CastId) => view.agents.find((a) => a.who === who)?.name ?? who;
  return `${kelp.name}: ${kelp.blades.map((b) => b.name).join(", ")}. ${listNames(reachOf(id).map(nameOf))} ${w.canUseThem}`;
}
