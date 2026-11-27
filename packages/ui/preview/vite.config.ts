// Avatar wall for review in a browser: `pnpm --filter @polvo/ui preview:avatars` → http://localhost:4405
// and the character in a call (listening, talking from a fake voice) at /voice.html.
// Imports the kit from src/, and @polvo/character from its src/ too, so edits show up live. Not
// part of the build.
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

import { workspaceSource } from "../../../vitest.shared.js";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: { alias: workspaceSource },
  esbuild: { jsx: "automatic" },
  server: { port: 4405, strictPort: true },
});
