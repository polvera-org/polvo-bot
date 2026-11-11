// Shared by the landing page tests (App*.test.tsx). The page is split over several files so
// vitest can run them side by side: the scene tests step a fake clock and are the slow part.
import { act } from "@testing-library/react";
import { afterEach, expect, vi } from "vitest";

/** Scenes run on timers. Animation frames stay real, so the characters are left alone. */
export function fakeClock() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}

export function advance(seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1000);
  });
}

/** Lets time pass, a tenth of a second at a time, until the scene is at `step`. */
export function playUntil(scene: HTMLElement, step: string, limit = 60) {
  for (let tick = 0; tick < limit * 10 && scene.dataset.step !== step; tick++) advance(0.1);
  expect(scene.dataset.step).toBe(step);
}

/**
 * Scene tests step a fake clock a tenth of a second at a time and re-render on each step. That
 * is fast alone, but under a parallel `turbo run test` it can pass the 5 s default (H-26).
 */
export const SCENES = { timeout: 30_000 };

export const scene = (container: HTMLElement, selector: string) =>
  container.querySelector<HTMLElement>(selector)!;

afterEach(() => {
  vi.useRealTimers();
});
