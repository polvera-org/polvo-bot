import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    include: ["test/**/*.test.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Database suites share a Postgres with other parallel steps; under load they need room.
    testTimeout: 30_000,
    // A worker keeps its modules from one test file to the next instead of importing the engine
    // again for each: collect time fell from 122 s to 12 s (2 vCPU) with the same tests passing.
    // Safe here because no engine test mocks a module (vi.mock) and every file opens and closes
    // its own database; a test that needs a fresh module graph must not be added to this package.
    isolate: false,
    hookTimeout: 60_000,
  },
});
