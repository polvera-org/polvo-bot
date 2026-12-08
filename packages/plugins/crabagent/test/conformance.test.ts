// The kernel's harness and plugin conformance suites, with the crabagent profile on the scripted
// ACP agent (`fake-acp.mjs`). No real binary, no sandbox, no network.
import { afterAll, describe, it } from "vitest";

import { FAKE_ACP_TURNS, fakeAcpFixtures, fakeAcpRequest, FAKE_ACP_PATH } from "@polvo/acp/testing";
import type { AcpProfile } from "@polvo/acp";
import type { RunRequest } from "@polvo/kernel";
import { harnessConformance, pluginConformance, registerConformance, removeRunDirs, type HarnessFixtures } from "@polvo/kernel/testing";

import { crabagentPlugin } from "../src/plugin.js";
import { crabagentProfile } from "../src/profile.js";
import { API_KEY, PROFILE, harness, options, usage } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const ANTHROPIC = crabagentProfile(options({ provider: "anthropic" }));
// No cost from crabagent: the engine estimates.
const OPENCODE = crabagentProfile(options({ provider: "opencode" }));

/**
 * The base's fixtures, with a reply that reports its cost: with OpenRouter (the default) and
 * Anthropic the cost is `exact`.
 */
function costFixtures(profile: AcpProfile): HarnessFixtures {
  const base = fakeAcpFixtures(profile, { made, secrets: [API_KEY] });
  return {
    ...base,
    request(scenario) {
      const req = base.request(scenario) as RunRequest;
      if (scenario !== "reply") return req;
      return fakeAcpRequest({
        profile,
        turn: [usage({ sessionUsd: 0.03, runUsd: 0.01 }), ...FAKE_ACP_TURNS.reply],
        made,
        request: { mcp: req.mcp, ...(req.model ? { model: req.model } : {}) },
      });
    },
  };
}

describe("crabagent harness conformance", () => {
  registerConformance(harnessConformance(() => harness(), costFixtures(PROFILE)), it);
});

describe("crabagent harness conformance, Anthropic", () => {
  registerConformance(harnessConformance(() => harness({ profile: ANTHROPIC }), costFixtures(ANTHROPIC)), it);
});

describe("crabagent harness conformance, OpenCode (no cost)", () => {
  registerConformance(harnessConformance(() => harness({ profile: OPENCODE }), fakeAcpFixtures(OPENCODE, { made, secrets: [API_KEY] })), it);
});

describe("crabagent plugin conformance", () => {
  registerConformance(pluginConformance(crabagentPlugin), it);
  // Health against the fake, with a backend chosen and a key stored: it answers in time.
  registerConformance(
    pluginConformance(crabagentPlugin, { config: { binaryPath: FAKE_ACP_PATH, backend: "libkrun" }, secrets: { apiKey: API_KEY } }),
    it,
  );
});
