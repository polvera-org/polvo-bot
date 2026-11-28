// node --test scripts/package-edges.test.mjs
// The four fixed package edges (package-edges.mjs): each fires on a fixture tree, a renamed
// package a rule names is reported, and this repository passes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { workspace } from "./cross-reads.mjs";
import { check } from "./package-edges.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(path.join(tmpdir(), "package-edges-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

/** A workspace that passes, with `over` merged in: { "<dir>": package.json, or null to drop }. */
function fixture(over = {}) {
  const root = path.join(tmp, `w${n++}`);
  const pkgs = {
    "apps/api": {
      name: "@polvo/api",
      dependencies: { "@polvo/engine": "workspace:*", "@polvo/plugin-slack": "workspace:*" },
    },
    "packages/base": { name: "@polvo/base" },
    "packages/kernel": { name: "@polvo/kernel", dependencies: { "@polvo/base": "*", zod: "1" } },
    "packages/engine": { name: "@polvo/engine", dependencies: { "@polvo/kernel": "*" } },
    "packages/plugins/slack": { name: "@polvo/plugin-slack", dependencies: { "@polvo/kernel": "*" } },
    "packages/character": { name: "@polvo/character", peerDependencies: { react: "*" } },
    ...over,
  };
  for (const [dir, pj] of Object.entries(pkgs)) {
    if (pj === null) continue;
    mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, dir, "package.json"), JSON.stringify(pj));
  }
  return workspace(root);
}

const messages = (over) => check(fixture(over)).map((b) => b.message);

test("a tree that keeps the four rules passes; packages outside the workspace do not count", () => {
  assert.deepEqual(messages(), []);
});

test("a plugin that depends on the engine fails, in any dependency list", () => {
  assert.deepEqual(
    messages({
      "packages/plugins/slack": {
        name: "@polvo/plugin-slack",
        devDependencies: { "@polvo/engine": "workspace:*" },
      },
    }),
    ["packages/plugins/slack/package.json lists @polvo/engine. Only @polvo/api may."],
  );
});

test("a package other than the API that depends on a plugin fails", () => {
  assert.deepEqual(
    messages({
      "packages/engine": {
        name: "@polvo/engine",
        dependencies: { "@polvo/kernel": "*", "@polvo/plugin-slack": "*" },
      },
    }),
    ["packages/engine/package.json lists @polvo/plugin-slack. Only @polvo/api may list a plugin."],
  );
});

test("the kernel depending on any workspace package but base fails", () => {
  assert.deepEqual(
    messages({
      "packages/kernel": { name: "@polvo/kernel", peerDependencies: { "@polvo/engine": "*" } },
    }),
    [
      "packages/kernel/package.json lists @polvo/engine. Only @polvo/api may.",
      "packages/kernel/package.json lists @polvo/engine. @polvo/kernel depends on @polvo/base only.",
    ],
  );
});

test("the character engine depending on any workspace package fails", () => {
  assert.deepEqual(
    messages({
      "packages/character": {
        name: "@polvo/character",
        dependencies: { "@polvo/base": "*", react: "*" },
      },
    }),
    ["packages/character/package.json lists @polvo/base. @polvo/character depends on no workspace package."],
  );
});

test("a package a rule names that is gone (renamed) is reported, so no rule stops unseen", () => {
  assert.deepEqual(messages({ "packages/engine": null, "packages/plugins/slack": null }), [
    "@polvo/engine is not a workspace package",
    "no workspace package is named @polvo/plugin-*",
  ]);
  assert.deepEqual(messages({ "apps/api": { name: "@polvo/server" } }), [
    "@polvo/api is not a workspace package",
  ]);
});

test("this repository keeps the four rules", () => {
  assert.deepEqual(check(workspace(ROOT)), []);
});

test("the script, as lint:root runs it, passes this repository", () => {
  const script = path.join(ROOT, "scripts/package-edges.mjs");
  const out = execFileSync(process.execPath, [script, "--strict"], { encoding: "utf8" });
  assert.match(out, /^package edges: only @polvo\/api depends on the engine or a plugin/);
});
