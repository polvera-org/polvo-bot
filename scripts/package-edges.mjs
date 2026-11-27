// node scripts/package-edges.mjs [--strict]: four package edges that hold whatever else the
// package.json files say (docs/plans/project-structure/02-engine-boundaries.spec.md, sub-step B,
// with owner decision L3: these rules only, no table of every edge).
//
//   - Only @polvo/api depends on @polvo/engine.
//   - Only @polvo/api depends on a plugin (@polvo/plugin-*).
//   - @polvo/kernel depends on no workspace package but @polvo/base.
//   - @polvo/character depends on no workspace package (docs/plans/polvo-voice-calls.md, 9).
//
// A package edge is a workspace package in any dependency list of a package.json; pnpm's layout
// makes an undeclared @polvo/* import fail the typecheck, and scripts/cross-reads.mjs covers
// tests, so the declared edges are the imports. The rules name packages, not paths: when a package
// they name is gone (renamed), that is reported too, so a rule cannot stop applying unseen.
//
// One line per broken edge; with --strict (as `pnpm lint:root` runs it) any line fails the run.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { workspace } from "./cross-reads.mjs";

/** The composition root: the one package that may depend on the engine and the plugins. */
export const ROOT_PACKAGE = "@polvo/api";
export const ENGINE = "@polvo/engine";
export const KERNEL = "@polvo/kernel";
/** What the kernel may depend on. */
export const KERNEL_MAY = ["@polvo/base"];
/** The character engine: no workspace dependency, so any app or style can take it alone. */
export const CHARACTER = "@polvo/character";
const PLUGIN = /^@polvo\/plugin-/;

/**
 * The broken edges of `packages` ([{ name, dir, deps: [workspace names] }], as cross-reads.mjs's
 * workspace() returns them), as [{ dir, message }].
 */
export function check(packages) {
  const out = [];
  const names = new Set(packages.map((p) => p.name));
  for (const n of [ROOT_PACKAGE, ENGINE, KERNEL, ...KERNEL_MAY, CHARACTER]) {
    if (!names.has(n)) out.push({ dir: "", message: `${n} is not a workspace package` });
  }
  if (![...names].some((n) => PLUGIN.test(n)))
    out.push({ dir: "", message: "no workspace package is named @polvo/plugin-*" });
  for (const p of packages) {
    const at = `${p.dir}/package.json`;
    if (p.name === ROOT_PACKAGE) continue;
    if (p.deps.includes(ENGINE))
      out.push({ dir: p.dir, message: `${at} lists ${ENGINE}. Only ${ROOT_PACKAGE} may.` });
    for (const d of p.deps.filter((n) => PLUGIN.test(n)))
      out.push({ dir: p.dir, message: `${at} lists ${d}. Only ${ROOT_PACKAGE} may list a plugin.` });
    if (p.name === CHARACTER) {
      for (const d of p.deps)
        out.push({ dir: p.dir, message: `${at} lists ${d}. ${CHARACTER} depends on no workspace package.` });
    }
    if (p.name !== KERNEL) continue;
    for (const d of p.deps.filter((n) => !KERNEL_MAY.includes(n))) {
      const only = KERNEL_MAY.join(", ");
      out.push({ dir: p.dir, message: `${at} lists ${d}. ${KERNEL} depends on ${only} only.` });
    }
  }
  return out;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const strict = process.argv.includes("--strict");
  const bad = check(workspace(root));
  if (bad.length === 0) {
    process.stdout.write(
      `package edges: only ${ROOT_PACKAGE} depends on the engine or a plugin; ` +
        `${KERNEL} on ${KERNEL_MAY.join(", ")} only; ${CHARACTER} on none\n`,
    );
    return;
  }
  const level = strict ? "error" : "warning";
  for (const b of bad) process.stdout.write(`${level}: ${b.message}\n`);
  if (strict) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
