import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../../../vitest.shared.js";

// The end-to-end suite (step `assemble`): the composed process over real HTTP, and the contract
// tests (step `integrate-*`) that boot the same composed process. Files run in parallel: each
// file has its own throwaway database, temp data dir and random ports, and runs in its own worker
// process, so the process-wide database pool of `@polvo/db` is never shared between files.
export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    name: "api-e2e",
    root: new URL("../..", import.meta.url).pathname,
    include: ["test/e2e/**/*.test.ts", "test/contract/**/*.test.ts"],
    pool: "forks",
    // The run's migrated template database (also listed by ../../vitest.config.ts; created once).
    globalSetup: ["./test/support/global-db.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json); each file here boots a whole server.
    maxWorkers: 3,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
