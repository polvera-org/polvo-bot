/*
 * The Polvo character engine: the part that moves. A `PolvoState` is everything one live character
 * remembers between frames (its blending pose, blink, breath, the line it is speaking); the
 * functions that advance it are pure, so they can be tested without a browser. `createPolvoLive`
 * ties a state to a painter and to one shared animation frame loop that only does work for
 * characters that are on screen.
 */
import {
  POLVO_EXPRESSIONS,
  polvoEaseBack,
  polvoFrame,
  polvoGaze,
  polvoReachFor,
  polvoRng,
  polvoSpeech,
  polvoSpeechAt,
  polvoTarget,
  type PolvoExpression,
  type PolvoFrame,
  type PolvoFrameOptions,
  type PolvoGaze,
  type PolvoGlyph,
  type PolvoPoseVector,
  type PolvoReach,
  type PolvoSpec,
  type PolvoSpeech,
  type PolvoTier,
} from "./engine.js";

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

/** How long a hop lasts, and how high it goes (drawing units). */
const HOP_SECONDS = 0.42;
const HOP_HEIGHT = 4.2;
/** How fast the mouth follows a voice's loudness (seconds): it opens quickly and closes more slowly. */
const LEVEL_OPEN = 0.05;
const LEVEL_CLOSE = 0.12;
const AHEAD: PolvoGaze = [0, 0];
const noReach = (): [PolvoReach, PolvoReach] => [
  { amount: 0, angle: 0 },
  { amount: 0, angle: 0 },
];
/** A hand only turns toward the cursor while it has nothing else to do. */
const FREE_HANDS: ReadonlySet<PolvoExpression> = new Set<PolvoExpression>(["idle", "happy"]);

export interface PolvoSayOptions {
  /** Wave while speaking (the greeting) instead of gesturing. */
  wave?: boolean;
  /** Called as each word starts, with its index. With motion off, all at once. */
  onWord?: (index: number) => void;
  onEnd?: () => void;
}

/** Everything one live character remembers between frames. */
export interface PolvoState {
  spec: PolvoSpec;
  tier: PolvoTier;
  opts: PolvoFrameOptions;
  /** The expression on screen now (speaking swaps it for a while). */
  expr: PolvoExpression;
  /** The expression it goes back to after speaking. */
  base: PolvoExpression;
  t: number;
  swayPh: number;
  breathPh: number;
  blink: number;
  nextBlink: number;
  blinkT: number;
  talk: number;
  talkLine: PolvoSpeech | null;
  talkT: number;
  talkWord: number;
  /**
   * The loudness of a voice driving the mouth, 0..1, or null when nothing drives it. While a line
   * of text is spoken (`talkLine`), the text drives the mouth instead.
   */
  level: number | null;
  onWord: ((index: number) => void) | null;
  onEnd: (() => void) | null;
  /** The pose right now: it chases the expression's target, so states blend. */
  v: PolvoPoseVector;
  glyphName: PolvoGlyph | undefined;
  /** Seconds since the current glyph appeared (drives its pop-in). */
  glyphT: number;
  rng: () => number;
  /** Where the eyes are now. It chases the pointer, else a glance, else straight ahead. */
  look: PolvoGaze;
  /** What the pointer asks it to look at and reach for, or null when there is no pointer. */
  pointer: { look: PolvoGaze; reach: [PolvoReach, PolvoReach] } | null;
  /** A look it took by itself, and when (in `t`) it ends. */
  glance: PolvoGaze;
  glanceUntil: number;
  /** When (in `t`) it next glances somewhere by itself, so an avatar at rest is not a statue. */
  nextGlance: number;
  /** The glance under way is its own idea, not asked for: it is drawn smoothly but does not keep it awake. */
  selfGlance: boolean;
  /** How far each hand has turned toward the pointer. */
  reach: [PolvoReach, PolvoReach];
  /** Seconds into a hop, or -1. */
  hopT: number;
  /** When (in `t`) a passing emote ends and the base expression returns. 0 = none. */
  emoteUntil: number;
}

export function createPolvoState(
  spec: PolvoSpec,
  tier: PolvoTier,
  expression: PolvoExpression = "idle",
  opts: PolvoFrameOptions = {},
): PolvoState {
  const rng = polvoRng(`${spec.seed}|live`);
  return {
    spec,
    tier,
    opts,
    expr: expression,
    base: expression,
    t: 0,
    swayPh: rng() * TAU,
    breathPh: rng() * TAU,
    blink: 0,
    nextBlink: 0.8 + rng() * 3,
    blinkT: -1,
    talk: -1,
    talkLine: null,
    talkT: 0,
    talkWord: -1,
    level: null,
    onWord: null,
    onEnd: null,
    v: polvoTarget(spec, tier, expression),
    glyphName: POLVO_EXPRESSIONS[expression].glyph,
    glyphT: 1,
    rng,
    look: AHEAD,
    pointer: null,
    glance: AHEAD,
    glanceUntil: 0,
    nextGlance: 1.5 + rng() * 4,
    selfGlance: false,
    reach: noReach(),
    hopT: -1,
    emoteUntil: 0,
  };
}

/** Drop everything it was attending to: eyes ahead, hands back, feet on the ground. */
export function settlePolvo(state: PolvoState): void {
  state.pointer = null;
  state.look = AHEAD;
  state.glanceUntil = 0;
  state.reach = noReach();
  state.hopT = -1;
  state.level = null;
  if (!state.talkLine) state.talk = -1;
  if (state.emoteUntil > 0 && !state.talkLine) state.expr = state.base;
  state.emoteUntil = 0;
}

/**
 * Something to attend to, in the drawing's own 100 x 100 space (a cursor may be far outside
 * it). The eyes follow it and the nearer hand turns toward it when it is close. null = nothing.
 */
export function attendPolvo(state: PolvoState, point: readonly [number, number] | null): void {
  state.pointer = point
    ? { look: polvoGaze(state.tier, point), reach: polvoReachFor(state.tier, point) }
    : null;
}

/** Look somewhere by itself for a moment, unless a pointer already has its attention. */
export function glancePolvo(state: PolvoState, to: PolvoGaze, seconds: number): void {
  state.glance = to;
  state.glanceUntil = state.t + seconds;
  state.selfGlance = false;
}

/** Show another expression for a moment, then go back. A spoken line is never interrupted. */
export function emotePolvo(state: PolvoState, expression: PolvoExpression, seconds: number): void {
  if (state.talkLine) return;
  state.expr = expression;
  state.emoteUntil = state.t + seconds;
}

/** One small hop. A hop already in the air is left to land. */
export function hopPolvo(state: PolvoState): void {
  if (state.hopT < 0) state.hopT = 0;
}

/** Blink now, if the eyes are open. */
export function blinkPolvo(state: PolvoState): void {
  if (state.blinkT < 0) state.blinkT = 0;
}

/** Jump straight to the current expression's pose (no blend). */
export function snapPolvo(state: PolvoState): void {
  state.v = polvoTarget(state.spec, state.tier, state.expr);
  state.blink = 0;
  state.blinkT = -1;
}

/** End a spoken line now: every remaining word is reported, then the end, once. */
export function finishPolvoSpeech(state: PolvoState): void {
  const line = state.talkLine;
  if (!line) return;
  const { onWord, onEnd } = state;
  state.talkLine = null;
  state.talk = -1;
  state.expr = state.base;
  state.onWord = null;
  state.onEnd = null;
  if (onWord) for (let w = state.talkWord + 1; w < line.words.length; w++) onWord(w);
  if (onEnd) onEnd();
}

/** Start speaking a line. The mouth follows the vowels as `advancePolvo` runs. */
export function startPolvoSpeech(state: PolvoState, text: string, o: PolvoSayOptions = {}): void {
  finishPolvoSpeech(state);
  state.emoteUntil = 0;
  state.talkLine = polvoSpeech(text);
  state.talkT = 0;
  state.talkWord = -1;
  state.onWord = o.onWord ?? null;
  state.onEnd = o.onEnd ?? null;
  state.expr = o.wave ? "hello" : "talking";
}

/**
 * Drive the mouth from a voice's loudness: 0 is silent, 1 as loud as it gets. Values outside are
 * clamped and anything that is not a number is 0. null hands the mouth back (it closes).
 */
export function levelPolvo(state: PolvoState, level: number | null): void {
  state.level =
    level === null ? null : Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

/** Move a character `dt` seconds on: blend the pose, sway, breathe, blink, speak. */
export function advancePolvo(state: PolvoState, dt: number): void {
  /* a passing emote ends by itself */
  if (state.emoteUntil > 0 && state.t >= state.emoteUntil && !state.talkLine) {
    state.emoteUntil = 0;
    state.expr = state.base;
  }

  /* attention: the eyes chase the pointer (else a glance, else straight ahead), and a hand
     that has nothing else to do turns toward a pointer that is close */
  if (!state.pointer && state.t >= state.nextGlance && state.t >= state.glanceUntil) {
    const r = state.rng;
    /* a quick look aside now and then, sometimes a long one, sometimes back to centre */
    glancePolvo(state, r() < 0.25 ? AHEAD : [(r() - 0.5) * 1.6, (r() - 0.5) * 0.9], 0.6 + r() * 1.6);
    state.selfGlance = true;
    state.nextGlance = state.glanceUntil + 1.2 + r() * 4.5;
  }
  const to = state.pointer?.look ?? (state.t < state.glanceUntil ? state.glance : AHEAD);
  const lookK = 1 - Math.exp(-dt / 0.16);
  state.look = [lerp(state.look[0], to[0], lookK), lerp(state.look[1], to[1], lookK)];
  const free = FREE_HANDS.has(state.expr) && !state.talkLine;
  const reachK = 1 - Math.exp(-dt / 0.14);
  for (let side = 0; side < 2; side++) {
    const now = state.reach[side as 0 | 1];
    const want = free && state.pointer ? state.pointer.reach[side as 0 | 1] : null;
    const amount = lerp(now.amount, want?.amount ?? 0, reachK);
    /* a hand that was at rest starts out already pointing the right way */
    const angle =
      want && want.amount > 0.001
        ? now.amount < 0.02
          ? want.angle
          : lerp(now.angle, want.angle, reachK)
        : now.angle;
    state.reach[side as 0 | 1] = { amount: amount < 0.001 ? 0 : amount, angle };
  }
  if (state.hopT >= 0) {
    state.hopT += dt;
    if (state.hopT >= HOP_SECONDS) state.hopT = -1;
  }

  const e = POLVO_EXPRESSIONS[state.expr];
  const target = polvoTarget(state.spec, state.tier, state.expr);
  const k = 1 - Math.exp(-dt / 0.11);
  for (const key of Object.keys(target)) {
    const to = target[key]!;
    state.v[key] = lerp(state.v[key] ?? to, to, k);
  }
  state.t += dt;
  state.swayPh += ((dt * TAU) / 3.8) * e.speed;
  /* a new state's glyph pops in; the same glyph carried across states does not replay */
  if (e.glyph !== state.glyphName) {
    state.glyphName = e.glyph;
    state.glyphT = 0;
  }
  state.glyphT += dt;
  state.breathPh += (dt * TAU) / (state.expr === "sleeping" ? 5.2 : 3.4);

  /* blink: only when both eyes are open dots */
  const open = (state.v.e0t ?? 0) > 0.8 && (state.v.e1t ?? 0) > 0.8;
  if (state.blinkT >= 0) {
    state.blinkT += dt;
    const b = state.blinkT / 0.16;
    state.blink = b >= 1 ? 0 : 1 - Math.abs(b * 2 - 1);
    if (b >= 1) {
      state.blinkT = -1;
      state.nextBlink = state.t + 2.6 + state.rng() * 3.4;
    }
  } else if (open && state.t >= state.nextBlink) state.blinkT = 0;
  if (!open) {
    state.blink = 0;
    state.blinkT = -1;
  }

  /* speech */
  const line = state.talkLine;
  if (line) {
    state.talkT += dt;
    while (
      state.talkWord + 1 < line.words.length &&
      line.words[state.talkWord + 1]! <= state.talkT
    ) {
      state.talkWord++;
      state.onWord?.(state.talkWord);
    }
    const openness = polvoSpeechAt(line, state.talkT);
    state.talk = state.talk < 0 ? openness : lerp(state.talk, openness, 1 - Math.exp(-dt / 0.035));
    if (state.talkT >= line.total) finishPolvoSpeech(state);
  } else if (state.talk >= 0 || (state.level ?? 0) > 0) {
    /* a voice: the mouth opens with its loudness and, once it is silent, closes and hands the
       mouth back to the expression */
    const want = state.level ?? 0;
    const now = Math.max(0, state.talk);
    const k = 1 - Math.exp(-dt / (want > now ? LEVEL_OPEN : LEVEL_CLOSE));
    const next = lerp(now, want, k);
    state.talk = want === 0 && next < 0.02 ? -1 : next;
  }
}

/** The frame to paint for a state. With `motion` false it is the still pose of the state. */
export function polvoStateFrame(state: PolvoState, motion: boolean): PolvoFrame {
  return polvoFrame(
    state.spec,
    state.tier,
    state.expr,
    state.v,
    {
      t: state.t,
      swayPh: state.swayPh,
      blink: motion ? state.blink : 0,
      talk: state.talk,
      breathPh: state.breathPh,
      motion,
      pop: motion ? polvoEaseBack(Math.min(1, state.glyphT / 0.32)) : 1,
      look: state.look,
      reach: state.reach,
      hop: state.hopT >= 0 ? HOP_HEIGHT * Math.sin((Math.PI * state.hopT) / HOP_SECONDS) : 0,
    },
    state.opts,
  );
}

/* ------------------------------------------------------------------ */
/* The shared loop                                                     */
/* ------------------------------------------------------------------ */

/**
 * How often a character that is only breathing is drawn. Idle breath is slow, so a few frames a
 * second read as smooth, and a page of resting avatars does not repaint at 60fps.
 */
export const POLVO_IDLE_FPS = 15;
/** Seconds of only breathing before a character holds still and the loop sleeps. */
export const POLVO_SLEEP_AFTER = 8;
/** Expressions that are a resting face: breathing only, nothing that needs every frame. */
const RESTING: ReadonlySet<PolvoExpression> = new Set<PolvoExpression>(["idle", "happy", "sleeping"]);

/**
 * How much drawing a character needs right now:
 * - `busy`: something is happening (a working state, a line or a voice, an emote, a hop, a
 *   pointer, a glance), so every frame, and it counts as activity that keeps it awake;
 * - `quick`: a short transition that must be smooth (a blink, a blend to a new pose, a glyph
 *   popping in), so every frame, but it does not keep it awake;
 * - `breathing`: only breathing, so `POLVO_IDLE_FPS`;
 * - `asleep`: breathing for `POLVO_SLEEP_AFTER` seconds already, so it holds still and is not
 *   drawn until something wakes it.
 */
export type PolvoPace = "busy" | "quick" | "breathing" | "asleep";

export function polvoPace(
  state: PolvoState,
  quiet: { quietFor: number; blendUntil: number },
): PolvoPace {
  const busy =
    !RESTING.has(state.expr) ||
    state.talkLine !== null ||
    state.talk >= 0 ||
    (state.level ?? 0) > 0 ||
    state.emoteUntil > 0 ||
    state.hopT >= 0 ||
    state.pointer !== null ||
    (!state.selfGlance && state.t < state.glanceUntil + 0.8) ||
    state.reach[0].amount > 0 ||
    state.reach[1].amount > 0;
  if (busy) return "busy";
  const quick =
    state.blinkT >= 0 ||
    (state.selfGlance && state.t < state.glanceUntil + 0.8) ||
    state.nextBlink - state.t < 0.12 ||
    state.t < quiet.blendUntil ||
    state.glyphT < 0.4;
  if (quick) return "quick";
  return quiet.quietFor >= POLVO_SLEEP_AFTER ? "asleep" : "breathing";
}

interface Entry {
  state: PolvoState;
  paint: (frame: PolvoFrame) => void;
  animated: boolean;
  visible: boolean;
  /** Seconds (real time) since it last did anything but breathe. */
  quietFor: number;
  /** Time not yet drawn while breathing at the slower rate. */
  owed: number;
  /** The expression last drawn, and until when (in `state.t`) it is still blending into it. */
  lastExpr: PolvoExpression;
  blendUntil: number;
}

const entries = new Set<Entry>();
const byNode = new WeakMap<Element, Entry>();
let rafId = 0;
let timerId: ReturnType<typeof setTimeout> | 0 = 0;
let lastTs = 0;
let observer: IntersectionObserver | null = null;

const tabHidden = (): boolean => typeof document !== "undefined" && document.hidden;
let watchingTab = false;

function step(entry: Entry, dt: number): void {
  advancePolvo(entry.state, dt);
  entry.paint(polvoStateFrame(entry.state, true));
}

function tick(ts: number): void {
  rafId = 0;
  /* a hidden tab draws nothing: stop here, and `visibilitychange` starts the loop again */
  if (tabHidden()) {
    lastTs = 0;
    return;
  }
  const real = lastTs ? Math.min(0.25, (ts - lastTs) / 1000) : 0.016;
  lastTs = ts;
  let fast = false;
  let slow = false;
  for (const entry of entries) {
    /* off screen or still: not drawn, and not counted, so the loop can stop */
    if (!entry.animated || !entry.visible) continue;
    const { state } = entry;
    if (state.expr !== entry.lastExpr) {
      entry.lastExpr = state.expr;
      entry.blendUntil = state.t + 0.8;
    }
    const pace = polvoPace(state, entry);
    if (pace === "busy") entry.quietFor = 0;
    else entry.quietFor += real;
    if (pace === "busy" || pace === "quick") {
      fast = true;
      entry.owed = 0;
      step(entry, Math.min(0.05, real));
    } else if (pace === "breathing") {
      slow = true;
      entry.owed += real;
      if (entry.owed >= 1 / POLVO_IDLE_FPS - 0.004) {
        step(entry, entry.owed);
        entry.owed = 0;
      }
    }
  }
  if (fast) rafId = requestAnimationFrame(tick);
  else if (slow) {
    /* only breathing: no frame callbacks in between, just one a little later */
    timerId = setTimeout(() => {
      timerId = 0;
      rafId = requestAnimationFrame(tick);
    }, 1000 / POLVO_IDLE_FPS);
  } else lastTs = 0;
}

/** Start the loop if it sleeps, or bring a slow wait forward. `entry` did something: it is awake. */
function wake(entry?: Entry): void {
  if (entry) entry.quietFor = 0;
  if (rafId || typeof requestAnimationFrame === "undefined") return;
  if (!watchingTab && typeof document !== "undefined") {
    watchingTab = true;
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) wake();
    });
  }
  if (tabHidden()) return;
  if (timerId) {
    clearTimeout(timerId);
    timerId = 0;
  } else lastTs = 0;
  rafId = requestAnimationFrame(tick);
}

function observe(node: Element, entry: Entry): void {
  if (typeof IntersectionObserver === "undefined") return;
  observer ??= new IntersectionObserver(
    (changes) => {
      for (const change of changes) {
        const found = byNode.get(change.target);
        if (!found) continue;
        /* scrolled back into view: it breathes again for a while */
        if (change.isIntersecting && !found.visible) found.quietFor = 0;
        found.visible = change.isIntersecting;
      }
      wake();
    },
    { rootMargin: "80px" },
  );
  byNode.set(node, entry);
  observer.observe(node);
}

export interface PolvoLiveInit {
  spec: PolvoSpec;
  tier: PolvoTier;
  expression: PolvoExpression;
  opts: PolvoFrameOptions;
  /** false = it never moves: every state is one still pose. */
  animated: boolean;
}

/** A character that is on a page: set its state, make it speak, take it away. */
export interface PolvoLive {
  /** The expression on screen now. */
  readonly expression: PolvoExpression;
  setExpression(expression: PolvoExpression): void;
  /** A new look or size: repaints at once, without a blend. */
  update(next: Pick<PolvoLiveInit, "spec" | "tier" | "opts">): void;
  setAnimated(on: boolean): void;
  say(text: string, options?: PolvoSayOptions): void;
  /**
   * The loudness of a voice, 0..1 (clamped), for the mouth: it opens with it and closes when it
   * falls to 0. null hands the mouth back. A still character ignores it.
   */
  setLevel(level: number | null): void;
  /**
   * Something to attend to, in the drawing's 100 x 100 space (it may lie outside): the eyes
   * follow it, and the nearer hand turns toward it when it is close. null = nothing.
   */
  attend(point: readonly [number, number] | null): void;
  /** Look somewhere by itself for a moment. A pointer being attended to wins. */
  glance(to: PolvoGaze, seconds: number): void;
  /** Show another expression for a moment, then return to the state it is in. */
  emote(expression: PolvoExpression, seconds: number): void;
  hop(): void;
  blink(): void;
  /** True while it is speaking (a line or a voice), playing an emote or in the air. */
  readonly busy: boolean;
  /** True while it is really being drawn: animated, on screen, in a visible tab. */
  readonly active: boolean;
  destroy(): void;
}

/**
 * Bring a character to life. `paint` receives a frame whenever there is something new to draw;
 * `node` (the drawn element) lets the loop skip characters that are off screen.
 */
export function createPolvoLive(
  node: Element | null,
  paint: (frame: PolvoFrame) => void,
  init: PolvoLiveInit,
): PolvoLive {
  const state = createPolvoState(init.spec, init.tier, init.expression, init.opts);
  const entry: Entry = {
    state,
    paint,
    animated: init.animated,
    visible: true,
    quietFor: 0,
    owed: 0,
    lastExpr: state.expr,
    blendUntil: 0,
  };
  const still = () => paint(polvoStateFrame(state, false));
  const repaint = () => {
    if (entry.animated) paint(polvoStateFrame(state, true));
    else still();
  };

  entries.add(entry);
  if (node) observe(node, entry);
  repaint();
  if (entry.animated) wake(entry);
  /* anything asked of a moving character wakes it (and the loop) for the next frames */
  const play = (act: () => void) => {
    if (!entry.animated) return;
    act();
    wake(entry);
  };

  return {
    get expression() {
      return state.expr;
    },
    setExpression(expression) {
      /* a real change of state ends an emote it was only playing */
      if (expression !== state.base) state.emoteUntil = 0;
      state.base = expression;
      /* a line being spoken keeps its own face until it ends, and so does a passing emote */
      if (!state.talkLine && state.emoteUntil === 0) state.expr = expression;
      if (!entry.animated) {
        snapPolvo(state);
        still();
      } else wake(entry);
    },
    update(next) {
      state.spec = next.spec;
      state.tier = next.tier;
      state.opts = next.opts;
      snapPolvo(state);
      repaint();
    },
    setAnimated(on) {
      if (entry.animated === on) return;
      entry.animated = on;
      if (!on) {
        finishPolvoSpeech(state);
        settlePolvo(state);
        snapPolvo(state);
        still();
      } else wake(entry);
    },
    /* attention and play only exist while it moves: a still character stays a still pose */
    attend(point) {
      play(() => attendPolvo(state, point));
    },
    glance(to, seconds) {
      play(() => glancePolvo(state, to, seconds));
    },
    emote(expression, seconds) {
      play(() => emotePolvo(state, expression, seconds));
    },
    hop() {
      play(() => hopPolvo(state));
    },
    setLevel(level) {
      play(() => levelPolvo(state, level));
    },
    blink() {
      play(() => blinkPolvo(state));
    },
    get busy() {
      return state.talkLine !== null || state.talk >= 0 || state.emoteUntil > 0 || state.hopT >= 0;
    },
    get active() {
      return entry.animated && entry.visible && !tabHidden();
    },
    say(text, options) {
      startPolvoSpeech(state, text, options);
      if (!entry.animated) {
        /* no motion: every word at once, and the still pose of the state it was in */
        finishPolvoSpeech(state);
        snapPolvo(state);
        still();
      } else wake(entry);
    },
    destroy() {
      entries.delete(entry);
      /* the last one gone: nothing is left to draw, so nothing stays scheduled */
      if (entries.size === 0) {
        if (rafId && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(rafId);
        if (timerId) clearTimeout(timerId);
        rafId = 0;
        timerId = 0;
        lastTs = 0;
      }
      if (node) {
        observer?.unobserve(node);
        byNode.delete(node);
      }
    },
  };
}
