/*
 * The `dither` style: a 3D head and shoulders printed as 1-bit dots in two colours, the agent's
 * crayon and ink (ported from the spike's character engine). Behind the `CharacterStyle` contract:
 * `avatar` renders one still frame offscreen and caches the picture; `mount` draws live into a
 * canvas and moves with the page's frame clock; under "reduce motion" it is a still frame and
 * `setLevel` is ignored, like the `polvo` style. Where the browser has no WebGL, both fall back to
 * the `polvo` octopus for the same seed, so an agent is always drawn.
 */
import type {
  AvatarSource,
  CharacterHandle,
  CharacterState,
  CharacterStyle,
  Emotion,
  Look,
} from "../contract.js";
import { isCharacterState, isEmotion } from "../contract.js";
import { polvoStyle } from "../style.js";
import { readInk } from "./colours.js";
import { buildControls } from "./controls.js";
import { EMOTION_POSE, POSES, STATE_POSE } from "./expressions.js";
import { DITHER_STYLE_ID, ditherDefaultLook, ditherLookValues, hashSeed } from "./looks.js";
import { prepareMesh, type DitherMesh } from "./mesh.js";
import { BUST, HEAD, createDitherRenderer, type DitherRenderer } from "./renderer.js";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** Size used before the element is laid out (a test DOM has no layout at all). */
const UNLAID_PX = 160;
/** Avatars kept, by look and size. */
const AVATAR_CACHE = 256;

/** The system's "reduce motion" setting, if the page can be asked. */
function motionQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION)
    : null;
}

const pixelRatio = () =>
  Math.min(typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1, 2);

/** Idle timing offset from a seed, so agents side by side do not blink in step. */
const timing = (seed: string) => hashSeed(seed) % 997;

interface Still {
  canvas: HTMLCanvasElement;
  renderer: DitherRenderer;
}

/** A `dither` style drawing from this mesh. `loadDitherStyle` fetches the mesh and calls this. */
export function createDitherStyle(mesh: DitherMesh): CharacterStyle {
  prepareMesh(mesh);
  const controls = buildControls(mesh);
  const cache = new Map<string, AvatarSource>();
  let still: Still | null = null;

  /** One offscreen renderer for every avatar: one GL context, shaders compiled once. */
  const stillRenderer = (): Still => {
    if (still && !still.renderer.lost()) return still;
    still?.renderer.destroy();
    const canvas = document.createElement("canvas");
    const renderer = createDitherRenderer(canvas, mesh, {
      seed: 0,
      framing: HEAD,
      round: true,
      dotSize: 1,
      preserve: true,
    });
    renderer.setCalm(true);
    still = { canvas, renderer };
    return still;
  };

  const picture = (look: Look, px: number): AvatarSource => {
    const { seed, color, values } = ditherLookValues(look, controls);
    try {
      const { canvas, renderer } = stillRenderer();
      const ink = readInk(document.documentElement, color);
      renderer.setLook(values, ink.paper, ink.ink);
      renderer.pose(POSES.neutral, 0);
      renderer.resize(px, px, pixelRatio());
      renderer.draw(0);
      return { kind: "image", url: canvas.toDataURL("image/png"), width: px, height: px };
    } catch {
      // ignore: no WebGL here; the agent is drawn by the `polvo` style instead
      return polvoStyle.avatar(polvoStyle.defaultLook(seed), px);
    }
  };

  return {
    id: DITHER_STYLE_ID,
    name: "Portrait",
    defaultLook: ditherDefaultLook,
    avatar(look, size) {
      const px = Number.isFinite(size) && size > 0 ? size : 96;
      const key = `${JSON.stringify(look)}|${px}|${pixelRatio()}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const source = picture(look, px);
      cache.set(key, source);
      if (cache.size > AVATAR_CACHE) cache.delete(cache.keys().next().value!);
      return source;
    },
    mount(el, look) {
      return mountDither(el, look, mesh);
    },
  };
}

function mountDither(el: HTMLElement, look: Look, mesh: DitherMesh): CharacterHandle {
  const { seed, color, values } = ditherLookValues(look, buildControls(mesh));
  const canvas = el.ownerDocument.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  el.appendChild(canvas);
  let r: DitherRenderer;
  try {
    r = createDitherRenderer(canvas, mesh, { seed: timing(seed), framing: BUST });
  } catch {
    // ignore: no WebGL here; the agent is drawn by the `polvo` style instead
    canvas.remove();
    return polvoStyle.mount(el, polvoStyle.defaultLook(seed));
  }
  const renderer = r;
  const colours = () => {
    const ink = readInk(el, color);
    return [ink.paper, ink.ink] as const;
  };
  renderer.setLook(values, ...colours());
  const measure = () => {
    const w = el.clientWidth || UNLAID_PX,
      h = el.clientHeight || w;
    renderer.resize(w, h, pixelRatio());
  };
  measure();

  let state: CharacterState = "idle";
  let emotion: { name: Emotion; strength: number } | null = null;
  const query = motionQuery();
  let animated = !query?.matches;
  let raf = 0,
    last: number | null = null,
    disposed = false;

  const tick = (ms: number) => {
    raf = 0;
    if (disposed || !animated) return;
    const dt = last === null ? 0 : Math.max(0, Math.min((ms - last) / 1000, 0.05));
    last = ms;
    renderer.draw(dt);
    raf = requestAnimationFrame(tick);
  };
  /** Moving: the next frame is on its way. Still: draw the new pose now. */
  const refresh = () => {
    if (disposed) return;
    if (!animated) renderer.draw(0);
    else if (!raf) raf = requestAnimationFrame(tick);
  };
  const show = () => {
    if (emotion) {
      const { pose, amount } = EMOTION_POSE[emotion.name];
      renderer.pose(POSES[pose], amount * emotion.strength);
    } else renderer.pose(POSES[STATE_POSE[state]], 1);
    refresh();
  };
  const onMotion = () => {
    animated = !query?.matches;
    renderer.setCalm(!animated);
    if (!animated) {
      cancelAnimationFrame(raf);
      raf = 0;
      last = null;
      renderer.setLevel(0);
    }
    refresh();
  };
  query?.addEventListener("change", onMotion);
  renderer.setCalm(!animated);
  renderer.draw(0);
  if (animated) raf = requestAnimationFrame(tick);

  return {
    setState(next) {
      if (disposed || !isCharacterState(next)) return;
      state = next;
      show();
    },
    express(next, strength) {
      if (disposed || !isEmotion(next)) return;
      emotion =
        Number.isFinite(strength) && strength > 0
          ? { name: next, strength: Math.min(1, strength) }
          : null;
      show();
    },
    setLevel(level) {
      // under "reduce motion" the mouth stays still, as in the `polvo` style
      if (disposed || !animated) return;
      renderer.setLevel(level);
    },
    resize() {
      if (disposed) return;
      measure();
      renderer.setColours(...colours());
      refresh();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      query?.removeEventListener("change", onMotion);
      renderer.destroy();
      canvas.remove();
    },
  };
}
