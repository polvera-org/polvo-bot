// polvo/engine-areas against the real tree and the real config (02-engine-boundaries.spec.md,
// "Enforcement"): ENGINE_AREAS names every area on disk and nothing else, its `except` list is
// exactly the imports that need it and has no line from the core or safety, and the block in
// eslint.config.js reaches the engine. Run by `lint:root` with the other rule tests.
import { deepEqual, equal, ok } from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import { ENGINE_AREAS, engineAreas } from "../eslint.config.js";
import polvo from "./index.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const engineSrc = `${root}${ENGINE_AREAS.root}/`;

/**
 * An ESLint over the given blocks only, TypeScript parsed without type information. Inline
 * comments are ignored: an `eslint-disable` of another rule would be an unused directive here,
 * and none may switch this rule off.
 */
const eslintWith = (blocks) =>
  new ESLint({
    cwd: root,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [{ files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } }, { plugins: { polvo } }, ...blocks],
  });

describe("ENGINE_AREAS", () => {
  it("puts every folder and root file of packages/engine/src in exactly one group, and names nothing else", () => {
    const onDisk = readdirSync(engineSrc, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.name.endsWith(".ts"))
      .map((e) => e.name)
      .sort();
    const named = Object.values(ENGINE_AREAS.groups).flat();
    const twice = named.filter((a, i) => named.indexOf(a) !== i);
    deepEqual(twice, [], "an area in two groups");
    deepEqual([...named].sort(), onDisk, "a new, moved or renamed area: classify it in ENGINE_AREAS");
  });

  it("refers only to its own groups", () => {
    const groups = Object.keys(ENGINE_AREAS.groups);
    deepEqual(Object.keys(ENGINE_AREAS.may).sort(), [...groups].sort());
    for (const [g, targets] of Object.entries(ENGINE_AREAS.may))
      for (const t of targets) ok(groups.includes(t), `may.${g} names no group ${t}`);
    for (const g of ENGINE_AREAS.alone) ok(groups.includes(g), `alone names no group ${g}`);
  });

  it("names the package its root belongs to", () => {
    const pkg = JSON.parse(readFileSync(`${engineSrc}../package.json`, "utf8"));
    equal(ENGINE_AREAS.package, pkg.name);
  });

  it("lists in except exactly the imports that break the groups, no stale line and no missing one", async () => {
    const strict = [
      { files: [`${ENGINE_AREAS.root}/**/*.ts`], rules: { "polvo/engine-areas": ["error", { ...ENGINE_AREAS, except: [] }] } },
    ];
    const results = await eslintWith(strict).lintFiles([`${ENGINE_AREAS.root}/**/*.ts`]);
    const found = [];
    for (const r of results)
      for (const m of r.messages) {
        equal(m.ruleId, "polvo/engine-areas", `${r.filePath}:${m.line} ${m.message}`);
        const pair = /`([^`]+)` imports `([^`]+)`/.exec(m.message);
        ok(pair, `${r.filePath}:${m.line} ${m.message}`);
        found.push(`${pair[1]} -> ${pair[2]}`);
      }
    const listed = ENGINE_AREAS.except.map((e) => `${e.from} -> ${e.to}`);
    deepEqual([...new Set(listed)].sort(), [...listed].sort(), "an except line twice");
    // Each import statement is its own message; an except line covers every import of its pair.
    deepEqual([...new Set(found)].sort(), [...listed].sort());
  });

  it("has no except line from the core or safety: those groups import nothing they may not", () => {
    const groupOf = (file) => {
      const area = file.split("/")[0];
      return Object.entries(ENGINE_AREAS.groups).find(([, areas]) => areas.includes(area))?.[0];
    };
    const strict = ENGINE_AREAS.except.filter((e) => ["core", "safety"].includes(groupOf(e.from)));
    deepEqual(strict.map((e) => `${e.from} -> ${e.to}`), []);
    for (const e of ENGINE_AREAS.except) ok(groupOf(e.from), `except names a file in no group: ${e.from}`);
  });

  it("is on for the engine through eslint.config.js: a core file importing product is refused", async () => {
    const eslint = eslintWith(engineAreas);
    const lint = async (code, file) => {
      const [r] = await eslint.lintText(code, { filePath: `${root}${file}` });
      return r.messages.map((m) => m.ruleId);
    };
    const probe = 'export { proposalTools } from "../proposals/index.js";\n';
    deepEqual(await lint(probe, `${ENGINE_AREAS.root}/sessions/probe.ts`), ["polvo/engine-areas"]);
    // Product may import the core.
    deepEqual(await lint('export { createReviewQueue } from "../compose/index.js";\n', `${ENGINE_AREAS.root}/queue/probe.ts`), []);
  });
});
