import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Node and trigger tests drive a real Postgres (TEST_DATABASE_URL) and a local fake GitHub.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
