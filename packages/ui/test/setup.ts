import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(cleanup);

// pnpm checks under its CPU quota (0.4 of a CPU on the check host) sets POLVO_TEST_SLOW_CPU=1: a
// screen that renders in a few rounds then takes longer than Testing Library's 1 s default wait
// for findBy/waitFor. More time to appear, the same assertions. Unset everywhere else.
if (process.env.POLVO_TEST_SLOW_CPU === "1") configure({ asyncUtilTimeout: 5000 });
