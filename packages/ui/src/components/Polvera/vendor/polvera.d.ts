/*
 * Types for the vendored polvera character engine (the subset the kit calls).
 *
 * polvera.js is a byte-for-byte copy of
 *   a private polvera-org repository  packages/engine/polvera.js  (commit b6da1df, 2026-11-09)
 *   sha256 c2839c54f9df0028bf2739d877bea1ff4718ab1a44d3af9dbb5a4bf39ff2ff74
 * Do not edit it here. Change the engine at its source and copy it again.
 */
export type PolveraTheme = "paper" | "cobalt" | "solid";

export interface PolveraOptions {
  canvas?: HTMLCanvasElement | null;
  theme?: PolveraTheme;
  seed?: number;
  pointer?: boolean;
  reducedMotion?: boolean;
}

export interface Polvera {
  start(): Polvera;
  stop(): Polvera;
  step(dt: number): Polvera;
  render(): Polvera;
  emote(name: string, opts?: { hold?: number }): unknown;
  express(name: string, opts?: { hold?: number }): unknown;
  say(text: string, opts?: { wpm?: number }): unknown;
  lookAt(x: number, y: number, opts?: { hold?: number }): unknown;
  setTheme(theme: PolveraTheme): unknown;
  setReducedMotion(reduced: boolean): void;
}

export function createPolvera(opts?: PolveraOptions): Polvera;
