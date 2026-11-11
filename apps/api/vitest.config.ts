import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

// Two projects in one run, sharing one pool of workers: the in-process API suites (`api`), and
// the contract + end-to-end suites over the composed server (`api-e2e`, its own config, also run
// alone with `pnpm test:e2e`). One pool keeps the workers busy across both instead of running
// one after the other.
export default defineConfig({
  test: {
    // `turbo run test` runs 4 packages at once (turbo.json); the API is the heaviest, so 3 here.
    maxWorkers: 3,
    projects: [
      {
        resolve: { alias: workspaceSource },
        test: {
          name: "api",
          include: ["test/**/*.test.ts"],
          exclude: ["test/e2e/**", "test/contract/**", "node_modules/**"],
          // Each file migrates its own throwaway database; under load that needs room.
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      "./test/e2e/vitest.config.ts",
    ],
  },
});
