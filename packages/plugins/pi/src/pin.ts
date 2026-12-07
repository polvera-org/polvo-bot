// The pi coding agent this plugin is checked against, as an npm recipe: `npmRecipe` in
// @polvo/engine takes `PI_PIN` as its `NpmPin`. pi ships minors about weekly and breaks things in
// them, so the version is exact. Raise it here and in lock.ts together, and only after checking
// the plugin against the new version (README.md, "Checked against pi 1.8.0").
import { PI_LOCKFILE, PI_MANIFEST } from "./lock.js";

/** The recipe id, also the `bins` key of pi's entry and the harness id. */
export const PI_RECIPE_ID = "pi";

export const PI_PIN = {
  id: PI_RECIPE_ID,
  name: "pi coding agent",
  package: "@earendil-works/pi-coding-agent",
  version: "1.8.0",
  // The package's `bin.pi`: a stub that loads the bundled CLI (`dist/bundle/cli-runtime.js`).
  entry: "dist/bundle/cli.js",
  // `npm ci --ignore-scripts --omit=dev` from the lockfile: 171 MB on linux-x64 (2026-12-07).
  sizeMb: 175,
  manifest: PI_MANIFEST,
  lockfile: PI_LOCKFILE,
} as const;

/** The oldest Node pi 1.8.0 runs on (its `engines.node`, `>=22.19.0`). */
export const PI_NODE_MIN = "22.19.0";
