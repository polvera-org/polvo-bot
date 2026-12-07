// The kernel's harness and plugin conformance suites against the scripted fake CLI
// (`fake-pi.mjs`). No real pi, no model, no network.
import { afterAll, describe, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import {
  harnessConformance,
  pluginConformance,
  registerConformance,
  removeRunDirs,
} from "@polvo/kernel/testing";

import { piPlugin } from "../src/plugin.js";
import { API_KEY, FAKE_PI, harness, piFixtures } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

describe("pi harness conformance", () => {
  registerConformance(
    harnessConformance(() => harness(), piFixtures({ made })),
    it,
  );
});

describe("pi plugin conformance", () => {
  registerConformance(pluginConformance(piPlugin), it);
  // Health against the fake CLI, with a key stored: it answers in time, whatever it finds.
  registerConformance(
    pluginConformance(piPlugin, { config: { binaryPath: FAKE_PI }, secrets: { apiKey: API_KEY } }),
    it,
  );
});
