// The kernel's harness and plugin conformance suites, with the Codex profile on the scripted ACP
// agent (`fake-acp.mjs`). No real adapter, no Codex CLI, no network.
import { afterAll, describe, it } from "vitest";

import { fakeAcpFixtures, FAKE_ACP_PATH } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { harnessConformance, pluginConformance, registerConformance, removeRunDirs } from "@polvo/kernel/testing";

import { codexPlugin } from "../src/plugin.js";
import { API_KEY, PROFILE, harness } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

describe("codex harness conformance", () => {
  registerConformance(harnessConformance(() => harness(), fakeAcpFixtures(PROFILE, { made, secrets: [API_KEY] })), it);
});

describe("codex plugin conformance", () => {
  registerConformance(pluginConformance(codexPlugin), it);
  // Health against the fake adapter, with a key stored: it answers in time, whatever it finds.
  registerConformance(
    pluginConformance(codexPlugin, { config: { binaryPath: FAKE_ACP_PATH }, secrets: { apiKey: API_KEY } }),
    it,
  );
});
