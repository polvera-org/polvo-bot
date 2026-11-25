import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(cleanup);

// pnpm checks under its CPU quota (0.4 of a CPU on the check host) sets POLVO_TEST_SLOW_CPU=1: a
// screen that renders in a few rounds then takes several times longer than Testing Library's 1 s
// default wait for findBy/waitFor (5 s was still short there), and a long flow longer than the
// test timeout. More time to appear, the same assertions. Unset everywhere else.
if (process.env.POLVO_TEST_SLOW_CPU === "1") {
  configure({ asyncUtilTimeout: 15_000 });
  vi.setConfig({ testTimeout: 90_000 });
}
