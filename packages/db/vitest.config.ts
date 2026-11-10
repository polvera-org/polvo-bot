import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Migration tests replay whole schemas against a real Postgres; under load (parallel
    // steps on the same server) they exceed the 5 s default without being broken.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
