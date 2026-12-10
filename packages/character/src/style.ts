/*
 * The `polvo` style: the flat octopus of `engine.ts`, behind the `CharacterStyle` contract. Its
 * look is the seeded spec of `looks.ts`, so `defaultLook(seed)` is the face `AgentAvatar` has
 * always drawn for that seed. `mount` needs no React: it writes the SVG and moves it with the
 * shared loop of `runtime.ts`.
 */
import type {
  AvatarSource,
  CharacterHandle,
  CharacterState,
  CharacterStyle,
  Emotion,
  Look,
  LookValue,
} from "./contract.js";
import { isCharacterState, isEmotion } from "./contract.js";
import {
  POLVO_ACCESSORIES,
  POLVO_TEAM_COLORS,
  normalizePolvoSpec,
  polvoStillFrame,
  polvoTierFor,
  type PolvoExpression,
  type PolvoSpec,
  type PolvoTier,
} from "./engine.js";
import { polvoSpecForSeed } from "./looks.js";
import { collectPolvoNodes, paintPolvoParts } from "./parts.js";
import { createPolvoLive } from "./runtime.js";
import { polvoSvgMarkup } from "./svg.js";

export const POLVO_STYLE_ID = "polvo";
/** The shape of `Look.data` this file writes. */
export const POLVO_LOOK_VERSION = 1;

/** `Look.data` of the `polvo` style: the parts of a spec that change the drawing. */
export interface PolvoLookData {
  [key: string]: LookValue;
  seed: string;
  color: string;
  head: string;
  accessory: string;
  gapK: number;
  eyeYK: number;
  mouthK: number;
  spread: number;
  curlK: number;
  phase: number;
}

/* the ranges the seeded generator draws from (`generatePolvoAgent`); Polvo's own values are inside */
const RANGES = {
  gapK: [0.9, 1.16],
  eyeYK: [-0.12, 0.1],
  mouthK: [0.82, 1.18],
  spread: [0.9, 1.12],
  curlK: [0.75, 1.2],
  phase: [0, 1],
} as const;
type Ranged = keyof typeof RANGES;

const COLORS: ReadonlySet<string> = new Set(["sky", ...POLVO_TEAM_COLORS]);

/** The look of a spec. */
export function polvoLookOf(spec: PolvoSpec): Look {
  const data: PolvoLookData = {
    seed: spec.seed,
    color: spec.color,
    head: spec.head,
    accessory: spec.accessory,
    gapK: spec.gapK,
    eyeYK: spec.eyeYK,
    mouthK: spec.mouthK,
    spread: spec.spread,
    curlK: spec.curlK,
    phase: spec.phase,
  };
  return { style: POLVO_STYLE_ID, version: POLVO_LOOK_VERSION, data };
}

/**
 * The spec a stored look draws. A look is data from the database, so each field is checked: the
 * seed gives everything a field leaves out or gets wrong, a colour must be one of Polvo's crayons
 * (never a raw CSS colour), and the seeded numbers stay in the generator's ranges. Every body is
 * a blob: a stored `head` (looks saved before the blob engine hold `round`, `tall`, `wide`, `bulb`,
 * `bell` or `polvo`) is not read, and the stored data is left as it is.
 */
export function polvoSpecOfLook(look: Look): PolvoSpec {
  const data: Record<string, LookValue> =
    look && typeof look.data === "object" && look.data !== null ? look.data : {};
  const seed = typeof data.seed === "string" ? data.seed : "";
  const spec: PolvoSpec = { ...polvoSpecForSeed(seed) };
  if (typeof data.color === "string" && COLORS.has(data.color)) spec.color = data.color;
  spec.head = "blob";
  if (
    typeof data.accessory === "string" &&
    (POLVO_ACCESSORIES as readonly string[]).includes(data.accessory)
  )
    spec.accessory = data.accessory as PolvoSpec["accessory"];
  for (const key of Object.keys(RANGES) as Ranged[]) {
    const value = data[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const [lo, hi] = RANGES[key];
    spec[key] = Math.min(hi, Math.max(lo, value));
  }
  return normalizePolvoSpec(spec);
}

/** What each emotion draws as: the engine's expression of the same name. */
const EMOTION_EXPRESSION: Readonly<Record<Emotion, PolvoExpression>> = {
  happy: "happy",
  hello: "hello",
  failed: "failed",
  needs: "needs",
  done: "done",
  sleeping: "sleeping",
  working: "working",
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** The system's "reduce motion" setting, if the page can be asked. */
function motionQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_MOTION)
    : null;
}

/** The detail tier for an element. Not laid out yet (0 px): the full drawing. */
function tierOf(el: HTMLElement): PolvoTier {
  const px = Math.min(el.clientWidth, el.clientHeight) || el.clientWidth || el.clientHeight;
  return px > 0 ? polvoTierFor(px) : "full";
}

function mountPolvo(el: HTMLElement, look: Look): CharacterHandle {
  const spec = polvoSpecOfLook(look);
  let tier = tierOf(el);
  let state: CharacterState = "idle";
  let emotion: Emotion | null = null;
  const expression = (): PolvoExpression => (emotion ? EMOTION_EXPRESSION[emotion] : state);

  /* the first drawing is markup; every frame after it is painted onto its parts */
  const holder = el.ownerDocument.createElement("div");
  holder.innerHTML = polvoSvgMarkup(polvoStillFrame(spec, tier, "idle"), {
    expression: "idle",
    tier,
  });
  const svg = holder.firstElementChild as SVGSVGElement;
  el.appendChild(svg);
  const nodes = collectPolvoNodes(svg)!;

  const query = motionQuery();
  const live = createPolvoLive(svg, (frame) => paintPolvoParts(nodes, frame), {
    spec,
    tier,
    expression: "idle",
    opts: {},
    animated: !query?.matches,
  });
  const onMotion = () => live.setAnimated(!query?.matches);
  query?.addEventListener("change", onMotion);

  const show = () => {
    const next = expression();
    svg.setAttribute("data-expression", next);
    live.setExpression(next);
  };
  let disposed = false;

  return {
    setState(next) {
      if (disposed || !isCharacterState(next)) return;
      state = next;
      show();
    },
    express(next, strength) {
      if (disposed || !isEmotion(next)) return;
      emotion = Number.isFinite(strength) && strength > 0 ? next : null;
      show();
    },
    setLevel(level) {
      if (disposed) return;
      live.setLevel(level);
    },
    attend(point) {
      if (disposed) return;
      live.attend(point && Number.isFinite(point[0]) && Number.isFinite(point[1]) ? point : null);
    },
    resize() {
      if (disposed) return;
      const next = tierOf(el);
      if (next === tier) return;
      tier = next;
      svg.setAttribute("data-tier", tier);
      live.update({ spec, tier, opts: {} });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      query?.removeEventListener("change", onMotion);
      live.destroy();
      svg.remove();
    },
  };
}

/** Polvo's own style: the flat octopus, one grammar for Polvo and every agent. */
export const polvoStyle: CharacterStyle = {
  id: POLVO_STYLE_ID,
  name: "Polvo",
  defaultLook(seed: string): Look {
    return polvoLookOf(polvoSpecForSeed(seed));
  },
  avatar(look: Look, size: number): AvatarSource {
    const px = Number.isFinite(size) && size > 0 ? size : 96;
    const tier = polvoTierFor(px);
    const frame = polvoStillFrame(polvoSpecOfLook(look), tier, "idle");
    return {
      kind: "svg",
      markup: polvoSvgMarkup(frame, { size: px, expression: "idle", tier }),
      width: px,
      height: px,
    };
  },
  mount: mountPolvo,
};
