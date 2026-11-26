// The Codex ACP adapter this plugin is checked against (design §6.2), as an npm recipe:
// `npmRecipe` in @polvo/engine takes `CODEX_PIN` as its `NpmPin`. The adapter bundles the Codex
// CLI it drives (`@openai/codex`, held at 0.171.0 by the manifest's `overrides`), so this one
// recipe is the whole install. Raise the versions here and in lock.ts together, and only after
// checking the plugin against the new adapter (README.md, "Checked against").
import { CODEX_LOCKFILE, CODEX_MANIFEST } from "./lock.js";

/** The recipe id, also the `bins` key of the adapter's entry. */
export const CODEX_RECIPE_ID = "codex";

export const CODEX_PIN = {
  id: CODEX_RECIPE_ID,
  name: "Codex ACP adapter",
  package: "@agentclientprotocol/codex-acp",
  version: "2.12.0",
  entry: "dist/index.js",
  // The adapter (~2 MB) and the Codex package for one platform (`npm view` unpackedSize: 444 MB
  // for linux-x64, 442 MB for linux-arm64).
  sizeMb: 450,
  manifest: CODEX_MANIFEST,
  lockfile: CODEX_LOCKFILE,
} as const;

/** The Codex CLI version the pinned adapter drives (the lockfile's `@openai/codex`). */
export const CODEX_CLI_VERSION = "0.171.0";
