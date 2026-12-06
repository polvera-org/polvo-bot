import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { jsdomStorage, workspaceSource } from "../../vitest.shared.js";

// Dev ports are fixed per app (www 4400, web 4410, api 4420): fail loudly instead of drifting.
export default defineConfig({
  plugins: [react()],
  // Tests read the workspace packages from source (no build needed); dev and build keep `dist/`.
  ...(process.env.VITEST ? { resolve: { alias: workspaceSource } } : {}),
  // Two pages, one app: /waitlist has its own title, description and canonical (waitlist.html).
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        waitlist: fileURLToPath(new URL("./waitlist.html", import.meta.url)),
      },
    },
  },
  server: { port: 4400, strictPort: true },
  preview: { port: 4400, strictPort: true },
  test: {
    ...jsdomStorage,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    css: false,
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Each App test renders the whole landing page in jsdom (and the scene tests step it 600
    // times); next to other packages that passes the 5 s default. Same room as apps/web.
    testTimeout: 20_000,
  },
});
