import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    include: ["test/**/*.test.ts"],
  },
});
