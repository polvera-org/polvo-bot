import { execFileSync } from "node:child_process";

import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

import { jsdomStorage, workspaceSource } from "../../vitest.shared.js";

/**
 * This build's id: VITE_POLVO_BUILD when the build is given one (deploy.sh release passes the
 * commit, since its export has no .git), else the checkout's commit, else the build time.
 */
function buildId(): string {
  const given = process.env.VITE_POLVO_BUILD?.trim();
  if (given) return given;
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: import.meta.dirname,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return `t${Date.now().toString(36)}`;
  }
}

/**
 * Writes `version.json` (`{ "build": "<id>" }`) next to index.html. The running app compares it
 * with the id baked into its bundle (src/lib/update.ts) to notice that a newer build is out.
 */
function versionFile(build: string): Plugin {
  return {
    name: "polvo-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify({ build })}\n`,
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const build = buildId();
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  // The in-browser mock server is on by default in dev (no API exists yet). `VITE_MOCK=0 pnpm dev`
  // talks to the real API through the proxy. Production builds default to off, so the mock chunk
  // is never emitted unless a build asks for it with VITE_MOCK=1.
  const mock = env.VITE_MOCK ?? process.env.VITE_MOCK ?? (mode === "development" ? "1" : "0");
  const apiTarget = env.VITE_DEV_API_TARGET ?? "http://localhost:4420";
  return {
    plugins: [react(), versionFile(build)],
    // Inlined so Rollup constant-folds the flag and drops the mock import. Vitest skips it: tests
    // flip the flag per case with vi.stubEnv (and the build id reads as "dev").
    define: process.env.VITEST
      ? {}
      : {
          "import.meta.env.VITE_MOCK": JSON.stringify(mock),
          __POLVO_BUILD__: JSON.stringify(build),
        },
    // Tests read the workspace packages from source (no build needed); dev and build keep `dist/`.
    ...(process.env.VITEST ? { resolve: { alias: workspaceSource } } : {}),
    server: { port: 4410, strictPort: true, proxy: { "/api": { target: apiTarget } } },
    preview: { port: 4410, strictPort: true },
    test: {
      ...jsdomStorage,
      // jsdom, with Node's AbortController and AbortSignal: see the file for why.
      environment: "./test/jsdom-environment.ts",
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
