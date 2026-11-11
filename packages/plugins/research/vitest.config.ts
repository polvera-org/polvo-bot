import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    include: ["test/**/*.test.ts"],
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Stage and routine tests drive a real Postgres; under load (parallel steps on the same
    // server) a long scenario can pass the 5 s default without being broken.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
