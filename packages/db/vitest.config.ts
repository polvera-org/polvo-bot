import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Migration tests replay whole schemas against a real Postgres; under load (parallel
    // steps on the same server) they exceed the 5 s default without being broken.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
