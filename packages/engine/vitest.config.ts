import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Database suites share a Postgres with other parallel steps; under load they need room.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
