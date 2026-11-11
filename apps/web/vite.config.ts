import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

import { workspaceSource } from "../../vitest.shared.js";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  // The in-browser mock server is on by default in dev (no API exists yet). `VITE_MOCK=0 pnpm dev`
  // talks to the real API through the proxy. Production builds default to off, so the mock chunk
  // is never emitted unless a build asks for it with VITE_MOCK=1.
  const mock = env.VITE_MOCK ?? process.env.VITE_MOCK ?? (mode === "development" ? "1" : "0");
  const apiTarget = env.VITE_DEV_API_TARGET ?? "http://localhost:4420";
  return {
    plugins: [react()],
    // Inlined so Rollup constant-folds the flag and drops the mock import. Vitest skips it: tests
    // flip the flag per case with vi.stubEnv.
    define: process.env.VITEST ? {} : { "import.meta.env.VITE_MOCK": JSON.stringify(mock) },
    // Tests read the workspace packages from source (no build needed); dev and build keep `dist/`.
    ...(process.env.VITEST ? { resolve: { alias: workspaceSource } } : {}),
    server: { port: 4410, strictPort: true, proxy: { "/api": { target: apiTarget } } },
    preview: { port: 4410, strictPort: true },
    test: {
      environment: "jsdom",
      setupFiles: ["./test/setup.ts"],
      css: false,
      include: ["test/**/*.test.{ts,tsx}"],
      // Several agents share one machine during the build; a loaded CPU pushed honest tests past
      // the 5 s default. Tests stay fast by design; this only stops load from failing them.
      testTimeout: 20000,
      // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
      maxWorkers: 2,
    },
  };
});
