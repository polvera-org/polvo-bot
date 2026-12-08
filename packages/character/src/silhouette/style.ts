/*
 * The `silhouette` style behind the `CharacterStyle` contract: a still picture for lists, and a
 * live character that blinks, bobs, looks around, thinks, talks and feels.
 *
 * Depth: the eyes are a nearer layer than the body. `attend(point)` (the pointer, in the drawing's
 * 100 x 100 space) turns the eyes toward it; the closer it comes, the further the eyes move and the
 * more the body leans and slides the other way, so the face reads as standing in front of it. Both
 * layers ride springs, so they settle with a little give and drift back when the pointer leaves.
 * The eyes never leave their shape's face-safe zone. No depth under "reduce motion" or below
 * `SILHOUETTE_DEPTH_FROM` pixels.
 */
import type {
  AvatarOptions,
  AvatarSource,
  CharacterHandle,
  CharacterState,
  CharacterStyle,
  Emotion,
  Look,
} from "../contract.js";
import { isCharacterState, isEmotion } from "../contract.js";
import {
  collectSilhouetteNodes,
  mixSilhouetteEye,
  paintSilhouette,
  silhouetteEye,
  silhouetteEyeSize,
  silhouetteFace,
  silhouetteParts,
  silhouetteSvgMarkup,
  type SilhouetteEye,
  type SilhouetteEyeName,
  type SilhouetteMotion,
} from "./frame.js";
import {
  SILHOUETTE_STYLE_ID,
  silhouetteLookOf,
  silhouetteRandom,
  silhouetteSpecForSeed,
  silhouetteSpecOfLook,
  type SilhouetteSpec,
} from "./look.js";

/** Frames a second while it only bobs: enough for a slow bob, cheap for a page of them. */
export const SILHOUETTE_IDLE_FPS = 15;

/** Below this rendered size a live character keeps still eyes: no pointer, no depth. */
export const SILHOUETTE_DEPTH_FROM = 48;

const EMOTION_EYES: Readonly<Record<Emotion, SilhouetteEyeName>> = {
  happy: "happy",
  hello: "happy",
  done: "happy",
  failed: "sad",
  needs: "wide",
  sleeping: "closed",
  working: "low",
};

const BLINK_SECONDS = 0.17;

type XY = [number, number];
interface Spring {
  p: XY;
  v: XY;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const smoothstep = (x: number): number => x * x * (3 - 2 * x);

/** A damped spring toward `to`: `k` stiffness, `z` damping ratio (below 1 overshoots a little). */
function spring(s: Spring, to: readonly [number, number], dt: number, k: number, z: number): void {
  const c = 2 * Math.sqrt(k) * z;
  for (const i of [0, 1] as const) {
    s.v[i] += (k * (to[i] - s.p[i]) - c * s.v[i]) * dt;
    s.p[i] += s.v[i] * dt;
  }
}

/** What drives a frame besides the clock. */
export interface SilhouetteInput {
  state: CharacterState;
  emotion: Emotion | null;
  /** Seconds since the emotion was shown. */
  emotionAge: number;
  /** Voice level, 0..1. */
  level: number;
  /** A pointer to attend to, in the drawing's space, or null. */
  pointer: readonly [number, number] | null;
  /** Depth (eyes on a nearer layer) is allowed. */
  depth: boolean;
  /** A still pose (reduce motion): no blink, glance, bob or hop. */
  still: boolean;
}

export interface SilhouetteMover {
  /** Advance by `dt` seconds and return what to draw. */
  step(dt: number, input: SilhouetteInput): SilhouetteMotion;
  /**
   * Something is moving that needs every frame (a blink, a glance, a pointer, a voice, a feeling
   * arriving, a blend or a spring not yet at rest). False: only the slow bob, which can be drawn
   * at `SILHOUETTE_IDLE_FPS`.
   */
  readonly busy: boolean;
  /** The rendered size changed. */
  resize(px: number): void;
}

/**
 * The moving part, without a DOM: blinks, glances and the thinking look come from a generator
 * seeded with the agent's seed, so the same agent moves the same way on every run.
 */
export function createSilhouetteMover(spec: SilhouetteSpec, px: number): SilhouetteMover {
  const face = silhouetteFace(spec);
  const r = silhouetteRandom(`silhouette-live:${spec.seed}`);
  let size = silhouetteEyeSize(px, face.k * spec.eyes);
  const pose = (name: SilhouetteEyeName): [SilhouetteEye, SilhouetteEye] => [
    silhouetteEye(name, size.w, size.h, 0),
    silhouetteEye(name, size.w, size.h, 1),
  ];
  let eyes = pose("open");
  let t = 0;
  let mouth = 0;
  let blinkAt = 1.2 + r() * 2;
  let blinkT = -1;
  let glanceAt = 3 + r() * 4;
  let glanceUntil = 0;
  let glance: XY = [0, 0];
  let thinkSide = 1;
  let thinkAt = 0;
  let busy = true;
  const gaze: Spring = { p: [0, 0], v: [0, 0] };
  const body: Spring = { p: [0, 0], v: [0, 0] };
  const near: Spring = { p: [0, 0], v: [0, 0] };
  const [sx, sy] = face.safe;
  /* inside the face-safe ellipse */
  const safe = ([x, y]: readonly [number, number]): XY => {
    const k = Math.hypot(x / sx, y / sy);
    return k > 1 ? [x / k, y / k] : [x, y];
  };

  const moving = (s: Spring, to: readonly [number, number]): boolean =>
    Math.abs(s.v[0]) + Math.abs(s.v[1]) > 0.02 || Math.abs(s.p[0] - to[0]) + Math.abs(s.p[1] - to[1]) > 0.02;
  const apart = (a: SilhouetteEye, b: SilhouetteEye): boolean =>
    Math.abs(a.p0[0] - b.p0[0]) + Math.abs(a.p0[1] - b.p0[1]) + Math.abs(a.p1[1] - b.p1[1]) + Math.abs(a.sw - b.sw) > 0.02;

  return {
    get busy() {
      return busy;
    },
    resize(next) {
      size = silhouetteEyeSize(next, face.k * spec.eyes);
      eyes = pose("open");
    },
    step(dt, input) {
      t += dt;
      const { state, emotion, pointer } = input;
      const name: SilhouetteEyeName = emotion
        ? EMOTION_EYES[emotion]
        : state === "listening"
          ? "wide"
          : "open";
      const want = pose(name);
      const ease = 1 - Math.exp(-dt / 0.08);
      eyes = [mixSilhouetteEye(eyes[0], want[0], ease), mixSilhouetteEye(eyes[1], want[1], ease)];

      /* a blink now and then, sometimes two in a row, only while the eyes are open */
      let shown: [SilhouetteEye, SilhouetteEye] = eyes;
      if (!input.still && blinkT < 0 && t >= blinkAt && (name === "open" || name === "wide" || name === "low"))
        blinkT = 0;
      if (blinkT >= 0) {
        blinkT += dt;
        const shut = Math.sin(Math.PI * clamp(blinkT / BLINK_SECONDS, 0, 1));
        const closed = pose("closed");
        shown = [mixSilhouetteEye(eyes[0], closed[0], shut), mixSilhouetteEye(eyes[1], closed[1], shut)];
        if (blinkT >= BLINK_SECONDS) {
          blinkT = -1;
          blinkAt = t + (r() < 0.18 ? 0.25 : 2.4 + r() * 3.6);
        }
      }

      /* where to look: the pointer, else what the state or feeling looks at, else a glance */
      let look: XY = [0, 0];
      let depth = 0;
      let away: XY = [0, 0];
      if (pointer && input.depth) {
        const dx = pointer[0] - face.x;
        const dy = pointer[1] - face.y;
        const dist = Math.hypot(dx, dy) || 1;
        /* full on the character, none two widths away */
        depth = smoothstep(clamp(1 - (dist - 30) / 170, 0, 1));
        const reach = Math.min(1, dist / 45) * (0.45 + 0.55 * depth);
        look = [(dx / dist) * sx * reach, (dy / dist) * sy * reach];
        const d = Math.max(dist, 30);
        away = [-dx / d, -dy / d];
      } else if (emotion === "working") look = [0, sy * 0.6];
      else if (emotion === "failed" || emotion === "sleeping") look = [0, sy * 0.35];
      else if (state === "thinking" && !emotion) {
        if (t >= thinkAt) {
          thinkSide = -thinkSide;
          thinkAt = t + 2.6 + r() * 1.6;
        }
        look = [thinkSide * sx * 0.7, -sy * 0.75];
      } else if (!emotion && state === "idle" && !input.still) {
        if (t >= glanceAt) {
          glance = [(r() - 0.5) * 1.4 * sx, (r() - 0.5) * 0.8 * sy];
          glanceUntil = t + 0.9 + r() * 1.2;
          glanceAt = glanceUntil + 3 + r() * 4;
        }
        if (t < glanceUntil) look = glance;
      }
      const gazeTo = safe(look);
      const bodyTo: XY = [away[0] * depth * 2.6, away[1] * depth * 1.8];
      spring(gaze, gazeTo, dt, 160, 0.7);
      spring(near, [depth, 0], dt, 90, 0.75);
      spring(body, bodyTo, dt, 110, 0.55);

      /* the mouth opens fast with the voice and closes more slowly */
      const open = state === "talking" && !emotion ? input.level : 0;
      mouth += (open - mouth) * (1 - Math.exp(-dt / (open > mouth ? 0.035 : 0.11)));
      if (mouth < 0.001) mouth = 0;

      let bob: number;
      let tilt: number;
      if (emotion === "sleeping") {
        bob = 1.2 + Math.sin((t * 2 * Math.PI) / 5) * 1.3;
        tilt = 0;
      } else if (emotion === "failed") {
        bob = 2;
        tilt = -3;
      } else if (input.still) {
        bob = 0;
        tilt = 0;
      } else {
        bob = Math.sin((t * 2 * Math.PI) / 3.4) * 1.1;
        tilt = Math.sin((t * 2 * Math.PI) / 7.1) * 1.3;
      }
      if (input.still && emotion === "sleeping") bob = 1.2;
      if (!input.still && (emotion === "hello" || emotion === "happy" || emotion === "done")) {
        /* a little hop and wiggle when the feeling arrives, then calm */
        const fade = Math.exp(-input.emotionAge * 2.2);
        bob -= Math.abs(Math.sin(input.emotionAge * 9)) * 4 * fade;
        tilt += Math.sin(input.emotionAge * 11) * 5 * fade;
      }
      if (!emotion && state === "thinking") tilt += 3.5;
      if (!emotion && state === "listening") tilt -= 2;
      if (!emotion && state === "talking") bob -= mouth * 1.2;

      busy =
        !input.still &&
        (pointer !== null ||
          open > 0 ||
          mouth > 0 ||
          blinkT >= 0 ||
          t < glanceUntil + 0.4 ||
          (emotion !== null && input.emotionAge < 1.6) ||
          moving(gaze, gazeTo) ||
          moving(body, bodyTo) ||
          moving(near, [depth, 0]) ||
          apart(eyes[0], want[0]));

      /* the eyes, relative to the body, stay in the safe zone; the body carries them along */
      const rel = safe([gaze.p[0] - body.p[0] * 0.4, gaze.p[1] - body.p[1] * 0.4]);
      return {
        eyes: shown,
        gaze: [rel[0] + body.p[0], rel[1] + body.p[1]],
        mouth,
        bob,
        tilt,
        body: { dx: body.p[0], dy: body.p[1], skew: -body.p[0] * 1.6 },
        faceScale: 1 + near.p[0] * 0.07,
      };
    },
  };
}

/**
 * A still pose for a state and a feeling: the mover run to rest with nothing moving. Undefined for
 * a resting face (the picture's own default). Talking shows a mouth half open.
 */
export function silhouetteStill(
  spec: SilhouetteSpec,
  px: number,
  { state = "idle", emotion = null }: AvatarOptions = {},
): SilhouetteMotion | undefined {
  if (state === "idle" && !emotion) return undefined;
  const mover = createSilhouetteMover(spec, px);
  const input: SilhouetteInput = {
    state,
    emotion: emotion ?? null,
    emotionAge: 9,
    level: state === "talking" ? 0.45 : 0,
    pointer: null,
    depth: false,
    still: true,
  };
  let motion = mover.step(0.5, input);
  for (let i = 0; i < 5; i++) motion = mover.step(0.5, input);
  /* a still talking face keeps its mouth: the mover only opens it while it moves */
  if (state === "talking" && !emotion) motion = { ...motion, mouth: 0.45 };
  return motion;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function motionQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION)
    : null;
}

/** The rendered size of an element. Not laid out yet (0 px): drawn as large. */
function sizeOf(el: HTMLElement): number {
  const px = Math.min(el.clientWidth, el.clientHeight) || el.clientWidth || el.clientHeight;
  return px > 0 ? px : 160;
}

/** A still frame for a reduced-motion pose: long enough for every blend to land. */
const SETTLE = [0.5, 0.5, 0.5, 0.5] as const;

function mountSilhouette(el: HTMLElement, look: Look): CharacterHandle {
  const spec = silhouetteSpecOfLook(look);
  let px = sizeOf(el);
  const mover = createSilhouetteMover(spec, px);
  const holder = el.ownerDocument.createElement("div");
  holder.innerHTML = silhouetteSvgMarkup(spec, px);
  const svg = holder.firstElementChild as SVGSVGElement;
  el.appendChild(svg);
  const nodes = collectSilhouetteNodes(svg)!;

  const query = motionQuery();
  let still = Boolean(query?.matches);
  let state: CharacterState = "idle";
  let emotion: Emotion | null = null;
  let emotionAt = 0;
  let clock = 0;
  let level = 0;
  let pointer: readonly [number, number] | null = null;
  let frame = 0;
  let last: number | null = null;
  let disposed = false;

  const input = (): SilhouetteInput => ({
    state,
    emotion,
    emotionAge: clock - emotionAt,
    level: still ? 0 : level,
    pointer: still ? null : pointer,
    depth: !still && px >= SILHOUETTE_DEPTH_FROM,
    still,
  });
  const draw = (dt: number) => {
    clock += dt;
    paintSilhouette(nodes, silhouetteParts(spec, px, mover.step(dt, input())));
  };
  /* a still pose: run the blends to rest, then draw it */
  const settle = () => {
    for (const dt of SETTLE) draw(dt);
  };
  /*
   * The loop draws only while it can be seen: not off screen (an IntersectionObserver, 80 px of
   * margin) and not in a hidden tab. While it only bobs it draws at SILHOUETTE_IDLE_FPS.
   */
  let visible = true;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  const doc = el.ownerDocument;
  const hidden = () => doc.hidden === true;
  const halt = () => {
    if (frame) cancelAnimationFrame(frame);
    if (timer) clearTimeout(timer);
    frame = 0;
    timer = 0;
    last = null;
  };
  const tick = (now: number) => {
    frame = 0;
    if (disposed || still || !visible || hidden()) {
      last = null;
      return;
    }
    const dt = last === null ? 1 / 60 : clamp((now - last) / 1000, 0, 0.1);
    last = now;
    draw(dt);
    if (mover.busy) frame = requestAnimationFrame(tick);
    else
      timer = setTimeout(() => {
        timer = 0;
        frame = requestAnimationFrame(tick);
      }, 1000 / SILHOUETTE_IDLE_FPS);
  };
  /* something changed: draw at once, at full rate until it settles */
  const wake = () => {
    if (disposed || still || !visible || hidden()) return;
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    if (!frame) frame = requestAnimationFrame(tick);
  };
  const run = () => {
    if (disposed) return;
    if (still) {
      halt();
      settle();
    } else wake();
  };
  const onMotion = () => {
    still = Boolean(query?.matches);
    run();
  };
  const onTab = () => {
    if (hidden()) halt();
    else wake();
  };
  query?.addEventListener("change", onMotion);
  doc.addEventListener("visibilitychange", onTab);
  const seen =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (changes) => {
            const latest = changes[changes.length - 1];
            if (!latest) return;
            visible = latest.isIntersecting;
            if (visible) wake();
            else halt();
          },
          { rootMargin: "80px" },
        );
  seen?.observe(el);
  run();

  return {
    setState(next) {
      if (disposed || !isCharacterState(next)) return;
      state = next;
      if (still) settle();
      else wake();
    },
    express(next, strength) {
      if (disposed || !isEmotion(next)) return;
      emotion = Number.isFinite(strength) && strength > 0 ? next : null;
      emotionAt = clock;
      if (still) settle();
      else wake();
    },
    setLevel(next) {
      if (disposed) return;
      level = next > 1 ? 1 : next > 0 ? next : 0;
      if (level > 0) wake();
    },
    attend(point) {
      if (disposed) return;
      pointer =
        point && Number.isFinite(point[0]) && Number.isFinite(point[1]) ? [point[0], point[1]] : null;
      wake();
    },
    resize() {
      if (disposed) return;
      const next = sizeOf(el);
      if (next === px) return;
      px = next;
      mover.resize(px);
      if (still) settle();
      else wake();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      query?.removeEventListener("change", onMotion);
      doc.removeEventListener("visibilitychange", onTab);
      seen?.disconnect();
      halt();
      svg.remove();
    },
  };
}

/** Familiar flat silhouettes in muted colours, one ink face for all. */
export const silhouetteStyle: CharacterStyle = {
  id: SILHOUETTE_STYLE_ID,
  name: "Silhouette",
  defaultLook(seed: string): Look {
    return silhouetteLookOf(silhouetteSpecForSeed(seed));
  },
  avatar(look: Look, size: number, options: AvatarOptions = {}): AvatarSource {
    const px = Number.isFinite(size) && size > 0 ? size : 96;
    const spec = silhouetteSpecOfLook(look);
    return {
      kind: "svg",
      markup: silhouetteSvgMarkup(spec, px, silhouetteStill(spec, px, options), { size: px }),
      width: px,
      height: px,
    };
  },
  mount: mountSilhouette,
};
