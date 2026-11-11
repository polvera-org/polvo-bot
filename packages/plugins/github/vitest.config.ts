import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    include: ["test/**/*.test.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Node and trigger tests drive a real Postgres (TEST_DATABASE_URL) and a local fake GitHub.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
