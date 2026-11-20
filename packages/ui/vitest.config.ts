import { defineConfig } from "vitest/config";

import { jsdomStorage, workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    ...jsdomStorage,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    css: false,
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
  },
});
