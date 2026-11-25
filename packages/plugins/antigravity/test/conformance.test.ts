// The kernel's harness and plugin conformance suites for Antigravity, against the scripted agent
// (`fake-acp.mjs`, started where `agy` would be). No real `agy`, no network.
import { afterAll, describe, it } from "vitest";

import { createAcpHarness } from "@polvo/acp";
import { FAKE_ACP_PATH, fakeAcpFixtures } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { harnessConformance, pluginConformance, registerConformance, removeRunDirs } from "@polvo/kernel/testing";

import { antigravityPlugin, antigravityProfile } from "../src/index.js";
import { API_KEY, agyOptions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

describe("antigravity harness conformance", () => {
  registerConformance(
    harnessConformance(
      () => createAcpHarness(antigravityProfile, agyOptions()),
      fakeAcpFixtures(antigravityProfile, { made, secrets: [API_KEY] }),
    ),
    it,
  );
});

describe("antigravity plugin conformance", () => {
  // No binary: health reports it missing, enable still registers the harness.
  registerConformance(pluginConformance(antigravityPlugin), it);
  // The fake where agy would be, with a key: the probe gets no script and reports unavailable.
  registerConformance(
    pluginConformance(antigravityPlugin, {
      config: { binaryPath: FAKE_ACP_PATH, approvals: "auto" },
      secrets: { apiKey: API_KEY },
    }),
    it,
  );
});
