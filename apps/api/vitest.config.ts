import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

// Two projects in one run, sharing one pool of workers: the in-process API suites (`api`), and
// the contract + end-to-end suites over the composed server (`api-e2e`, its own config, also run
// alone with `pnpm test:e2e`). One pool keeps the workers busy across both instead of running
// one after the other.
export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    // One migrated template database for the run; each file copies it (test/support/global-db.ts).
    globalSetup: ["./test/support/global-db.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json); the API is the heaviest, so 3 here.
    maxWorkers: 3,
    projects: [
      {
        resolve: { alias: workspaceSource },
        test: {
          name: "api",
          include: ["test/**/*.test.ts"],
          exclude: ["test/e2e/**", "test/contract/**", "node_modules/**"],
          // Each file builds the whole API over its own database; under load that needs room.
          testTimeout: 30_000,
          hookTimeout: 60_000,
          // A worker keeps its modules from one file to the next instead of importing the whole
          // API again for each (collect is most of these files' time on a small machine). The
          // composed-server suites (api-e2e) stay isolated: they share process-wide state.
          isolate: false,
        },
      },
      "./test/e2e/vitest.config.ts",
    ],
  },
});
