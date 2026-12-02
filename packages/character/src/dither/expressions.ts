/*
 * What the `dither` face can do, and how the contract's states and emotions map onto it.
 *
 * An expression is a pose: weights for the face shapes in the mesh file (its expression units),
 * plus an optional head attitude and gaze. The renderer eases from whatever the face is doing to
 * the pose and layers it under blinking, breathing and speech, so a pose never freezes the face.
 * The poses up to `wink` are the spike's; `attentive`, `greeting` and `asleep` were added here for
 * the contract, built from the same units.
 */
import type { CharacterState, Emotion } from "../contract.js";

export type ShapeName =
  | "blinkL"
  | "blinkR"
  | "wide"
  | "slit"
  | "browDownL"
  | "browDownR"
  | "browUpL"
  | "browUpR"
  | "browInL"
  | "browInR"
  | "open"
  | "part"
  | "partLater"
  | "protrude"
  | "purse"
  | "retract"
  | "smile"
  | "compress"
  | "raise"
  | "lower"
  | "evert"
  | "upRetract"
  | "nostril";

export interface Pose {
  shapes: Partial<Record<ShapeName, number>>;
  /** Head attitude in radians: turn (to the character's left), nod (down), tilt. */
  head?: [number, number, number];
  /** Where the eyes rest, in radians: sideways, up. Setting it also stops the idle glances. */
  gaze?: [number, number];
  /** Extra inward pull on the drawn brows: negative knits them, positive lifts the inner ends. */
  knit?: number;
  /** Blink rate multiplier. */
  blink?: number;
}

export const POSES = {
  neutral: { shapes: {} },
  smile: {
    shapes: { smile: 0.45, slit: 0.3, browUpL: 0.1, browUpR: 0.1 },
    head: [0, -0.02, 0],
  },
  joy: {
    shapes: { smile: 0.62, upRetract: 0.12, part: 0.28, slit: 0.5, browUpL: 0.25, browUpR: 0.25 },
    head: [0, -0.04, 0.02],
  },
  concern: {
    shapes: { browInL: 1, browInR: 1, lower: 0.3, slit: 0.1 },
    head: [0, 0.03, 0.06],
    knit: 0.4,
  },
  thinking: {
    shapes: { compress: 0.4, purse: 0.15, browDownL: 0.3, browUpR: 0.35, slit: 0.15 },
    head: [0.05, -0.02, -0.05],
    gaze: [0.22, 0.14],
    blink: 0.6,
  },
  surprise: {
    shapes: { browUpL: 1, browUpR: 1, wide: 0.8, part: 0.8, open: 0.18 },
    head: [0, -0.03, 0],
    gaze: [0, 0],
  },
  reading: {
    shapes: { slit: 0.25, browDownL: 0.15, browDownR: 0.15 },
    head: [0, 0.07, 0],
    gaze: [0, -0.16],
    blink: 0.7,
  },
  // added for the contract
  attentive: {
    shapes: { smile: 0.12, browUpL: 0.18, browUpR: 0.18, wide: 0.15 },
    head: [0, -0.01, 0.04],
    gaze: [0, 0],
    blink: 0.8,
  },
  greeting: {
    shapes: { smile: 0.55, slit: 0.35, browUpL: 0.55, browUpR: 0.55, part: 0.12 },
    head: [0, -0.05, 0.07],
    gaze: [0, 0],
  },
  asking: {
    shapes: { browUpL: 0.7, browUpR: 0.45, wide: 0.35, compress: 0.2 },
    head: [0.03, -0.01, 0.06],
    gaze: [0, 0],
  },
  asleep: {
    shapes: { blinkL: 1, blinkR: 1, compress: 0.1, browDownL: 0.1, browDownR: 0.1 },
    head: [0, 0.12, 0.06],
    gaze: [0, -0.1],
    blink: 0,
  },
} satisfies Record<string, Pose>;

export type PoseName = keyof typeof POSES;

/** What each state shows when no emotion is over it. `talking` moves the mouth from setLevel. */
export const STATE_POSE: Readonly<Record<CharacterState, PoseName>> = {
  idle: "neutral",
  listening: "attentive",
  thinking: "thinking",
  talking: "neutral",
};

/**
 * What each emotion draws as, and how strongly at strength 1. The spike had no pose for a wave,
 * a request, a finished job or sleep; those four are built from its units and are approximations
 * of what the `polvo` style draws (a raised tentacle, a glyph, a check mark, closed eyes).
 */
export const EMOTION_POSE: Readonly<Record<Emotion, { pose: PoseName; amount: number }>> = {
  happy: { pose: "joy", amount: 1 },
  hello: { pose: "greeting", amount: 1 },
  failed: { pose: "concern", amount: 1 },
  needs: { pose: "asking", amount: 1 },
  done: { pose: "smile", amount: 1 },
  sleeping: { pose: "asleep", amount: 1 },
  working: { pose: "reading", amount: 1 },
};
