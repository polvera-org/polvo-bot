// The kernel's harness and plugin conformance suites, with the crabagent profile on the scripted
// ACP agent (`fake-acp.mjs`). No real binary, no sandbox, no network.
import { afterAll, describe, it } from "vitest";

import { FAKE_ACP_TURNS, fakeAcpFixtures, fakeAcpRequest, FAKE_ACP_PATH } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { harnessConformance, pluginConformance, registerConformance, removeRunDirs, type HarnessFixtures } from "@polvo/kernel/testing";

import { crabagentPlugin } from "../src/plugin.js";
import { crabagentProfile } from "../src/profile.js";
import { API_KEY, PROFILE, harness, options, usage } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const ANTHROPIC = crabagentProfile(options({ provider: "anthropic" }));

/** The base's fixtures, with a reply that reports its cost: with Anthropic the cost is `exact`. */
function anthropicFixtures(): HarnessFixtures {
  const base = fakeAcpFixtures(ANTHROPIC, { made, secrets: [API_KEY] });
  return {
    ...base,
    request(scenario) {
      const req = base.request(scenario) as RunRequest;
      if (scenario !== "reply") return req;
      return fakeAcpRequest({
        profile: ANTHROPIC,
        turn: [usage({ sessionUsd: 0.03, runUsd: 0.01 }), ...FAKE_ACP_TURNS.reply],
        made,
        request: { mcp: req.mcp },
      });
    },
  };
}

describe("crabagent harness conformance", () => {
  registerConformance(harnessConformance(() => harness(), fakeAcpFixtures(PROFILE, { made, secrets: [API_KEY] })), it);
});

describe("crabagent harness conformance, Anthropic", () => {
  registerConformance(harnessConformance(() => harness({ profile: ANTHROPIC }), anthropicFixtures()), it);
});

describe("crabagent plugin conformance", () => {
  registerConformance(pluginConformance(crabagentPlugin), it);
  // Health against the fake, with a backend chosen and a key stored: it answers in time.
  registerConformance(
    pluginConformance(crabagentPlugin, { config: { binaryPath: FAKE_ACP_PATH, backend: "libkrun" }, secrets: { apiKey: API_KEY } }),
    it,
  );
});
