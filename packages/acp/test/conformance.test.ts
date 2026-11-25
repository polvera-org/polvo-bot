// The base, with a neutral test profile, passes the kernel's harness conformance suite against the
// scripted agent (`fake-acp.mjs`): reply, resume, tool, error, crash, hang, probe, prepare.
import { afterAll, describe, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { registerConformance, harnessConformance, removeRunDirs } from "@polvo/kernel/testing";

import { createAcpHarness } from "../src/index.js";
import { fakeAcpFixtures } from "../src/testing.js";
import { TEST_PROFILE, testOptions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

describe("createAcpHarness with a test profile", () => {
  registerConformance(
    harnessConformance(
      () => createAcpHarness(TEST_PROFILE, testOptions({ auth: (fn) => fn({ kind: "secret", value: "k".repeat(40) }) })),
      fakeAcpFixtures(TEST_PROFILE, { made, secrets: ["k".repeat(40)] }),
    ),
    it,
  );
});
