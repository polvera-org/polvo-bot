// Avatar wall for review in a browser: `pnpm --filter @polvo/ui preview:avatars` → http://localhost:4405
// Imports the kit from src/, so edits show up live. Not part of the build.
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  esbuild: { jsx: "automatic" },
  server: { port: 4405, strictPort: true },
});
