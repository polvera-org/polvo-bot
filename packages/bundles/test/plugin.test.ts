import { describe, it } from "vitest";

import { pluginConformance, registerConformance } from "@polvo/kernel/testing";

import { bundles } from "../src/index.js";

describe("bundles plugin conformance", () => {
  registerConformance(pluginConformance(bundles), it);
});
