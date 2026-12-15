// Writes the web mock's automation fixtures (the editor catalog, the bundled automations and the
// validation goldens: generate.mjs) from the real packages' dist/.
// Usage (from the repo root):
//   pnpm web:fixtures            builds those packages, then writes the three files
//   pnpm web:fixtures --check    the same, but only lists the files that differ (exit 1)
// or by hand, after building them:
//   pnpm turbo run build --filter=@polvo/kernel --filter=@polvo/automations \
//     --filter=@polvo/bundles --filter=@polvo/plugin-research --filter=@polvo/plugin-slack
//   node apps/web/test/automations-gen/catalog.mjs "$PWD"           writes the three files
//   node apps/web/test/automations-gen/catalog.mjs "$PWD" --check   lists the files that differ, exit 1
// apps/web/test/automation-fixtures.test.ts runs the same generator in memory, from source, and
// fails when the committed files differ from what it writes.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fixtureFiles } from "./generate.mjs";

const [rootArg, flag] = process.argv.slice(2);
if (!rootArg || (flag && flag !== "--check")) {
  throw new Error("usage: node catalog.mjs <repo-root> [--check]");
}
// Absolute, so the dist imports below are paths and not package names (`pnpm web:fixtures` passes ".").
const root = path.resolve(rootArg);
const dist = (p) => import(path.join(root, "packages", p));
const pkgs = {
  kernel: await dist("kernel/dist/index.js"),
  automations: await dist("automations/dist/index.js"),
  bundles: await dist("bundles/dist/index.js"),
  research: await dist("plugins/research/dist/index.js"),
  slack: await dist("plugins/slack/dist/index.js"),
};
const prettier = await import("prettier");
const files = await fixtureFiles(pkgs, prettier, root);

const stale = [];
for (const [rel, text] of Object.entries(files)) {
  const file = path.join(root, rel);
  if (readFileSync(file, "utf8") === text) continue;
  stale.push(rel);
  if (!flag) writeFileSync(file, text);
}
if (flag) {
  for (const rel of stale) console.log(`differs from the generator: ${rel}`);
  process.exitCode = stale.length > 0 ? 1 : 0;
} else {
  console.log(stale.length > 0 ? `wrote ${stale.join(", ")}` : "the fixtures are up to date");
}
