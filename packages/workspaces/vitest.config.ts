import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    // A worker keeps its modules from one test file to the next instead of importing them again
    // (collect time is most of a small file's cost on a small machine). Safe: no test here mocks
    // a module, and each file opens its own database or temp folder. Same counts with and without.
    isolate: false,
    environment: "node",
    include: ["test/**/*.test.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
