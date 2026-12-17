import "@testing-library/jest-dom/vitest";

import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* storage unavailable */
  }
});

// pnpm checks under its CPU quota (0.4 of a CPU on the check host) sets POLVO_TEST_SLOW_CPU=1: a
// screen that renders in a few rounds then takes several times longer than Testing Library's 1 s
// default wait for findBy/waitFor (5 s was still short there), and a long flow longer than the
// test timeout. More time to appear, the same assertions. Unset everywhere else.
if (process.env.POLVO_TEST_SLOW_CPU === "1") {
  configure({ asyncUtilTimeout: 15_000 });
  vi.setConfig({ testTimeout: 90_000 });
}

// jsdom has no 2D canvas. Returning null is what a browser without one does: polvera (the kit's
// `Polvera`) keeps its still mark and never loads the character engine.
HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext;

// jsdom lacks these; the kit feature-detects most, stubs keep the rest quiet.
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

// jsdom lays nothing out. The markdown editor (ProseMirror) asks where a click or the caret is;
// with no layout, the answer is "nowhere" and it falls back to the DOM selection, as it does for
// a hidden editor in a browser.
if (typeof document.elementFromPoint !== "function") {
  document.elementFromPoint = () => null;
}
const noRect = (): DOMRect => ({
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  toJSON: () => ({}),
});
if (typeof Range.prototype.getBoundingClientRect !== "function") {
  Range.prototype.getBoundingClientRect = noRect;
}
if (typeof Range.prototype.getClientRects !== "function") {
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null });
}
