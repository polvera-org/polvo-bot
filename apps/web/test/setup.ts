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
  } catch {
    /* storage unavailable */
  }
});

// pnpm checks under its CPU quota (0.4 of a CPU on the check host) sets POLVO_TEST_SLOW_CPU=1: a
// screen that renders in a few rounds then takes longer than Testing Library's 1 s default wait
// for findBy/waitFor. More time to appear, the same assertions. Unset everywhere else.
if (process.env.POLVO_TEST_SLOW_CPU === "1") configure({ asyncUtilTimeout: 5000 });

// jsdom has no 2D canvas. Returning null is what a browser without one does: polvera (the kit's
// `Polvera`) keeps its still mark and never loads the character engine.
HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext;

// jsdom lacks these; the kit feature-detects most, stubs keep the rest quiet.
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}
