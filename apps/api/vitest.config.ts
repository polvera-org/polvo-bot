import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    include: ["test/**/*.test.ts"],
    // `test/e2e/**` belongs to the `assemble` step and runs against the composed app; so do the
    // contract tests (`test/contract/**`), which run with the e2e config, one file at a time.
    exclude: ["test/e2e/**", "test/contract/**", "node_modules/**"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Each file migrates its own throwaway database; under load that needs room.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
