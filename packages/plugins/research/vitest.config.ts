import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    // A worker keeps its modules from one test file to the next instead of importing them again
    // (collect time is most of a small file's cost on a small machine). Safe: no test here mocks
    // a module, and each file opens its own database or temp folder. Same counts with and without.
    isolate: false,
    include: ["test/**/*.test.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Stage and routine tests drive a real Postgres; under load (parallel steps on the same
    // server) a long scenario can pass the 5 s default without being broken.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
