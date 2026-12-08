/*
 * The contract every character style implements (docs/plans/polvo-voice-calls.md, section 9). A
 * style draws an agent: a still picture for lists, and a live character for a call or a hero. The
 * app stores a `Look` per agent and never needs to know how a style draws it.
 */

/** A value that survives `JSON.stringify` and `JSON.parse` unchanged. */
export type LookValue =
  string | number | boolean | null | LookValue[] | { [key: string]: LookValue };

/**
 * What makes one agent look like itself in one style. It is stored as JSON
 * (`agents.character_look`), so it holds only plain values. The envelope is the same for every
 * style; `data` belongs to the style named in `style`, and `version` lets a style read an older
 * shape of its own data.
 */
export interface Look {
  style: string;
  version: number;
  data: { [key: string]: LookValue };
}

/** What the live character is doing in a conversation. */
export type CharacterState = "idle" | "listening" | "thinking" | "talking";

export const CHARACTER_STATES: readonly CharacterState[] = [
  "idle",
  "listening",
  "thinking",
  "talking",
];

/** A feeling shown over the state. Every style draws each one. */
export type Emotion = "happy" | "hello" | "failed" | "needs" | "done" | "sleeping" | "working";

export const EMOTIONS: readonly Emotion[] = [
  "happy",
  "hello",
  "failed",
  "needs",
  "done",
  "sleeping",
  "working",
];

export function isCharacterState(name: unknown): name is CharacterState {
  return typeof name === "string" && (CHARACTER_STATES as readonly string[]).includes(name);
}

export function isEmotion(name: unknown): name is Emotion {
  return typeof name === "string" && (EMOTIONS as readonly string[]).includes(name);
}

/**
 * A still picture of an agent.
 * - `svg`: SVG markup. Its colours are CSS custom properties (the `--polvo-char-*` tokens), so it
 *   must be put into the page (inline), not used as an `<img>` source.
 * - `image`: a URL an `<img>` can show (a `data:` URL of a rendered canvas, for example).
 */
export type AvatarSource =
  | { kind: "svg"; markup: string; width: number; height: number }
  | { kind: "image"; url: string; width: number; height: number };

/** A live character drawn into an element. */
export interface CharacterHandle {
  setState(state: CharacterState): void;
  /**
   * Show a feeling over the state, from 0 (none) to 1. It stays until another one is shown or
   * `express` is called with a strength of 0. A style that cannot draw degrees shows any strength
   * above 0 in full.
   */
  express(emotion: Emotion, strength: number): void;
  /** Loudness of the agent's voice, 0 to 1, for the mouth. Values outside are clamped; 0 closes it. */
  setLevel(level: number): void;
  /**
   * Something to attend to, usually the pointer, in the drawing's own 100 x 100 space (it may lie
   * outside it); null lets go. A style shows it as it likes: the eyes follow it, and `silhouette`
   * adds depth as it comes close. Optional: a style without it ignores the pointer.
   * `followPointer` sends the pointer here.
   */
  attend?(point: readonly [number, number] | null): void;
  /** The element changed size: draw for the new one. */
  resize(): void;
  /** Stop drawing and take the character out of the element. Leaves no timer, frame or context. */
  dispose(): void;
}

/** What a still picture shows besides the look. A style that cannot draw them ignores them. */
export interface AvatarOptions {
  /** What it is doing. */
  state?: CharacterState;
  /** A feeling over the state. */
  emotion?: Emotion | null;
}

/** One way of drawing agents. */
export interface CharacterStyle {
  /**
   * Stable id, stored with the agent: `silhouette` or `polvo` (rows may hold the removed `dither`). Lowercase
   * letters, digits and dashes.
   */
  id: string;
  name: string;
  /** A look for an agent that has none, stable for the same seed (`agents.avatar_seed`, else the name). */
  defaultLook(seed: string): Look;
  /** A still picture for lists and chat headers, `size` pixels square. Cheap: no animation loop. */
  avatar(look: Look, size: number, options?: AvatarOptions): AvatarSource;
  /** The live character, drawn into `el` and sized to it. */
  mount(el: HTMLElement, look: Look): CharacterHandle;
}
