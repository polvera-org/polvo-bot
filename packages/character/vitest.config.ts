import { defineConfig } from "vitest/config";

import { jsdomStorage, workspaceSource } from "../../vitest.shared.js";

export default defineConfig({
  resolve: { alias: workspaceSource },
  test: {
    ...jsdomStorage,
    // The shared loop runs on requestAnimationFrame and reads document.hidden.
    environment: "jsdom",
    include: ["test/**/*.test.ts"],
  },
});
