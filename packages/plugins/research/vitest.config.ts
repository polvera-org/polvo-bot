import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Stage and routine tests drive a real Postgres; under load (parallel steps on the same
    // server) a long scenario can pass the 5 s default without being broken.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
