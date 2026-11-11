import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../../../vitest.shared.js";

// The end-to-end suite (step `assemble`): the composed process over real HTTP. Files run one at
// a time: each boots a whole server, and the database pool of `@polvo/db` is process-wide.
export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    root: new URL("../..", import.meta.url).pathname,
    // The contract tests (step `integrate-*`) boot the same composed process.
    include: ["test/e2e/**/*.test.ts", "test/contract/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
