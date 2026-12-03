/*
 * The Polvo character engine: the pure part. One grammar draws Polvo and every agent avatar:
 *   body      one flat head shape (superellipse), one solid colour
 *   tentacles thick round-capped strokes in the SAME colour, so the silhouette reads as one thing
 *   face      dot eyes + line mouth, always ink, always on the body
 *   accessory at most one, in the page's text colour
 * No gradients, no outlines, no shadows, no opacity, no grain.
 *
 * Ported from docs/design/moodboard-a/polvo-engine.js (the chosen direction). Nothing in this file
 * touches the DOM or holds a raw colour: it turns a spec, a size tier, an expression and a clock
 * into path data, and names colours by key. `runtime.ts` advances the clock, `PolvoCharacter.tsx`
 * (in @polvo/ui) paints, and the colours live in @polvo/ui's theme/tokens.css (`--polvo-char-*`).
 *
 * Coordinates: 100 x 100 user space, y down. Angles in degrees, 0 = right, 90 = down.
 */

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* 1. Tables (designers: tune these)                                   */
/* ------------------------------------------------------------------ */

/** Body colours, by name. Sky is Polvo's alone; the other eight are the team crayons. */
export type PolvoColorId =
  "sky" | "coral" | "sun" | "moss" | "leaf" | "lilac" | "rose" | "sand" | "stone";

/** Team crayons. Sky is Polvo's alone and is not in this list. */
export const POLVO_TEAM_COLORS: readonly PolvoColorId[] = [
  "coral",
  "sun",
  "moss",
  "leaf",
  "lilac",
  "rose",
  "sand",
  "stone",
];

const COLOR_IDS: ReadonlySet<string> = new Set<string>(["sky", ...POLVO_TEAM_COLORS]);

/** The CSS value of a body colour: a token for a named crayon, anything else as given. */
export function polvoColor(color: string): string {
  return COLOR_IDS.has(color) ? `var(--polvo-char-${color})` : color;
}

/* blush is a warmer shade of the body, freckles a deeper one: both come from tokens, no raw colour */
/** The paint of a blush quirk on a body painted `body` (a `polvoColor` value). */
export const polvoBlushColor = (body: string): string =>
  `color-mix(in oklab, ${body} 55%, var(--polvo-char-blush))`;
/** The paint of freckles and a mole on a body painted `body`. */
export const polvoMarkColor = (body: string): string =>
  `color-mix(in oklab, ${body} 45%, var(--polvo-char-ink))`;

/**
 * Body shapes. `blob` is procedural: its outline is grown from the spec's `shape` seed (see
 * blobOutline). The rest are the older fixed superellipses, kept for Polvo and saved looks.
 */
export type PolvoHead = "polvo" | "round" | "tall" | "wide" | "bulb" | "bell" | "blob";

interface HeadShape {
  rx: number;
  ry: number;
  /** > 0 is wider at the bottom. */
  taper: number;
  /** Squareness of the superellipse. */
  n: number;
}

/** Head shapes: radius multipliers, taper, squareness. */
export const POLVO_HEADS: Readonly<Record<PolvoHead, HeadShape>> = {
  polvo: { rx: 0.98, ry: 1.05, taper: -0.035, n: 2.3 },
  round: { rx: 1.0, ry: 1.0, taper: 0.0, n: 2.35 },
  tall: { rx: 0.9, ry: 1.07, taper: 0.05, n: 2.3 },
  wide: { rx: 1.08, ry: 0.92, taper: 0.0, n: 2.5 },
  bulb: { rx: 1.0, ry: 1.02, taper: -0.1, n: 2.3 },
  bell: { rx: 0.96, ry: 1.0, taper: 0.11, n: 2.4 },
  blob: { rx: 1, ry: 1, taper: 0, n: 2 },
};

export type PolvoAccessory =
  "none" | "glasses" | "cap" | "beret" | "visor" | "headset" | "pencil" | "sprout";

export const POLVO_ACCESSORIES: readonly PolvoAccessory[] = [
  "none",
  "glasses",
  "cap",
  "beret",
  "visor",
  "headset",
  "pencil",
  "sprout",
];

export interface PolvoRole {
  id: string;
  title: string;
  acc: PolvoAccessory;
  job: string;
}

/** Example roles: each ties one accessory to a kind of work. */
export const POLVO_ROLES: readonly PolvoRole[] = [
  {
    id: "content",
    title: "Content lead",
    acc: "pencil",
    job: "Drafts posts, newsletters and pages in your voice.",
  },
  {
    id: "engineering",
    title: "Engineering lead",
    acc: "cap",
    job: "Plans the build, writes the code, tests it before saying done.",
  },
  {
    id: "finance",
    title: "Finance",
    acc: "visor",
    job: "Tracks invoices and subscriptions. Never moves money without you.",
  },
  {
    id: "research",
    title: "Scout",
    acc: "glasses",
    job: "Finds sources, checks facts, shows where each one came from.",
  },
  {
    id: "support",
    title: "Ops & support",
    acc: "headset",
    job: "Sorts the inbox, drafts replies, keeps routines running.",
  },
  {
    id: "design",
    title: "Design",
    acc: "beret",
    job: "Makes pages, images and layouts. You approve every one.",
  },
];

export const POLVO_NAMES: readonly string[] = [
  "Bia",
  "Rui",
  "Teo",
  "Lia",
  "Davi",
  "Ines",
  "Caju",
  "Pipa",
  "Sol",
  "Mar",
  "Otto",
  "Juno",
  "Nina",
  "Hugo",
  "Cora",
  "Luca",
  "Iris",
  "Rafa",
  "Dora",
  "Kai",
  "Lola",
  "Beto",
  "Tina",
  "Vito",
  "Remo",
  "Olga",
  "Zeca",
  "Mila",
  "Duda",
  "Gil",
];

export type PolvoTier = "full" | "mid" | "small" | "tiny";

/** What the "hand" tentacle does. */
export type PolvoPose = "rest" | "up" | "temple" | "type" | "vee" | "droop" | "gesture" | "hold";

interface Arm {
  a0: number;
  bend: number;
  curl: number;
  len: number;
}
interface Leg extends Arm {
  root: readonly [number, number];
}

export interface PolvoTierSpec {
  head: { cx: number; cy: number; rx: number; ry: number };
  /** Tentacle stroke width. */
  sw: number;
  eyeR: number;
  /** Half the distance between the eyes. */
  gap: number;
  /** Face line width. */
  line: number;
  mouthW: number;
  depth: number;
  eyeY: number;
  mouthY: number;
  swayLeg: number;
  swayHand: number;
  /** Which state glyphs this size draws: all, only the three badges, or none. */
  glyphs?: "all" | "key";
  glyphU?: number;
  glyphDx?: number;
  glyphY?: number;
  hand: { root: readonly [number, number] };
  legs: readonly Leg[];
  poses: Partial<Record<PolvoPose, Arm>> & { rest: Arm };
  pencil?: { len: number; thick: number };
}

/*
 * Detail tiers. Each one is designed at its smallest pixel size so the face keeps its budget:
 * the smaller the avatar, the bigger the head and the fewer, thicker tentacles.
 *   full  >= 80px   8 tentacles (2 hands + 6 legs)
 *   mid   45-79px   6 tentacles (2 hands + 4 legs)
 *   small 29-44px   4 tentacles (the outer pair doubles as hands)
 *   tiny  <= 28px   4 nubs; this is also the app icon drawing
 * Arms are written for the right side and mirrored. pose = what the "hand" arm does.
 */
export const POLVO_TIERS: Readonly<Record<PolvoTier, PolvoTierSpec>> = {
  full: {
    head: { cx: 50, cy: 50, rx: 30, ry: 30 },
    sw: 8,
    eyeR: 3.4,
    gap: 9.4,
    line: 3.2,
    mouthW: 7,
    depth: 3,
    eyeY: 0.14,
    mouthY: 0.5,
    swayLeg: 7,
    swayHand: 5,
    glyphs: "all",
    glyphU: 1.2,
    glyphDx: 9,
    glyphY: 9.6,
    hand: { root: [63, 48] },
    legs: [
      { root: [61, 53], a0: 38, bend: 22, curl: -50, len: 40 },
      { root: [57.5, 55], a0: 62, bend: 10, curl: -40, len: 37 },
      { root: [53.2, 56], a0: 83, bend: -4, curl: -30, len: 34 },
    ],
    poses: {
      rest: { a0: 5, bend: -70, curl: -140, len: 40 },
      up: { a0: -38, bend: -48, curl: 14, len: 42 },
      temple: { a0: -8, bend: -75, curl: -70, len: 40 },
      type: { a0: 24, bend: 30, curl: -70, len: 31 },
      vee: { a0: -26, bend: -30, curl: -55, len: 40 },
      droop: { a0: 46, bend: 40, curl: 20, len: 34 },
      gesture: { a0: -12, bend: -55, curl: -80, len: 40 },
      hold: { a0: 14, bend: -40, curl: 0, len: 21 },
    },
    pencil: { len: 32, thick: 6 },
  },
  mid: {
    head: { cx: 50, cy: 50, rx: 32, ry: 32 },
    sw: 9.5,
    eyeR: 4.1,
    gap: 10.6,
    line: 4.2,
    mouthW: 8.4,
    depth: 3.4,
    eyeY: 0.12,
    mouthY: 0.5,
    swayLeg: 6,
    swayHand: 5,
    glyphs: "all",
    glyphU: 1.25,
    glyphDx: 8,
    glyphY: 10,
    hand: { root: [69, 51] },
    legs: [
      { root: [61, 57], a0: 48, bend: 15, curl: -45, len: 33 },
      { root: [54.5, 59], a0: 80, bend: -3, curl: -30, len: 29 },
    ],
    poses: {
      rest: { a0: 8, bend: -60, curl: -95, len: 28 },
      up: { a0: -42, bend: -42, curl: 12, len: 34 },
      temple: { a0: -10, bend: -72, curl: -60, len: 30 },
      type: { a0: 22, bend: 28, curl: -65, len: 24 },
      vee: { a0: -28, bend: -30, curl: -50, len: 30 },
      droop: { a0: 50, bend: 36, curl: 16, len: 28 },
      gesture: { a0: -10, bend: -50, curl: -60, len: 29 },
      hold: { a0: 10, bend: -30, curl: 0, len: 16 },
    },
    pencil: { len: 32, thick: 6.6 },
  },
  small: {
    head: { cx: 50, cy: 50, rx: 35, ry: 34 },
    sw: 11,
    eyeR: 5,
    gap: 11.8,
    line: 5.5,
    mouthW: 9.8,
    depth: 4,
    eyeY: 0.08,
    mouthY: 0.5,
    swayLeg: 5,
    swayHand: 5,
    glyphs: "key",
    glyphU: 1.45,
    glyphDx: 8,
    glyphY: 10.6,
    hand: { root: [64, 60] },
    legs: [{ root: [56, 62], a0: 78, bend: 0, curl: -25, len: 26 }],
    poses: {
      rest: { a0: 40, bend: 10, curl: -50, len: 28 },
      up: { a0: -36, bend: -44, curl: 0, len: 44 },
      temple: { a0: -20, bend: -50, curl: -30, len: 38 },
      type: { a0: 40, bend: 10, curl: -50, len: 28 },
      vee: { a0: -22, bend: -32, curl: -20, len: 38 },
      droop: { a0: 66, bend: 12, curl: 0, len: 26 },
      gesture: { a0: 28, bend: 0, curl: -60, len: 28 },
      hold: { a0: 12, bend: -14, curl: 0, len: 25 },
    },
    pencil: { len: 36, thick: 8 },
  },
  tiny: {
    head: { cx: 50, cy: 50, rx: 38, ry: 37 },
    sw: 12,
    eyeR: 6.1,
    gap: 13,
    line: 7,
    mouthW: 11,
    depth: 4.4,
    eyeY: 0.04,
    mouthY: 0.5,
    swayLeg: 4,
    swayHand: 4,
    hand: { root: [68, 64] },
    legs: [{ root: [57, 66], a0: 82, bend: 0, curl: -15, len: 20 }],
    poses: {
      rest: { a0: 50, bend: 0, curl: -40, len: 20 },
      up: { a0: -55, bend: -32, curl: 0, len: 50 },
      temple: { a0: -30, bend: -40, curl: -20, len: 40 },
      type: { a0: 50, bend: 0, curl: -40, len: 20 },
      vee: { a0: -42, bend: -24, curl: -10, len: 36 },
      droop: { a0: 70, bend: 6, curl: 0, len: 19 },
      gesture: { a0: 40, bend: 0, curl: -50, len: 20 },
    },
  },
};

type EyeName = "dot" | "wide" | "up" | "arc" | "closed" | "focus" | "worry" | "attend";
interface EyeShape {
  w: number;
  h: number;
  /** 1 = dot, 0 = line. */
  t: number;
  s: number;
  x: number;
  y: number;
  /** Degrees. */
  r: number;
}

/* Eye shapes. w/h/x/y in eye-radius units. */
const EYES: Readonly<Record<EyeName, EyeShape>> = {
  dot: { w: 0, h: 0, t: 1, s: 1, x: 0, y: 0, r: 0 },
  wide: { w: 0, h: 0, t: 1, s: 1.24, x: 0, y: 0, r: 0 },
  up: { w: 0, h: 0, t: 1, s: 1, x: 0.9, y: -0.9, r: 0 },
  arc: { w: 1.45, h: 1.15, t: 0, s: 1, x: 0, y: 0.2, r: 0 },
  closed: { w: 1.45, h: -0.75, t: 0, s: 1, x: 0, y: 0.3, r: 0 },
  /* awake and on its work: open dots, a touch smaller, looking down at what the hands do. (It
     was a short flat line, which read as shut eyes: asleep at the desk.) */
  focus: { w: 0, h: 0, t: 1, s: 0.9, x: 0, y: 0.55, r: 0 },
  worry: { w: 1.15, h: 0, t: 0, s: 1, x: 0, y: 0.1, r: 20 },
  /* listening: open dots a little larger than at rest and lifted a touch, on the person speaking.
     Smaller than the `wide` of "needs you", so it reads as attention, not alarm. */
  attend: { w: 0, h: 0, t: 1, s: 1.12, x: 0, y: -0.3, r: 0 },
};

type MouthName = "smile" | "grin" | "wide" | "flat" | "tight" | "o" | "snooze" | "frown" | "hush";
interface MouthShape {
  w: number;
  t: number;
  b: number;
  x: number;
  y: number;
}

/* Mouth shapes. w in mouth-width units; t/b in depth units (t = b draws a plain line). */
const MOUTHS: Readonly<Record<MouthName, MouthShape>> = {
  smile: { w: 1, t: 1, b: 1, x: 0, y: 0 },
  grin: { w: 1.12, t: 0.15, b: 2.5, x: 0, y: -0.3 },
  wide: { w: 1.2, t: 1.25, b: 1.25, x: 0, y: 0 },
  flat: { w: 0.62, t: 0, b: 0, x: 0.25, y: 0 },
  tight: { w: 0.42, t: 0, b: 0, x: 0, y: 0 },
  o: { w: 0.34, t: -0.85, b: 0.85, x: 0, y: 0.2 },
  snooze: { w: 0.26, t: -0.5, b: 0.5, x: 0, y: 0.2 },
  frown: { w: 0.8, t: -0.95, b: -0.95, x: 0, y: 0.5 },
  /* listening: a small closed smile, so the mouth is quiet while the other one speaks */
  hush: { w: 0.62, t: 0.7, b: 0.7, x: 0, y: 0 },
};

export type PolvoExpression =
  | "idle"
  | "happy"
  | "thinking"
  | "working"
  | "needs"
  | "done"
  | "sleeping"
  | "talking"
  | "listening"
  | "failed"
  | "hello";

export type PolvoGlyph = "dots" | "spin" | "alert" | "check" | "zz" | "say" | "cross";

interface ExpressionSpec {
  label: string;
  /** [screen-left, screen-right]. */
  eyes: readonly [EyeName, EyeName];
  mouth: MouthName;
  /** [screen-left, screen-right]. */
  hands: readonly [PolvoPose, PolvoPose];
  droop: number;
  sway: number;
  speed: number;
  breath: number;
  tilt: number;
  glyph?: PolvoGlyph;
}

/*
 * Expressions. Every state changes the face AND the silhouette, never only the colour.
 */
export const POLVO_EXPRESSIONS: Readonly<Record<PolvoExpression, ExpressionSpec>> = {
  idle: {
    label: "Idle",
    eyes: ["dot", "dot"],
    mouth: "smile",
    hands: ["rest", "rest"],
    droop: 0,
    sway: 1,
    speed: 1,
    breath: 1,
    tilt: 0,
  },
  happy: {
    label: "Happy",
    eyes: ["arc", "arc"],
    mouth: "grin",
    hands: ["rest", "rest"],
    droop: 0,
    sway: 1.5,
    speed: 2,
    breath: 1,
    tilt: 0,
  },
  thinking: {
    label: "Thinking",
    eyes: ["up", "up"],
    mouth: "flat",
    hands: ["rest", "temple"],
    droop: 0,
    sway: 0.6,
    speed: 0.7,
    breath: 1,
    tilt: 3,
    glyph: "dots",
  },
  working: {
    label: "Working",
    eyes: ["focus", "focus"],
    mouth: "tight",
    hands: ["type", "type"],
    droop: 0,
    sway: 0.8,
    speed: 1.6,
    breath: 0.6,
    tilt: 0,
    glyph: "spin",
  },
  needs: {
    label: "Needs you",
    eyes: ["wide", "wide"],
    mouth: "o",
    hands: ["rest", "up"],
    droop: 0,
    sway: 0.4,
    speed: 1,
    breath: 0.8,
    tilt: 0,
    glyph: "alert",
  },
  done: {
    label: "Done",
    eyes: ["dot", "arc"],
    mouth: "wide",
    hands: ["vee", "vee"],
    droop: 0,
    sway: 0.7,
    speed: 1,
    breath: 1,
    tilt: 0,
    glyph: "check",
  },
  sleeping: {
    label: "Sleeping",
    eyes: ["closed", "closed"],
    mouth: "snooze",
    hands: ["droop", "droop"],
    droop: 0.8,
    sway: 0.12,
    speed: 0.5,
    breath: 2.6,
    tilt: 0,
    glyph: "zz",
  },
  talking: {
    label: "Talking",
    eyes: ["dot", "dot"],
    mouth: "smile",
    hands: ["rest", "gesture"],
    droop: 0,
    sway: 1,
    speed: 1.2,
    breath: 1,
    tilt: 0,
    glyph: "say",
  },
  /* in a call, while the person speaks: attentive eyes, a quiet mouth, the body nearly still */
  listening: {
    label: "Listening",
    eyes: ["attend", "attend"],
    mouth: "hush",
    hands: ["rest", "rest"],
    droop: 0,
    sway: 0.15,
    speed: 0.5,
    breath: 0.6,
    /* the head cocked a little, the other way from thinking */
    tilt: -4,
  },
  failed: {
    label: "Failed",
    eyes: ["worry", "worry"],
    mouth: "frown",
    hands: ["droop", "droop"],
    droop: 0.55,
    sway: 0.25,
    speed: 0.6,
    breath: 0.8,
    tilt: -6,
    glyph: "cross",
  },
  hello: {
    label: "Hello",
    eyes: ["dot", "dot"],
    mouth: "smile",
    hands: ["rest", "up"],
    droop: 0,
    sway: 1,
    speed: 1.2,
    breath: 1,
    tilt: 0,
  },
};

/* Brows (for the agents that have them): [raise in eye radii, slant in degrees, + = worried]. */
const BROWS: Partial<Record<PolvoExpression, readonly [number, number]>> = {
  happy: [0.25, 0],
  thinking: [0.45, -8],
  working: [-0.15, -14],
  needs: [0.6, 6],
  done: [0.3, 0],
  sleeping: [-0.25, 0],
  failed: [0.15, 20],
  hello: [0.25, 0],
};

/** The states an agent can be in, in the order a state sheet shows them (`hello` is a gesture). */
export const POLVO_EXPRESSION_ORDER: readonly PolvoExpression[] = [
  "idle",
  "happy",
  "thinking",
  "working",
  "needs",
  "done",
  "sleeping",
  "listening",
  "talking",
  "failed",
];

export function isPolvoExpression(name: string): name is PolvoExpression {
  return Object.prototype.hasOwnProperty.call(POLVO_EXPRESSIONS, name);
}

/* ------------------------------------------------------------------ */
/* 2. Utils                                                            */
/* ------------------------------------------------------------------ */

function xmur3(str: string): number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A repeatable random stream for a seed: same seed, same character, on every machine. */
export function polvoRng(seed: string): () => number {
  return mulberry32(xmur3(`${seed}|polvo-a`));
}
function f(n: number): string {
  return String(Math.round(n * 100) / 100);
}
function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}
function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/** The detail tier for a rendered size in pixels. */
export function polvoTierFor(px: number): PolvoTier {
  if (px <= 28) return "tiny";
  if (px <= 44) return "small";
  if (px <= 79) return "mid";
  return "full";
}

/* ------------------------------------------------------------------ */
/* 3. Specs and the seeded generator                                   */
/* ------------------------------------------------------------------ */

export interface PolvoSpec {
  seed: string;
  name: string;
  role: string;
  title: string;
  job: string;
  /** A `PolvoColorId`, or any CSS colour. */
  color: string;
  head: PolvoHead;
  accessory: PolvoAccessory;
  /** Seeded face and limb variation. 1 (or 0 for `eyeYK`) is Polvo's own. */
  gapK: number;
  eyeYK: number;
  mouthK: number;
  spread: number;
  curlK: number;
  phase: number;
  /** Eye height as a pill: 0 is a round dot, ~1 a tall pill (in eye-radius units). */
  eyeTall: number;
  /** Eye size multiplier. */
  eyeK: number;
  /** Where the face sits across the body: -1..1 in body half-widths (0 = centred). */
  faceX: number;
  /** Where it looks when nothing draws its eye: x right, y down, each about -0.5..0.5. */
  gazeX: number;
  gazeY: number;
  /** The resting mouth, used wherever a state would draw the plain smile or a flat line. */
  idleMouth: PolvoIdleMouth;
  /** A resting tilt of the whole body, degrees. */
  tiltK: number;
  /** Seed for a `blob` body's outline. Empty: the spec's own seed. */
  shape: string;
  /** Second body colour (a crayon id or a CSS colour), or "" for one colour. */
  color2: string;
  /** Where the second colour goes. */
  tone: PolvoTone;
  /** Small rare marks on the face. */
  quirks: readonly PolvoQuirk[];
}

/** Where a two-tone body wears its second colour. */
export type PolvoTone = "none" | "crown" | "belly" | "spots" | "nubs";
/** Rare face marks: they give two agents with the same shape and colour a different face. */
export type PolvoQuirk = "blush" | "freckles" | "monobrow" | "brows" | "mole";
const TONES: readonly PolvoTone[] = ["none", "crown", "belly", "spots", "nubs"];
const QUIRKS: readonly PolvoQuirk[] = ["blush", "freckles", "monobrow", "brows", "mole"];

/** Resting mouths. `none` hides it until a state needs one (surprise, a frown, a grin, speech). */
export type PolvoIdleMouth = "smile" | "flat" | "small" | "none";
const IDLE_MOUTHS: readonly PolvoIdleMouth[] = ["smile", "none", "flat", "small", "none", "smile"];

/** Polvo: the bare form. Sky body, no accessory. Everyone else is Polvo plus one colour and one prop. */
export const POLVO: Readonly<PolvoSpec> = {
  seed: "polvo",
  name: "Polvo",
  role: "orchestrator",
  title: "Orchestrator",
  job: "The one you talk to. Hands work to the team and reports back.",
  color: "sky",
  head: "blob",
  accessory: "none",
  gapK: 1,
  eyeYK: 0,
  mouthK: 1,
  spread: 1,
  curlK: 1,
  phase: 0.13,
  eyeTall: 0,
  eyeK: 1,
  faceX: 0,
  gazeX: 0,
  gazeY: 0,
  idleMouth: "smile",
  tiltK: 0,
  shape: "",
  color2: "",
  tone: "none",
  quirks: [],
};

/** Fill anything a partial spec leaves out with Polvo's own values; an unknown head is a blob. */
export function normalizePolvoSpec(spec: Partial<PolvoSpec> = {}): PolvoSpec {
  const s: PolvoSpec = { ...POLVO, ...spec };
  if (!Object.prototype.hasOwnProperty.call(POLVO_HEADS, s.head)) s.head = "blob";
  if (!POLVO_ACCESSORIES.includes(s.accessory)) s.accessory = "none";
  if (!IDLE_MOUTHS.includes(s.idleMouth)) s.idleMouth = "smile";
  if (!TONES.includes(s.tone) || (s.tone !== "none" && !s.color2)) s.tone = "none";
  s.quirks = Array.isArray(s.quirks) ? s.quirks.filter((q) => QUIRKS.includes(q)) : [];
  return s;
}

/** Colours and names a team has already used, so no two agents share one. */
export interface PolvoTaken {
  colors: Record<string, boolean>;
  names: Record<string, boolean>;
}

/** One agent from a seed. `taken` lets a team avoid repeating a colour or a name. */
export function generatePolvoAgent(
  seed: string,
  role?: PolvoRole | null,
  taken: PolvoTaken = { colors: {}, names: {} },
): PolvoSpec {
  const r = polvoRng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const headIds = (Object.keys(POLVO_HEADS) as PolvoHead[]).filter((h) => h !== "polvo");
  let color = pick(POLVO_TEAM_COLORS);
  let guard = 0;
  while (taken.colors[color] && guard++ < 40) color = pick(POLVO_TEAM_COLORS);
  let name = pick(POLVO_NAMES);
  guard = 0;
  while (taken.names[name] && guard++ < 80) name = pick(POLVO_NAMES);
  taken.colors[color] = true;
  taken.names[name] = true;
  pick(headIds); /* still drawn, so every later draw (and so each seed's look) stays put */
  const head: PolvoHead = "blob";
  const freeAcc = pick(POLVO_ACCESSORIES);
  return normalizePolvoSpec({
    seed,
    name,
    role: role ? role.id : "agent",
    title: role ? role.title : "Agent",
    job: role ? role.job : "Owns one recurring theme of your work.",
    color,
    head,
    accessory: role ? role.acc : freeAcc,
    gapK: 0.9 + r() * 0.26,
    eyeYK: -0.12 + r() * 0.22,
    mouthK: 0.82 + r() * 0.36,
    spread: 0.9 + r() * 0.22,
    curlK: 0.75 + r() * 0.45,
    phase: r(),
    /* drawn after the older fields, so existing seeds keep their colour, shape and accessory */
    eyeTall: r() < 0.5 ? 0 : 0.7 + r() * 0.7,
    eyeK: 0.8 + r() * 0.32,
    faceX: (r() - 0.5) * 0.36,
    gazeX: (r() - 0.5) * 0.7,
    gazeY: (r() - 0.5) * 0.5,
    idleMouth: pick(IDLE_MOUTHS),
    tiltK: (r() - 0.5) * 9,
    ...twoTone(r, color),
    quirks: rollQuirks(r),
  });
}

/* Crayon pairs too close to read as two colours. */
const NEAR: Readonly<Record<string, readonly string[]>> = {
  moss: ["leaf", "sun"],
  leaf: ["moss"],
  sun: ["moss", "sand"],
  sand: ["stone", "sun"],
  stone: ["sand"],
  coral: ["rose"],
  rose: ["coral"],
};

/* About a third of the seeds wear two colours: another crayon, or a deeper shade of their own. */
function twoTone(r: () => number, color: string): Pick<PolvoSpec, "color2" | "tone"> {
  const roll = r();
  const pickTone = r();
  const pickColor = r();
  const shade = r() < 0.3;
  if (roll > 0.36) return { color2: "", tone: "none" };
  const tone = (["crown", "belly", "spots", "nubs"] as const)[Math.floor(pickTone * 4)]!;
  if (shade) return { tone, color2: `color-mix(in oklab, var(--polvo-char-${color}) 70%, var(--polvo-char-ink))` };
  const others = POLVO_TEAM_COLORS.filter((c) => c !== color && !(NEAR[color] ?? []).includes(c));
  return { tone, color2: others[Math.floor(pickColor * others.length)]! };
}

/* Each quirk is rare; at most two, and never two brow kinds at once. */
function rollQuirks(r: () => number): PolvoQuirk[] {
  const odds: Record<PolvoQuirk, number> = {
    blush: 0.18,
    freckles: 0.11,
    brows: 0.12,
    monobrow: 0.06,
    mole: 0.06,
  };
  const out: PolvoQuirk[] = [];
  for (const q of QUIRKS) {
    const hit = r() < odds[q];
    if (!hit || out.length >= 2) continue;
    if ((q === "monobrow" && out.includes("brows")) || (q === "brows" && out.includes("monobrow")))
      continue;
    out.push(q);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 3b. Procedural bodies                                               */
/* ------------------------------------------------------------------ */

/*
 * A `blob` body is grown from its seed: a superellipse of random squareness, aspect and taper,
 * a couple of soft wobbles, and now and then one or two features (a point, ears, heart lobes,
 * petals, a ghost skirt, a lump, a bean's dent, a crown, a tuft). Whatever comes out, the outline
 * is then pushed out wherever it would cut into the face's footprint plus a margin, so every face
 * this engine can draw (any eyes, mouth, brows, blush, gaze, offset) lands on the body.
 * All of it is unit space (about -1..1, y down), traced once per spec and cached.
 */
type UPt = readonly [number, number];

interface FaceBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/* The face's footprint over every tier, in unit body space, before the margin. Only what this
   spec can actually draw counts: cheeks widen it for blush or freckles, brows raise its top. */
function faceBox(spec: PolvoSpec): FaceBox {
  const box: FaceBox = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  const cheeks = spec.quirks.includes("blush") || spec.quirks.includes("freckles");
  const brows = spec.quirks.includes("brows") || spec.quirks.includes("monobrow");
  for (const T of Object.values(POLVO_TIERS)) {
    const rx = T.head.rx;
    const ry = T.head.ry;
    const eR = T.eyeR * spec.eyeK;
    const fx = spec.faceX * 0.5;
    const side = cheeks ? 2.3 : 1.24 + 0.75; /* widest eye (or cheek) plus a sideways glance */
    const half = (T.gap * Math.sqrt(spec.eyeK) + eR * side) / rx;
    const eyeY = T.eyeY + spec.eyeYK;
    const up = brows ? 2.9 : 1.24 + 0.55; /* raised brows, or the widest eye looking up */
    const top = eyeY - (eR * (up + spec.eyeTall * 0.62)) / ry;
    const mouthY = eyeY + (T.mouthY - T.eyeY) * 0.62;
    const low = mouthY + (T.depth * 3.4 + T.line * 0.5) / ry;
    const bottom = Math.max(low, cheeks ? eyeY + (eR * 2.9) / ry : 0);
    box.x0 = Math.min(box.x0, fx - half);
    box.x1 = Math.max(box.x1, fx + half);
    box.y0 = Math.min(box.y0, top);
    box.y1 = Math.max(box.y1, bottom);
  }
  return box;
}

const FACE_MARGIN = 0.06;

/* Distance from the origin, along angle th, to the edge of the face's safe zone: a soft
   superellipse round the footprint, wide enough that the footprint's corners stay inside. */
function safeRay(b: FaceBox, th: number): number {
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  const hx = ((b.x1 - b.x0) / 2) * 1.2 + FACE_MARGIN;
  const hy = ((b.y1 - b.y0) / 2) * 1.2 + FACE_MARGIN;
  const inside = (x: number, y: number) =>
    Math.pow(Math.abs(x - cx) / hx, 3) + Math.pow(Math.abs(y - cy) / hy, 3) <= 1;
  const c = Math.cos(th);
  const sn = Math.sin(th);
  let far = 0;
  for (let d = 0; d <= 1.6; d += 0.01) if (inside(c * d, sn * d)) far = d;
  return far;
}

function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

type Bump = (th: number) => number;
const bump = (at: number, w: number, a: number): Bump => (th) => a * Math.exp(-((angDiff(th, at) / w) ** 2));
const TOP = -Math.PI / 2;
const BOTTOM = Math.PI / 2;

const FEATURES: readonly { w: number; make: (r: () => number) => Bump[] }[] = [
  { w: 4, make: () => [] },
  {
    w: 1.4,
    make: (r) => [bump(TOP + (r() - 0.5) * 0.7, 0.3 + r() * 0.22, 0.24 + r() * 0.2)],
  },
  {
    w: 1.4,
    make: (r) => {
      const d = 0.5 + r() * 0.35;
      const w = 0.15 + r() * 0.1;
      const a = 0.14 + r() * 0.14;
      return [bump(TOP - d, w, a), bump(TOP + d, w, a)];
    },
  },
  {
    w: 0.9,
    make: (r) => [
      bump(TOP - 0.62, 0.36, 0.1 + r() * 0.05),
      bump(TOP + 0.62, 0.36, 0.1 + r() * 0.05),
      bump(TOP, 0.15, -0.14 - r() * 0.06),
      bump(BOTTOM, 0.34, 0.2 + r() * 0.12),
    ],
  },
  {
    w: 1.1,
    make: (r) => {
      const k = 5 + Math.floor(r() * 4);
      const a = 0.06 + r() * 0.06;
      return [(th) => a * Math.cos(k * (th - TOP))];
    },
  },
  {
    w: 1,
    make: (r) => {
      const k = 8 + Math.floor(r() * 4);
      const a = 0.045 + r() * 0.035;
      return [
        (th) => {
          const s = Math.sin(th);
          return s > 0.15 ? (a * Math.cos(k * th) + 0.08) * Math.min(1, (s - 0.15) * 3) : 0;
        },
      ];
    },
  },
  {
    w: 1,
    make: (r) => [
      bump(TOP + (r() < 0.5 ? -1 : 1) * (0.85 + r() * 0.45), 0.3 + r() * 0.15, 0.12 + r() * 0.1),
    ],
  },
  { w: 0.8, make: (r) => [bump(r() < 0.5 ? 0 : Math.PI, 0.42, -0.1 - r() * 0.05)] },
  {
    w: 0.8,
    make: (r) => {
      const a = 0.08 + r() * 0.06;
      return [bump(TOP, 0.13, a), bump(TOP - 0.48, 0.13, a), bump(TOP + 0.48, 0.13, a)];
    },
  },
  { w: 0.8, make: (r) => [bump(TOP + (r() - 0.5) * 0.9, 0.09 + r() * 0.04, 0.2 + r() * 0.14)] },
];

function pickFeature(r: () => number): Bump[] {
  const total = FEATURES.reduce((t, f) => t + f.w, 0);
  let x = r() * total;
  for (const feat of FEATURES) {
    x -= feat.w;
    if (x <= 0) return feat.make(r);
  }
  return [];
}

const BLOB_N = 72;

interface BlobParts {
  outline: readonly UPt[];
  /** Second-colour areas in unit space (crown, belly or spots), each a closed polygon. */
  tone: readonly (readonly UPt[])[];
}

const blobs = new Map<string, BlobParts>();

function inPolygon(p: readonly UPt[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i]!;
    const b = p[j]!;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

/* Keep the part of a polygon on the side of the line y = y0 + slope * x that `keep` names. */
function clipHalf(p: readonly UPt[], y0: number, slope: number, keep: "above" | "below"): UPt[] {
  const side = (q: UPt) => (keep === "above" ? y0 + slope * q[0] - q[1] : q[1] - y0 - slope * q[0]);
  const out: UPt[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % p.length]!;
    const sa = side(a);
    const sb = side(b);
    if (sa >= 0) out.push(a);
    if (sa >= 0 !== sb >= 0) {
      const t = sa / (sa - sb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** The outline (and two-tone areas) of a `blob` body, in unit space. */
function blobParts(spec: PolvoSpec): BlobParts {
  const key = JSON.stringify([
    spec.shape || spec.seed,
    spec.eyeK,
    spec.eyeYK,
    spec.faceX,
    spec.eyeTall,
    spec.tone,
    spec.quirks,
  ]);
  const hit = blobs.get(key);
  if (hit) return hit;
  const r = polvoRng(`${spec.shape || spec.seed}|blob`);
  const n = r() < 0.15 ? 3.2 + r() * 1.4 : 1.9 + r() * 0.8;
  const ax = 0.84 + r() * 0.22;
  const ay = 0.88 + r() * 0.18;
  const taper = (r() - 0.5) * 0.4;
  const wobbles: Bump[] = [0, 1].map(() => {
    const k = 2 + Math.floor(r() * 5);
    const a = r() * 0.05;
    const ph = r() * TAU;
    return (th: number) => a * Math.cos(k * th + ph);
  });
  const bumps = [...wobbles, ...pickFeature(r), ...(r() < 0.25 ? pickFeature(r) : [])];

  let pts: [number, number][] = [];
  for (let i = 0; i < BLOB_N; i++) {
    const th = (i / BLOB_N) * TAU;
    const c = Math.cos(th);
    const sn = Math.sin(th);
    const r0 = 1 / Math.pow(Math.pow(Math.abs(c) / ax, n) + Math.pow(Math.abs(sn) / ay, n), 1 / n);
    let x = r0 * c;
    const y = r0 * sn;
    x *= 1 + taper * y;
    const len = Math.hypot(x, y);
    const grow = bumps.reduce((t, b) => t + b(th), 0);
    const k = Math.max(0.3, len + grow) / len;
    pts.push([x * k, y * k]);
  }
  /* centre it and make its larger side span the whole box */
  const fit = (p: [number, number][]) => {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const [x, y] of p) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    const k = 2 / Math.max(x1 - x0, y1 - y0);
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    return p.map(([x, y]) => [(x - mx) * k, (y - my) * k] as [number, number]);
  };
  pts = fit(pts);
  /* the face's safe zone wins over the shape */
  const face = faceBox(spec);
  pts = pts.map(([x, y]) => {
    const th = Math.atan2(y, x);
    const d = safeRay(face, th);
    const len = Math.hypot(x, y);
    return len >= d ? [x, y] : [Math.cos(th) * d, Math.sin(th) * d];
  });
  let most = 0;
  for (const [x, y] of pts) most = Math.max(most, Math.abs(x), Math.abs(y));
  if (most > 1) pts = pts.map(([x, y]) => [x / most, y / most]);

  const tone: UPt[][] = [];
  const tr = polvoRng(`${spec.shape || spec.seed}|tone`);
  if (spec.tone === "crown") {
    const slope = (tr() - 0.5) * 0.3;
    const y0 = face.y0 - FACE_MARGIN - Math.abs(slope) * 0.9 - 0.02;
    if (y0 > -0.7) tone.push(clipHalf(pts, y0, slope, "above"));
  } else if (spec.tone === "belly") {
    const slope = (tr() - 0.5) * 0.24;
    const y0 = face.y1 + FACE_MARGIN + Math.abs(slope) * 0.9 + 0.02;
    if (y0 < 0.72) tone.push(clipHalf(pts, y0, slope, "below"));
  } else if (spec.tone === "spots") {
    const placed: [number, number, number][] = [];
    for (let tries = 0; tries < 60 && tone.length < 3; tries++) {
      const cx = (tr() - 0.5) * 1.8;
      const cy = (tr() - 0.5) * 1.8;
      const rad = 0.09 + tr() * 0.12;
      const clearFace =
        cx + rad < face.x0 - 0.03 || cx - rad > face.x1 + 0.03 || cy + rad < face.y0 - 0.03 || cy - rad > face.y1 + 0.03;
      const ring: UPt[] = [];
      for (let i = 0; i < 16; i++) ring.push([cx + Math.cos((i / 16) * TAU) * rad, cy + Math.sin((i / 16) * TAU) * rad]);
      const inside = ring.every(([x, y]) => inPolygon(pts, x * 1.08 - cx * 0.08, y * 1.08 - cy * 0.08));
      const apart = placed.every(([x, y, q]) => Math.hypot(x - cx, y - cy) > rad + q + 0.08);
      if (clearFace && inside && apart) {
        tone.push(ring);
        placed.push([cx, cy, rad]);
      }
    }
  }
  const parts: BlobParts = { outline: pts, tone };
  blobs.set(key, parts);
  return parts;
}

/** Polvo plus one agent per role, all from one seed. */
export function generatePolvoTeam(
  seed: string,
  roles: readonly PolvoRole[] = POLVO_ROLES,
): PolvoSpec[] {
  const taken: PolvoTaken = { colors: {}, names: {} };
  return [
    normalizePolvoSpec(POLVO),
    ...roles.map((role) => generatePolvoAgent(`${seed}:${role.id}`, role, taken)),
  ];
}

/* ------------------------------------------------------------------ */
/* 4. Geometry                                                         */
/* ------------------------------------------------------------------ */

type Pt = readonly [number, number];

interface HeadBox {
  head: PolvoHead;
  /** A blob body's outline in unit space, or null for a superellipse. */
  outline: readonly Pt[] | null;
  tone: readonly (readonly Pt[])[];
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  taper: number;
  n: number;
}

function headBox(spec: PolvoSpec, T: PolvoTierSpec, breath: number): HeadBox {
  const h = POLVO_HEADS[spec.head];
  const ry = T.head.ry * h.ry * (1 + breath);
  const bottom = T.head.cy + T.head.ry * h.ry;
  /* breathing squashes: a taller body is a little narrower, so it reads as soft, not as a zoom */
  const rx = T.head.rx * h.rx * (1 - breath * 0.7);
  const blob = spec.head === "blob" ? blobParts(spec) : null;
  return {
    head: spec.head,
    outline: blob?.outline ?? null,
    tone: blob?.tone ?? [],
    cx: T.head.cx,
    cy: bottom - ry,
    rx,
    ry,
    taper: h.taper,
    n: h.n,
  };
}

/* Where a ray from the body's centre at angle th leaves an outline shape (unit space). */
function outlineRay(o: readonly Pt[], th: number): Pt {
  const dx = Math.cos(th);
  const dy = Math.sin(th);
  let best = 0;
  for (let i = 0; i < o.length; i++) {
    const a = o[i]!;
    const b = o[(i + 1) % o.length]!;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = (a[0] * ey - a[1] * ex) / den;
    const u = (a[0] * dy - a[1] * dx) / den;
    if (t > best && u >= 0 && u <= 1) best = t;
  }
  return [dx * best, dy * best];
}

function superPoint(hb: HeadBox, th: number, grow = 0): Pt {
  const o = hb.outline;
  if (o) {
    const [ux, uy] = outlineRay(o, th);
    const len = Math.hypot(ux * hb.rx, uy * hb.ry) || 1;
    const k = (len + grow) / len;
    return [hb.cx + ux * hb.rx * k, hb.cy + uy * hb.ry * k];
  }
  const c = Math.cos(th);
  const s = Math.sin(th);
  const e = 2 / hb.n;
  const ux = (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), e);
  const uy = (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), e);
  const rx = (hb.rx + grow) * (1 + hb.taper * uy);
  return [hb.cx + rx * ux, hb.cy + (hb.ry + grow) * uy];
}

function closedPath(p: readonly Pt[]): string {
  const n = p.length;
  let d = `M${f((p[n - 1]![0] + p[0]![0]) / 2)} ${f((p[n - 1]![1] + p[0]![1]) / 2)}`;
  for (let i = 0; i < n; i++) {
    const a = p[i]!;
    const q = p[(i + 1) % n]!;
    d += `Q${f(a[0])} ${f(a[1])} ${f((a[0] + q[0]) / 2)} ${f((a[1] + q[1]) / 2)}`;
  }
  return `${d}Z`;
}

function openPath(p: readonly Pt[]): string {
  const n = p.length;
  let d = `M${f(p[0]![0])} ${f(p[0]![1])}`;
  for (let i = 1; i < n - 1; i++) {
    const a = p[i]!;
    const q = p[i + 1]!;
    d += `Q${f(a[0])} ${f(a[1])} ${f((a[0] + q[0]) / 2)} ${f((a[1] + q[1]) / 2)}`;
  }
  return `${d}L${f(p[n - 1]![0])} ${f(p[n - 1]![1])}`;
}

function headPath(hb: HeadBox): string {
  const o = hb.outline;
  if (o) return closedPath(o.map(([x, y]) => [hb.cx + x * hb.rx, hb.cy + y * hb.ry] as const));
  const pts: Pt[] = [];
  for (let i = 0; i < 28; i++) pts.push(superPoint(hb, (i / 28) * TAU));
  return closedPath(pts);
}

/* Nub lengths as a share of the body's half-height, and where they sit (degrees, 0 = right, 90 = down). */
const NUB_HAND = 0.2;
const NUB_FOOT = 0.13;
const NUB_HAND_AT = 22;
const NUB_FOOT_AT = 30;
const NUB_DROP = 30;
/* Nub thickness as a share of the tier's old tentacle width. */
const NUB_SW = 0.72;

/* One tentacle: a forward-kinematic chain. The curl lives in the last 55% of the arm. */
const ARM_N = 14;
const CURL0 = 0.45;
function armPoints(
  root: Pt,
  a0: number,
  bend: number,
  curl: number,
  len: number,
  swayAmp: number,
  swayPh: number,
  mirror: boolean,
): Pt[] {
  let x = root[0];
  let y = root[1];
  const pts: Pt[] = [[mirror ? 100 - x : x, y]];
  const step = len / ARM_N;
  for (let i = 1; i <= ARM_N; i++) {
    const s = (i - 0.5) / ARM_N;
    const c = s > CURL0 ? (s - CURL0) / (1 - CURL0) : 0;
    const ang = a0 + bend * s + curl * c * c + swayAmp * s * Math.sin(swayPh - s * 1.8);
    x += Math.cos(ang * DEG) * step;
    y += Math.sin(ang * DEG) * step;
    pts.push([mirror ? 100 - x : x, y]);
  }
  return pts;
}

function eyePath(cx: number, cy: number, w: number, h: number, rot: number): string {
  if (w < 0.02) return `M${f(cx)} ${f(cy)}h0.01`;
  const c = Math.cos(rot * DEG);
  const s = Math.sin(rot * DEG);
  const x0 = cx - w * c;
  const y0 = cy - w * s;
  const x1 = cx + w * c;
  const y1 = cy + w * s;
  const qx = cx + 2 * h * s;
  const qy = cy - 2 * h * c;
  return `M${f(x0)} ${f(y0)}Q${f(qx)} ${f(qy)} ${f(x1)} ${f(y1)}`;
}

/* Two cubic edges (top and bottom). Equal depths trace one line; unequal depths open a mouth. */
function mouthPath(cx: number, cy: number, w: number, top: number, bot: number): string {
  const k = w * 0.58;
  const a = 4 / 3;
  return (
    `M${f(cx - w)} ${f(cy)}` +
    `C${f(cx - k)} ${f(cy + a * top)} ${f(cx + k)} ${f(cy + a * top)} ${f(cx + w)} ${f(cy)}` +
    `C${f(cx + k)} ${f(cy + a * bot)} ${f(cx - k)} ${f(cy + a * bot)} ${f(cx - w)} ${f(cy)}Z`
  );
}

/** Accessory path data. `fill`, `thick` and `thin` take the page's text colour; `ink` is face ink. */
export interface PolvoAccessoryParts {
  fill: string;
  thick: string;
  thin: string;
  ink: string;
  thickW: number;
  thinW: number;
  inkW: number;
}

function ellipse(x: number, y: number, rx: number, ry: number): string {
  return `M${f(x - rx)} ${f(y)}a${f(rx)} ${f(ry)} 0 1 0 ${f(rx * 2)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-rx * 2)} 0Z`;
}
function ring(x: number, y: number, r: number): string {
  return `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(r * 2)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-r * 2)} 0`;
}
function leaf(x: number, y: number, dx: number, dy: number): string {
  return (
    `M${f(x)} ${f(y)}Q${f(x + dx * 0.15)} ${f(y + dy * 1.3)} ${f(x + dx)} ${f(y + dy)}` +
    `Q${f(x + dx * 0.75)} ${f(y + dy * -0.15)} ${f(x)} ${f(y)}Z`
  );
}

/* Half-width of the head at height y. */
function widthAt(hb: HeadBox, y: number): number {
  const o = hb.outline;
  if (o) {
    const yy = clamp((y - hb.cy) / hb.ry, -0.999, 0.999);
    let w = 0;
    for (let i = 0; i < o.length; i++) {
      const a = o[i]!;
      const b = o[(i + 1) % o.length]!;
      if ((a[1] - yy) * (b[1] - yy) > 0 || a[1] === b[1]) continue;
      const x = a[0] + ((yy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
      w = Math.max(w, Math.abs(x));
    }
    return w * hb.rx;
  }
  const uy = clamp((y - hb.cy) / hb.ry, -1, 1);
  const s = (uy < 0 ? -1 : 1) * Math.pow(Math.abs(uy), hb.n / 2);
  const c = Math.sqrt(Math.max(0, 1 - s * s));
  return hb.rx * (1 + hb.taper * uy) * Math.pow(c, 2 / hb.n);
}

/*
 * Glasses must stay on the face. The rings shrink until both sit inside the head at eye height,
 * and the eyes move to the ring centres, so a narrow head never gets lenses hanging off its sides.
 */
function glassesFit(
  T: PolvoTierSpec,
  hb: HeadBox,
  eyeY: number,
  gap: number,
): { r: number; gx: number } {
  const half = widthAt(hb, eyeY);
  const sw = T.line * 0.95;
  const bridge = T.line * 0.9;
  const margin = T.line * 0.5;
  let r = Math.min(T.eyeR * 2.75, (half - sw / 2 - margin - bridge) / 2);
  r = Math.max(r, T.eyeR * 1.6);
  let gx = Math.max(gap, r + bridge);
  const most = half - margin - sw / 2 - r;
  if (gx > most) gx = Math.max(r + bridge * 0.5, most);
  return { r, gx };
}

function accessory(
  spec: PolvoSpec,
  T: PolvoTierSpec,
  tier: PolvoTier,
  hb: HeadBox,
  eyeY: number,
  fit: { r: number; gx: number } | null,
): PolvoAccessoryParts {
  const out: PolvoAccessoryParts = {
    fill: "",
    thick: "",
    thin: "",
    ink: "",
    thickW: T.line * 2,
    thinW: T.line * 1.15,
    inkW: T.line * 0.95,
  };
  const a = spec.accessory;
  const cx = hb.cx;
  const top = hb.cy - hb.ry;
  if (a === "none") return out;

  if (a === "glasses") {
    if (tier === "tiny" || !fit) return out;
    const { r, gx } = fit;
    out.ink =
      ring(cx - gx, eyeY, r) +
      ring(cx + gx, eyeY, r) +
      `M${f(cx - gx + r)} ${f(eyeY - r * 0.25)}Q${f(cx)} ${f(eyeY - r * 0.75)} ${f(cx + gx - r)} ${f(eyeY - r * 0.25)}`;
    return out;
  }

  if (a === "cap") {
    const m = 0.52; /* how far down the dome the cap sits */
    const a0 = Math.PI + Math.asin(Math.pow(m, hb.n / 2));
    const a1 = TAU - Math.asin(Math.pow(m, hb.n / 2));
    const pts: Pt[] = [];
    for (let i = 0; i <= 14; i++) pts.push(superPoint(hb, lerp(a0, a1, i / 14), T.sw * 0.14));
    const yb = pts[0]![1];
    out.fill = `${openPath(pts)}Z`;
    out.thickW = T.line * 2.1;
    /* the brim never leaves the box, so a big-headed small avatar gets a shorter brim */
    const brimEnd = Math.min(pts[14]![0] + hb.rx * 0.42, 98 - out.thickW / 2);
    out.thick = `M${f(pts[0]![0] + T.line)} ${f(yb)}L${f(brimEnd)} ${f(yb)}`;
    return out;
  }

  if (a === "beret") {
    const bx = cx - hb.rx * 0.12;
    let by = top + hb.ry * 0.13;
    const brx = hb.rx * 0.98;
    const bry = hb.ry * 0.27;
    const rot = -11 * DEG;
    /* keep the raised side of the beret inside the box on tall heads */
    const rise = Math.sqrt(Math.pow(brx * Math.sin(rot), 2) + Math.pow(bry * Math.cos(rot), 2));
    by = Math.max(by, 1.5 + rise);
    const pts: Pt[] = [];
    for (let i = 0; i < 20; i++) {
      const th = (i / 20) * TAU;
      const ex = Math.cos(th) * brx;
      const ey = Math.sin(th) * bry * (Math.sin(th) > 0 ? 0.7 : 1);
      pts.push([
        bx + ex * Math.cos(rot) - ey * Math.sin(rot),
        by + ex * Math.sin(rot) + ey * Math.cos(rot),
      ]);
    }
    out.fill = closedPath(pts);
    if (tier !== "tiny") {
      out.thinW = T.line * 1.2;
      const stemY = by - bry * 0.9;
      const stem = Math.min(T.line * 1.9, stemY - 1.5 - out.thinW / 2);
      if (stem > 1) out.thin = `M${f(bx + 1.2)} ${f(stemY)}l${f(1.2)} ${f(-stem)}`;
    }
    return out;
  }

  if (a === "visor") {
    const vy = hb.cy - hb.ry * 0.36;
    const edge = widthAt(hb, vy);
    out.thickW = T.line * 1.7;
    out.thick = `M${f(cx - edge)} ${f(vy)}Q${f(cx)} ${f(vy - hb.ry * 0.16)} ${f(cx + edge)} ${f(vy)}`;
    const bw = edge * 0.86;
    const drop = hb.ry * 0.3;
    out.fill =
      `M${f(cx - bw)} ${f(vy - hb.ry * 0.02)}Q${f(cx)} ${f(vy - hb.ry * 0.14)} ${f(cx + bw)} ${f(vy - hb.ry * 0.02)}` +
      `Q${f(cx)} ${f(vy + drop * 2 - hb.ry * 0.14)} ${f(cx - bw)} ${f(vy - hb.ry * 0.02)}Z`;
    return out;
  }

  if (a === "headset") {
    const pts: Pt[] = [];
    out.thinW = T.line * 1.35;
    /* the band hugs the head; on a tall head it flattens rather than leave the box */
    for (let i = 0; i <= 14; i++) {
      const bp = superPoint(hb, lerp(Math.PI * 1.04, Math.PI * 1.96, i / 14), T.line * 0.9);
      pts.push([bp[0], Math.max(bp[1], out.thinW / 2 + 1)]);
    }
    out.thin = openPath(pts);
    const earY = hb.cy + hb.ry * 0.02;
    const earX = widthAt(hb, earY) + T.line * 0.6;
    const cup = hb.ry * 0.2;
    out.thickW = T.line * 2.5;
    out.thick =
      `M${f(cx - earX)} ${f(earY - cup)}v${f(cup * 2)}` +
      `M${f(cx + earX)} ${f(earY - cup)}v${f(cup * 2)}`;
    if (tier !== "tiny") {
      const my = hb.cy + hb.ry * 0.62;
      out.thin += `M${f(cx + earX)} ${f(earY + cup)}Q${f(cx + earX)} ${f(my)} ${f(cx + hb.rx * 0.5)} ${f(my)}`;
    }
    return out;
  }

  /* 'pencil' is not worn: it is held in a tentacle. See heldPencil(), called from polvoFrame(). */

  if (a === "sprout") {
    if (tier === "tiny") return out;
    /* smaller at small sizes, and rooted lower on a tall head so the leaves stay in the box */
    const sk = tier === "small" ? 0.62 : tier === "mid" ? 0.82 : 1;
    const sh = T.line * 3.2 * sk;
    const lw = T.line * 2.6 * sk;
    const sy = Math.max(top + T.line * 0.4, 1.5 + sh + lw * 0.75);
    out.thinW = T.line * 1.1;
    out.thin = `M${f(cx)} ${f(sy)}v${f(-sh)}`;
    out.fill = leaf(cx, sy - sh, -lw, -lw * 0.7) + leaf(cx, sy - sh, lw, -lw * 0.7);
    return out;
  }
  return out;
}

/*
 * The pencil is held, not worn. `grip` is the tip of the holding tentacle and `heading` the
 * direction that tip points. The tentacle tip sits on the pencil's lower third, like a hand on
 * a torch, so it stays in the tentacle in every pose and every frame. It is painted over the
 * tentacles and under the head. Its point always faces up and leans outward, more so when the
 * tentacle itself is vertical, so the two never lie on top of each other.
 * One fill in the page's text colour: eraser, a gap for the ferrule, body, sharpened point.
 */
function heldPencil(pencil: { len: number; thick: number }, grip: Pt, heading: number): string {
  const ax = (-90 + 24 * Math.abs(Math.sin(heading * DEG))) * DEG;
  const ux = Math.cos(ax);
  const uy = Math.sin(ax);
  const nx = -uy;
  const ny = ux;
  const half = pencil.len / 2;
  const h = pencil.thick / 2;
  /* the grip is 30% up from the eraser end, so the centre is 20% of the length past the tip */
  let cx = grip[0] + ux * pencil.len * 0.2;
  let cy = grip[1] + uy * pencil.len * 0.2;
  /* keep the whole pencil inside the 100 x 100 box */
  const lo = 2 + h;
  const hi = 98 - h;
  const ex = Math.abs(ux) * half;
  const ey = Math.abs(uy) * half;
  cx = clamp(cx, lo + ex, hi - ex);
  cy = clamp(cy, lo + ey, hi - ey);
  const pt = (t: number, s: number) => `${f(cx + ux * t + nx * s)} ${f(cy + uy * t + ny * s)}`;
  const t0 = -half;
  const er = pencil.thick * 0.85;
  const gapW = Math.max(1.5, pencil.thick * 0.3);
  const t1 = t0 + er + gapW;
  const t2 = half - pencil.thick * 1.35;
  const ch = h * 0.55;
  const blunt = h * 0.16;
  return (
    `M${pt(t0 + ch, h)}L${pt(t0 + er, h)}L${pt(t0 + er, -h)}L${pt(t0 + ch, -h)}` +
    `L${pt(t0, -h + ch)}L${pt(t0, h - ch)}Z` +
    `M${pt(t1, h)}L${pt(t2, h)}L${pt(half, blunt)}L${pt(half, -blunt)}L${pt(t2, -h)}L${pt(t1, -h)}Z`
  );
}

/**
 * Colour keys of a state glyph. `lime`, `limeRim`, `flame` and `ink` are the same in both themes;
 * `fg` and `bg` follow the page.
 */
export type PolvoGlyphColor = "none" | "lime" | "limeRim" | "flame" | "ink" | "fg" | "bg";

/** The CSS value of a glyph colour key. */
export function polvoGlyphColor(key: PolvoGlyphColor): string {
  switch (key) {
    case "none":
      return "none";
    case "lime":
      return "var(--polvo-char-lime)";
    case "limeRim":
      return "var(--polvo-char-lime-rim)";
    case "flame":
      return "var(--polvo-char-flame)";
    case "ink":
      return "var(--polvo-char-ink)";
    case "bg":
      return "var(--polvo-char-bg)";
    case "fg":
      return "var(--polvo-char-fg)";
  }
}

export interface PolvoGlyphLayer {
  d: string;
  fill: PolvoGlyphColor;
  stroke: PolvoGlyphColor;
  sw: number;
}

/** A state glyph: `a` is the flat fill under, `b` the mark. */
export interface PolvoGlyphParts {
  a: PolvoGlyphLayer | null;
  b: PolvoGlyphLayer;
}

/* rev winds the other way, so a second disc cuts a hole in the first */
function disc(x: number, y: number, r: number, rev = false): string {
  const s = rev ? " 0 1 1 " : " 0 1 0 ";
  return `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)}${s}${f(r * 2)} 0a${f(r)} ${f(r)}${s}${f(-r * 2)} 0Z`;
}

/* The three badges: the ones that ask you to react. Small avatars keep only these. */
const KEY_GLYPHS: ReadonlySet<PolvoGlyph> = new Set<PolvoGlyph>(["alert", "check", "cross"]);

/*
 * Where a glyph sits. A blob body is drawn well inside its tier's head box, so the box's corner
 * would leave the glyph floating: on a blob it sits just off the body's upper-left edge, a badge's
 * disc overlapping that edge by a fifth of its radius, so it reads as worn by the body at every
 * size. Under a wide hat (beret, headset) it moves further down the side, below the brim. The old
 * superellipse heads keep their place beside the box. Never past the drawing's edge.
 */
function glyphAnchor(T: PolvoTierSpec, hb: HeadBox, glyphU: number, wideHat: boolean): Pt {
  const min = 1.5 + 6.7 * glyphU;
  if (!hb.outline)
    return [
      Math.max(hb.cx - hb.rx - (T.glyphDx ?? 0) - (wideHat ? 3.5 : 0), min),
      T.glyphY ?? 0,
    ];
  const th = (wideHat ? -0.85 : -0.75) * Math.PI;
  const [ex, ey] = superPoint(hb, th);
  const out = 6.6 * glyphU * 0.8;
  return [Math.max(ex + Math.cos(th) * out, min), Math.max(ey + Math.sin(th) * out, min)];
}

/*
 * State glyphs: one small mark beside the head that names the state at a glance.
 * Two kinds. Marks say what the agent is doing and are drawn in the page text colour:
 *   thinking  three rising dots    working  two turning arcs    talking  a speech bubble    sleeping  two Zs
 * Badges ask you to react and are a flat disc with a mark on it:
 *   needs you  ink ! on lime    done  check on a text-colour disc    failed  ink x on flame
 * idle, happy, hello and listening have none.
 * Always at the upper screen-left corner: the raised arm, the cap brim and the held pencil are
 * all on the right, and the resting left curl stays below it.
 */
function glyphFor(
  name: PolvoGlyph,
  T: PolvoTierSpec,
  hb: HeadBox,
  pop: number,
  t: number | null,
  talk: number,
  wideHat: boolean,
): PolvoGlyphParts | null {
  const glyphU = T.glyphU ?? 1;
  let u = glyphU * pop;
  const lw = T.line * 0.95 * pop;
  const at = glyphAnchor(T, hb, glyphU, wideHat);
  const gx = at[0];
  let gy = at[1];
  const bob = t !== null ? Math.sin(t * 2.1) * 0.7 : 0;
  const P = (x: number, y: number) => `${f(gx + x * u)} ${f(gy + y * u)}`;

  if (name === "alert") {
    gy += t !== null ? -Math.abs(Math.sin(t * 3.2)) * 1.3 : 0;
    /* lime on paper is nearly invisible when the badge is 6 px wide, so it gets a darker lime rim */
    return {
      a: { d: disc(gx, gy, 6.1 * u), fill: "lime", stroke: "limeRim", sw: 1 * u },
      b: {
        d: `M${P(0, -3.5)}L${P(0, 0.7)}M${P(0, 3.7)}h0.01`,
        fill: "none",
        stroke: "ink",
        sw: 2.3 * u,
      },
    };
  }
  if (name === "check") {
    gy += bob * 0.6;
    return {
      a: { d: disc(gx, gy, 6.6 * u), fill: "fg", stroke: "none", sw: 0 },
      b: {
        d: `M${P(-3.1, 0.3)}L${P(-0.9, 2.5)}L${P(3.2, -2.4)}`,
        fill: "none",
        stroke: "bg",
        sw: 2.2 * u,
      },
    };
  }
  if (name === "cross") {
    /* no bob: a failure sits still once it has landed */
    return {
      a: { d: disc(gx, gy, 6.6 * u), fill: "flame", stroke: "none", sw: 0 },
      b: {
        d: `M${P(-2.5, -2.5)}L${P(2.5, 2.5)}M${P(2.5, -2.5)}L${P(-2.5, 2.5)}`,
        fill: "none",
        stroke: "ink",
        sw: 2.2 * u,
      },
    };
  }
  if (name === "dots") {
    const dots = [
      [4.2, 4.4, 1.15],
      [0.6, -0.2, 1.75],
      [-3.8, -4.4, 2.45],
    ] as const;
    let d = "";
    dots.forEach((dot, i) => {
      const up = t !== null ? -Math.max(0, Math.sin(t * 3 - i * 0.9)) * 1.5 : 0;
      d += disc(gx + dot[0] * u, gy + dot[1] * u + up, dot[2] * u);
    });
    return { a: null, b: { d, fill: "fg", stroke: "none", sw: 0 } };
  }
  if (name === "spin") {
    /* a thin ring with one heavy arc travelling round it: reads as "in progress" even when still */
    const a0 = t !== null ? (t * TAU) / 1.3 : -1.9;
    const r = 5.2 * u;
    const sweep = TAU * 0.3;
    const rw = 0.55 * u;
    return {
      a: {
        d: disc(gx, gy, r + rw) + disc(gx, gy, r - rw, true),
        fill: "fg",
        stroke: "none",
        sw: 0,
      },
      b: {
        d:
          `M${f(gx + Math.cos(a0) * r)} ${f(gy + Math.sin(a0) * r)}A${f(r)} ${f(r)} 0 0 1 ` +
          `${f(gx + Math.cos(a0 + sweep) * r)} ${f(gy + Math.sin(a0 + sweep) * r)}`,
        fill: "none",
        stroke: "fg",
        sw: lw * 1.25,
      },
    };
  }
  if (name === "zz") {
    const zs = [
      [2.6, 3.2, 4.2],
      [-2.6, -3.0, 6.2],
    ] as const;
    let d = "";
    zs.forEach((z, i) => {
      const s = z[2] * u;
      const zx = gx + z[0] * u + (t !== null ? Math.sin(t * 0.9 + i * 1.6) * 0.6 : 0);
      const zy = gy + z[1] * u + (t !== null ? Math.sin(t * 1.2 + i * 1.4) * 1.1 : 0);
      d += `M${f(zx - s / 2)} ${f(zy - s / 2)}h${f(s)}l${f(-s)} ${f(s)}h${f(s)}`;
    });
    return { a: null, b: { d, fill: "none", stroke: "fg", sw: lw * 0.85 } };
  }
  /* say: a speech bubble that swells a little with each syllable */
  u *= 1 + (talk > 0 ? talk * 0.1 : 0);
  gy += bob * 0.5;
  const rr = 2.6;
  return {
    a: null,
    b: {
      d:
        `M${P(-5.6 + rr, -5)}L${P(5.6 - rr, -5)}Q${P(5.6, -5)} ${P(5.6, -5 + rr)}` +
        `L${P(5.6, 2.6 - rr)}Q${P(5.6, 2.6)} ${P(5.6 - rr, 2.6)}L${P(4, 2.6)}L${P(5.2, 6.2)}L${P(0.4, 2.6)}` +
        `L${P(-5.6 + rr, 2.6)}Q${P(-5.6, 2.6)} ${P(-5.6, 2.6 - rr)}L${P(-5.6, -5 + rr)}Q${P(-5.6, -5)} ${P(-5.6 + rr, -5)}Z`,
      fill: "fg",
      stroke: "none",
      sw: 0,
    },
  };
}

/** Pop-in: 0..1 with a small overshoot. */
export function polvoEaseBack(x: number): number {
  if (x >= 1) return 1;
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const k = x - 1;
  return 1 + c3 * k * k * k + c1 * k * k;
}

/* ------------------------------------------------------------------ */
/* 5. Pose vector: every animatable number, so states blend            */
/* ------------------------------------------------------------------ */

/** Every number an expression sets, by name, so one state can blend into the next. */
export type PolvoPoseVector = Record<string, number>;

/** The pose an expression aims for, for one character at one size. */
export function polvoTarget(
  spec: PolvoSpec,
  tier: PolvoTier,
  expression: PolvoExpression,
): PolvoPoseVector {
  const T = POLVO_TIERS[tier];
  const e = POLVO_EXPRESSIONS[expression] ?? POLVO_EXPRESSIONS.idle;
  const v: PolvoPoseVector = {};
  for (let i = 0; i < 2; i++) {
    const eye = EYES[e.eyes[i]!];
    const side = i === 0 ? -1 : 1;
    v[`e${i}w`] = eye.w;
    v[`e${i}h`] = eye.h;
    v[`e${i}t`] = eye.t;
    v[`e${i}s`] = eye.s;
    v[`e${i}x`] = eye.x;
    v[`e${i}y`] = eye.y;
    v[`e${i}r`] = eye.r * side;
    let poseName = e.hands[i]!;
    /* the screen-right tentacle holds the pencil up instead of curling, typing or gesturing */
    if (
      i === 1 &&
      spec.accessory === "pencil" &&
      T.poses.hold &&
      (poseName === "rest" || poseName === "gesture" || poseName === "type")
    )
      poseName = "hold";
    const p = T.poses[poseName] ?? T.poses.rest;
    const curlK = poseName === "rest" || poseName === "gesture" ? spec.curlK : 1;
    v[`h${i}a`] = p.a0;
    v[`h${i}b`] = p.bend;
    v[`h${i}c`] = p.curl * curlK;
    v[`h${i}l`] = p.len;
  }
  /* the agent's own resting mouth stands in for the plain ones; `mv` fades a hidden mouth out */
  let mouthName = e.mouth;
  let mv = 1;
  if (mouthName === "smile" || mouthName === "flat" || mouthName === "tight") {
    if (spec.idleMouth === "none") mv = 0;
    else if (mouthName === "smile" && spec.idleMouth === "flat") mouthName = "flat";
    else if (mouthName === "smile" && spec.idleMouth === "small") mouthName = "snooze";
  }
  const m = MOUTHS[mouthName];
  v.mv = mv;
  v.mw = m.w * (mouthName === "smile" || mouthName === "wide" ? spec.mouthK : 1);
  v.mt = m.t;
  v.mb = m.b;
  v.mx = mouthName === "flat" && e.mouth === "smile" ? 0 : m.x;
  v.my = m.y;
  const brow = BROWS[expression] ?? [0, 0];
  v.br = brow[0];
  v.bs = brow[1];
  v.droop = e.droop;
  v.sway = e.sway;
  v.breath = e.breath;
  v.tilt = e.tilt;
  for (const k of Object.keys(v)) if (Number.isNaN(v[k])) v[k] = 0;
  return v;
}

/** Where the character is in time. A still pose is `polvoStaticClock()`. */
export interface PolvoClock {
  /** Seconds since the character appeared. */
  t: number;
  swayPh: number;
  /** 0 = eyes open, 1 = shut. */
  blink: number;
  /** Mouth openness 0..1 while speaking, or -1 when not. */
  talk: number;
  breathPh: number;
  /** false = one still pose per state. */
  motion: boolean;
  /** Glyph pop-in, 0..1 (may overshoot a little). Default 1. */
  pop?: number;
  /** Where it is looking: x right, y down, each -1..1. The eyes go there and the body leans a little. */
  look?: PolvoGaze;
  /** How far each hand ([screen-left, screen-right]) has turned toward something near it. */
  reach?: readonly [PolvoReach, PolvoReach];
  /** A small hop: how far off the ground it is now, in drawing units (0 = standing). */
  hop?: number;
}

/** A direction to look in: x right, y down, each -1..1. [0, 0] is straight ahead. */
export type PolvoGaze = readonly [number, number];

/** One hand turning toward a point: 0 = its own pose, 1 = pointing along `angle` (degrees). */
export interface PolvoReach {
  amount: number;
  /** In the arm's own space: 0 points away from the body, 90 down, -90 up. */
  angle: number;
}

export function polvoStaticClock(): PolvoClock {
  return { t: 0.2, swayPh: 0, blink: 0, talk: -1, breathPh: 0, motion: false };
}

/**
 * Where to look for a point in the drawing's own 100 x 100 space (it may lie outside it, like a
 * cursor elsewhere on the page). Close to the face the look is slight; far away it is full.
 */
export function polvoGaze(tier: PolvoTier, point: readonly [number, number]): PolvoGaze {
  const head = POLVO_TIERS[tier].head;
  const dx = point[0] - head.cx;
  const dy = point[1] - head.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.001) return [0, 0];
  const k = clamp(dist / 70, 0, 1) / dist;
  return [dx * k, dy * k];
}

/**
 * Which hand turns toward a point, and how much. Only the hand on the point's side moves, and
 * only when the point is within `radius` of where that hand starts; the other stays at rest.
 */
export function polvoReachFor(
  tier: PolvoTier,
  point: readonly [number, number],
  radius = 85,
): [PolvoReach, PolvoReach] {
  const root = POLVO_TIERS[tier].hand.root;
  const side = point[0] < 50 ? 0 : 1;
  /* arms are written for the screen-right side and mirrored, so mirror the point for the left */
  const dx = (side === 0 ? 100 - point[0] : point[0]) - root[0];
  const dy = point[1] - root[1];
  const near = clamp(1 - Math.hypot(dx, dy) / radius, 0, 1);
  const out: [PolvoReach, PolvoReach] = [
    { amount: 0, angle: 0 },
    { amount: 0, angle: 0 },
  ];
  out[side] = {
    /* ease in and out, so a hand neither snaps up at the edge nor locks on at the centre */
    amount: near * near * (3 - 2 * near),
    /* an arm does not fold back through its own body */
    angle: clamp(Math.atan2(dy, dx) / DEG, -100, 125),
  };
  return out;
}

export interface PolvoFrameOptions {
  /** Head and eyes only: no tentacles, mouth, accessory or glyph. */
  quiet?: boolean;
  /** false hides the mouth (the 16 px icon). */
  mouth?: boolean;
  /** false hides the state glyph. */
  glyph?: boolean;
}

/** Everything to paint for one frame. All arms are one path, so the body is two elements. */
export interface PolvoFrame {
  transform: string;
  /** The body colour as the spec gives it: a `PolvoColorId` or a CSS colour. */
  color: string;
  /** Tentacle stroke width. */
  sw: number;
  arms: string;
  /** The nubs' colour: the body's, or its second colour for a "nubs" two-tone. */
  armsColor: string;
  /** Second-colour areas painted over the body. */
  tone: string;
  color2: string;
  /** Cheek blush (filled), freckles and mole (dots), brows (strokes). */
  blush: string;
  marks: { d: string; sw: number };
  brow: { d: string; sw: number };
  /** The held pencil, painted over the arms and under the head. */
  back: string;
  head: string;
  acc: PolvoAccessoryParts;
  eyes: readonly [{ d: string; sw: number }, { d: string; sw: number }];
  mouth: { d: string; sw: number } | null;
  glyph: PolvoGlyphParts | null;
}

const num = (v: PolvoPoseVector, key: string): number => v[key] ?? 0;

/** One frame: a spec, a tier, the expression being shown, its (possibly blending) pose and a clock. */
export function polvoFrame(
  spec: PolvoSpec,
  tier: PolvoTier,
  expression: PolvoExpression,
  v: PolvoPoseVector,
  clock: PolvoClock,
  opts: PolvoFrameOptions = {},
): PolvoFrame {
  const T = POLVO_TIERS[tier];
  const motion = clock.motion;
  const t = clock.t;
  const breath = motion ? 0.012 * num(v, "breath") * Math.sin(clock.breathPh) : 0;
  const hb = headBox(spec, T, breath);
  const quiet = opts.quiet === true;

  /* dynamic, per-expression motion layered on the blended pose */
  const hA = [num(v, "h0a"), num(v, "h1a")];
  const hB = [num(v, "h0b"), num(v, "h1b")];
  const hC = [num(v, "h0c"), num(v, "h1c")];
  const hL = [num(v, "h0l"), num(v, "h1l")];
  let bounce = 0;
  let bob = 0;
  const dynT = motion ? t : 0.2;
  if (expression === "needs") {
    hA[1]! += 6 * Math.sin((dynT * TAU) / 1.7);
    hB[1]! += 6 * Math.sin((dynT * TAU) / 1.7 + 1);
  }
  if (expression === "hello") {
    hA[1]! += 11 * Math.sin((dynT * TAU) / 0.55);
    hB[1]! += 10 * Math.sin((dynT * TAU) / 0.55 + 0.8);
  }
  if (expression === "talking") hA[1]! += 7 * Math.sin((dynT * TAU) / 1.1);
  if (expression === "working") {
    hC[0]! += 34 * Math.sin((dynT * TAU) / 0.34);
    hC[1]! += 34 * Math.sin((dynT * TAU) / 0.34 + Math.PI);
    if (motion) bob = 0.5 * Math.sin((dynT * TAU) / 0.34);
  }
  if (expression === "happy" && motion) bounce = -Math.abs(Math.sin((dynT * TAU) / 1.3)) * 3;

  /* attention: a hand turns toward something near it, the body hops, the face follows a look.
     All three are absent in a still pose, so a state's still drawing never depends on them. */
  const look: PolvoGaze = motion && clock.look ? clock.look : [0, 0];
  if (motion && clock.reach) {
    for (let side = 0; side < 2; side++) {
      const r = clock.reach[side as 0 | 1];
      if (r.amount <= 0.001) continue;
      hA[side] = lerp(hA[side]!, r.angle, r.amount);
      hB[side] = lerp(hB[side]!, 12, r.amount);
      hC[side] = lerp(hC[side]!, -18, r.amount);
      hL[side] = hL[side]! * (1 + 0.08 * r.amount);
    }
  }
  if (motion && clock.hop) bounce -= clock.hop;

  /*
   * Nubs, not tentacles: two little hands on the sides and two feet underneath, each rooted on
   * the body's real edge (so a heart, a mushroom or a cloud gets them where it has sides and a
   * bottom) and only a fraction of the old arm length. The hand nubs still take the state's pose:
   * raised when it needs you, up in a vee when done, drooping when it failed, tapping at work.
   */
  let arms = "";
  let back = "";
  if (!quiet) {
    const ph = clock.swayPh;
    const sway = motion ? num(v, "sway") : 0;
    const droop = num(v, "droop");
    const restLen = T.poses.rest.len;
    const handLen = hb.ry * NUB_HAND;
    const footLen = hb.ry * NUB_FOOT;
    const inset = T.sw * NUB_SW * 0.6;
    const rootAt = (deg: number): Pt => {
      const p = superPoint(hb, deg * DEG, -inset);
      return [p[0], p[1]];
    };
    for (let side = 0; side < 2; side++) {
      const mirror = side === 0;
      const phase = spec.phase * TAU + side * 1.7;
      /* roots are worked out for the screen-right side and mirrored, like the arms always were */
      const handRoot = rootAt(NUB_HAND_AT);
      const hp = armPoints(
        handRoot,
        /* a nub at rest hangs down and out; poses still lift it from there */
        hA[side]! + NUB_DROP,
        hB[side]! * 0.5,
        hC[side]! * 0.35,
        handLen * (hL[side]! / restLen),
        T.swayHand * sway * 1.6,
        ph + phase,
        mirror,
      );
      arms += openPath(hp);
      if (side === 1 && spec.accessory === "pencil" && T.pencil) {
        const tip = hp[ARM_N]!;
        const prev = hp[ARM_N - 2]!;
        back = heldPencil(T.pencil, tip, Math.atan2(tip[1] - prev[1], tip[0] - prev[0]) / DEG);
      }
      const footRoot = rootAt(90 - NUB_FOOT_AT * spec.spread);
      const a0 = lerp(90 - 28 * spec.spread, 88, droop);
      arms += openPath(
        armPoints(footRoot, a0, 0, -10, footLen, T.swayLeg * sway * 1.4, ph + phase + 1.3, mirror),
      );
    }
  }

  /* face */
  const eyeY = hb.cy + hb.ry * (T.eyeY + spec.eyeYK);
  const faceDx = spec.faceX * hb.rx * 0.5;
  const eyeR = T.eyeR * spec.eyeK;
  /* the resting gaze holds in a still pose too, so two agents at rest do not stare the same way */
  const restLook: PolvoGaze = [spec.gazeX, spec.gazeY];
  const lookE: PolvoGaze = [
    clamp(look[0] + restLook[0] * (1 - Math.abs(look[0])), -1, 1),
    clamp(look[1] + restLook[1] * (1 - Math.abs(look[1])), -1, 1),
  ];
  let gap = T.gap * spec.gapK;
  let fit: { r: number; gx: number } | null = null;
  if (spec.accessory === "glasses" && tier !== "tiny" && !quiet) {
    fit = glassesFit(T, hb, eyeY, gap);
    gap = fit.gx;
  }
  const blink = clock.blink || 0;
  const eye = (i: 0 | 1): { d: string; sw: number } => {
    const p = `e${i}`;
    const dotK = num(v, `${p}t`);
    const thick = dotK * (1 - blink);
    const w = lerp(num(v, `${p}w`), Math.max(num(v, `${p}w`), 0.95), blink * dotK);
    const h = num(v, `${p}h`);
    const ex =
      hb.cx + faceDx + (i === 0 ? -gap : gap) * spec.eyeK ** 0.5 + (num(v, `${p}x`) + lookE[0] * 0.75) * eyeR;
    const ey = eyeY + (num(v, `${p}y`) + lookE[1] * 0.55) * eyeR;
    /* a pill eye is a short vertical stroke; it only shows while the eye is an open dot */
    const tall = spec.eyeTall * thick * eyeR * num(v, `${p}s`);
    if (tall > 0.05 && w < 0.02)
      return {
        d: `M${f(ex)} ${f(ey - tall / 2)}v${f(tall)}`,
        sw: lerp(T.line, 2 * eyeR * num(v, `${p}s`), thick),
      };
    return {
      d: eyePath(ex, ey, w * eyeR, h * eyeR, num(v, `${p}r`)),
      sw: lerp(T.line, 2 * eyeR * num(v, `${p}s`), thick),
    };
  };

  /* quirks: blush and freckles sit on the cheeks, brows over the eyes; all follow the face */
  const has = (q: PolvoQuirk) => !quiet && spec.quirks.includes(q);
  const eyeAt = (i: 0 | 1): Pt => [
    hb.cx + faceDx + (i === 0 ? -gap : gap) * spec.eyeK ** 0.5 + lookE[0] * 0.75 * eyeR,
    eyeY + lookE[1] * 0.55 * eyeR,
  ];
  let blushD = "";
  let marksD = "";
  let browD = "";
  if (has("blush") || has("freckles")) {
    for (const i of [0, 1] as const) {
      const [ex, ey] = eyeAt(i);
      const out = i === 0 ? -1 : 1;
      const cx = ex + out * eyeR * 0.95;
      const cy = ey + eyeR * 2.05;
      if (has("blush")) blushD += ellipse(cx, cy, eyeR * 1.3, eyeR * 0.78);
      if (has("freckles") && tier !== "tiny")
        for (const [dx, dy] of [
          [-0.75, 0.05],
          [0.05, -0.4],
          [0.7, 0.2],
        ] as const)
          marksD += `M${f(cx + dx * eyeR * out)} ${f(cy + dy * eyeR)}h0.01`;
    }
  }
  if (has("mole") && tier !== "tiny") {
    const [ex, ey] = eyeAt(spec.phase < 0.5 ? 0 : 1);
    marksD += `M${f(ex + (spec.phase < 0.5 ? -1 : 1) * eyeR * 0.6)} ${f(ey + eyeR * 3.1)}h0.01`;
  }
  const pillUp = spec.eyeTall * eyeR * 0.5;
  const browY = (ey: number) => ey - eyeR * (1.75 + num(v, "br")) - pillUp;
  if (has("monobrow")) {
    const [lx, ly] = eyeAt(0);
    const [rx2] = eyeAt(1);
    const y = browY(ly);
    const dip = num(v, "bs") * 0.04 * eyeR;
    browD = `M${f(lx - eyeR * 1.2)} ${f(y + dip)}Q${f((lx + rx2) / 2)} ${f(y - eyeR * 0.5 - dip * 2)} ${f(rx2 + eyeR * 1.2)} ${f(y + dip)}`;
  } else if (has("brows")) {
    for (const i of [0, 1] as const) {
      const [ex, ey] = eyeAt(i);
      const out = i === 0 ? -1 : 1;
      const y = browY(ey);
      const tilt = (num(v, "bs") * DEG) * 1;
      const half = eyeR * 1.05;
      /* + slant lifts the inner end: worried; - lowers it: focused */
      browD += `M${f(ex - out * half)} ${f(y - Math.sin(tilt) * half)}L${f(ex + out * half)} ${f(y + Math.sin(tilt) * half * 0.6)}`;
    }
  }

  let mouth: PolvoFrame["mouth"] = null;
  const mv = clock.talk >= 0 ? 1 : num(v, "mv");
  if (!quiet && opts.mouth !== false && mv > 0.08) {
    let mw = num(v, "mw") * mv;
    let mt = num(v, "mt");
    let mb = num(v, "mb");
    if (clock.talk >= 0) {
      const a = clock.talk;
      mw = lerp(0.85, 0.7, a);
      mt = lerp(0.6, -0.1, a);
      mb = lerp(0.6, 3.1, a);
    }
    mouth = {
      d: mouthPath(
        hb.cx + faceDx + num(v, "mx") * T.mouthW + lookE[0] * 0.4 * T.eyeR,
        eyeY + hb.ry * (T.mouthY - T.eyeY) * 0.62 + num(v, "my") * T.depth + lookE[1] * 0.3 * T.eyeR,
        mw * T.mouthW,
        mt * T.depth,
        mb * T.depth,
      ),
      sw: T.line,
    };
  }

  const acc: PolvoAccessoryParts = quiet
    ? { fill: "", thick: "", thin: "", ink: "", thickW: 1, thinW: 1, inkW: 1 }
    : accessory(spec, T, tier, hb, eyeY, fit);

  let glyph: PolvoGlyphParts | null = null;
  const gname = (POLVO_EXPRESSIONS[expression] ?? POLVO_EXPRESSIONS.idle).glyph;
  if (
    gname &&
    !quiet &&
    opts.glyph !== false &&
    T.glyphs &&
    (T.glyphs === "all" || KEY_GLYPHS.has(gname))
  ) {
    const pop = clock.pop ?? 1;
    if (pop > 0.03)
      glyph = glyphFor(
        gname,
        T,
        hb,
        pop,
        motion ? t : null,
        clock.talk,
        spec.accessory === "beret" || spec.accessory === "headset",
      );
  }

  return {
    transform: `translate(${f(look[0] * 0.9)} ${f(bounce + bob)}) rotate(${f(num(v, "tilt") + spec.tiltK + look[0] * 2.4)} 50 ${f(hb.cy + hb.ry)})`,
    color: spec.color,
    sw: T.sw * NUB_SW,
    arms,
    armsColor: spec.tone === "nubs" && spec.color2 ? spec.color2 : spec.color,
    tone: hb.tone.map((poly) => closedPath(poly.map(([x, y]) => [hb.cx + x * hb.rx, hb.cy + y * hb.ry] as const))).join(""),
    color2: spec.color2,
    blush: blushD,
    marks: { d: marksD, sw: eyeR * 0.5 },
    brow: { d: browD, sw: T.line * 1.05 },
    back,
    head: headPath(hb),
    acc,
    eyes: [eye(0), eye(1)],
    mouth,
    glyph,
  };
}

/** A still frame of an expression: what the character looks like with motion off. */
export function polvoStillFrame(
  spec: PolvoSpec,
  tier: PolvoTier,
  expression: PolvoExpression,
  opts: PolvoFrameOptions & { talk?: number } = {},
): PolvoFrame {
  const clock = polvoStaticClock();
  if (typeof opts.talk === "number") clock.talk = opts.talk;
  return polvoFrame(spec, tier, expression, polvoTarget(spec, tier, expression), clock, opts);
}

/* ------------------------------------------------------------------ */
/* 6. Speech: text -> mouth                                            */
/* ------------------------------------------------------------------ */

/** A spoken line as mouth openness over time. */
export interface PolvoSpeech {
  /** [time in seconds, openness 0..1], in order. */
  keys: ReadonlyArray<readonly [number, number]>;
  /** When each word starts, in seconds. */
  words: readonly number[];
  total: number;
}

const VOWEL: Readonly<Record<string, number>> = { a: 1, e: 0.62, i: 0.5, o: 0.86, u: 0.55, y: 0.5 };

/** text -> mouth openness keyframes. One open/close per vowel group; pauses on punctuation. */
export function polvoSpeech(text: string): PolvoSpeech {
  const words = String(text).split(/\s+/).filter(Boolean);
  const keys: Array<readonly [number, number]> = [[0, 0]];
  const starts: number[] = [];
  let t = 0.12;
  for (const raw of words) {
    starts.push(t);
    const word = raw.toLowerCase();
    const groups = word.match(/[aeiouy]+/g) ?? ["e"];
    for (const group of groups) {
      const open = VOWEL[group.charAt(0)] ?? 0.6;
      keys.push([t + 0.06, open]);
      keys.push([t + 0.15, 0.16]);
      t += 0.17;
    }
    keys.push([t + 0.03, 0]);
    t += 0.07;
    if (/[,;:]$/.test(word)) t += 0.16;
    if (/[.!?]$/.test(word)) t += 0.26;
  }
  keys.push([t + 0.1, 0]);
  return { keys, words: starts, total: t + 0.25 };
}

/** Mouth openness at time `t` of a spoken line. */
export function polvoSpeechAt(speech: PolvoSpeech, t: number): number {
  const keys = speech.keys;
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i]!;
    if (t <= b[0]) {
      const a = keys[i - 1]!;
      return lerp(a[1], b[1], clamp((t - a[0]) / Math.max(0.0001, b[0] - a[0]), 0, 1));
    }
  }
  return 0;
}
