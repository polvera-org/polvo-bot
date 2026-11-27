import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    include: ["test/**/*.test.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Every test talks to a local fake ElevenLabs; the conformance leak check waits up to 6 s.
    testTimeout: 30_000,
  },
});
