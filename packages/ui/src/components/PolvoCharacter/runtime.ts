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
  polvoRng,
  polvoSpeech,
  polvoSpeechAt,
  polvoTarget,
  type PolvoExpression,
  type PolvoFrame,
  type PolvoFrameOptions,
  type PolvoGlyph,
  type PolvoPoseVector,
  type PolvoSpec,
  type PolvoSpeech,
  type PolvoTier,
} from "./engine.js";

const TAU = Math.PI * 2;
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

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
  onWord: ((index: number) => void) | null;
  onEnd: (() => void) | null;
  /** The pose right now: it chases the expression's target, so states blend. */
  v: PolvoPoseVector;
  glyphName: PolvoGlyph | undefined;
  /** Seconds since the current glyph appeared (drives its pop-in). */
  glyphT: number;
  rng: () => number;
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
    onWord: null,
    onEnd: null,
    v: polvoTarget(spec, tier, expression),
    glyphName: POLVO_EXPRESSIONS[expression].glyph,
    glyphT: 1,
    rng,
  };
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
  state.talkLine = polvoSpeech(text);
  state.talkT = 0;
  state.talkWord = -1;
  state.onWord = o.onWord ?? null;
  state.onEnd = o.onEnd ?? null;
  state.expr = o.wave ? "hello" : "talking";
}

/** Move a character `dt` seconds on: blend the pose, sway, breathe, blink, speak. */
export function advancePolvo(state: PolvoState, dt: number): void {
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
    },
    state.opts,
  );
}

/* ------------------------------------------------------------------ */
/* The shared loop                                                     */
/* ------------------------------------------------------------------ */

interface Entry {
  state: PolvoState;
  paint: (frame: PolvoFrame) => void;
  animated: boolean;
  visible: boolean;
}

const entries = new Set<Entry>();
const byNode = new WeakMap<Element, Entry>();
let rafId = 0;
let lastTs = 0;
let observer: IntersectionObserver | null = null;

function tick(ts: number): void {
  rafId = 0;
  const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
  lastTs = ts;
  let any = false;
  for (const entry of entries) {
    if (!entry.animated || !entry.visible) continue;
    any = true;
    advancePolvo(entry.state, dt);
    entry.paint(polvoStateFrame(entry.state, true));
  }
  if (any) rafId = requestAnimationFrame(tick);
  else lastTs = 0;
}

function wake(): void {
  if (rafId || typeof requestAnimationFrame === "undefined") return;
  lastTs = 0;
  rafId = requestAnimationFrame(tick);
}

function observe(node: Element, entry: Entry): void {
  if (typeof IntersectionObserver === "undefined") return;
  observer ??= new IntersectionObserver(
    (changes) => {
      for (const change of changes) {
        const found = byNode.get(change.target);
        if (found) found.visible = change.isIntersecting;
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
  const entry: Entry = { state, paint, animated: init.animated, visible: true };
  const still = () => paint(polvoStateFrame(state, false));
  const repaint = () => {
    if (entry.animated) paint(polvoStateFrame(state, true));
    else still();
  };

  entries.add(entry);
  if (node) observe(node, entry);
  repaint();
  if (entry.animated) wake();

  return {
    get expression() {
      return state.expr;
    },
    setExpression(expression) {
      state.base = expression;
      /* a line being spoken keeps its own face until it ends */
      if (!state.talkLine) state.expr = expression;
      if (!entry.animated) {
        snapPolvo(state);
        still();
      } else wake();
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
        snapPolvo(state);
        still();
      } else wake();
    },
    say(text, options) {
      startPolvoSpeech(state, text, options);
      if (!entry.animated) {
        /* no motion: every word at once, and the still pose of the state it was in */
        finishPolvoSpeech(state);
        snapPolvo(state);
        still();
      } else wake();
    },
    destroy() {
      entries.delete(entry);
      if (node) {
        observer?.unobserve(node);
        byNode.delete(node);
      }
    },
  };
}
