import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { computeStaticDelta, countSourceLines, lintDelta, rustEdges } from "../pr-static-delta.mjs";
import { HEALTH_TARGET } from "../eslint-health-rules.mjs";

test("uses the six syntax rules at the same thresholds as the lint ratchet", async () => {
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const config = await new ESLint({ cwd }).calculateConfigForFile("packages/base/src/index.ts");
  assert.ok(config);
  assert.equal(Object.keys(HEALTH_TARGET).length, 6);
  for (const [name, [severity, ...options]] of Object.entries(HEALTH_TARGET)) {
    assert.equal(severity, "warn");
    assert.deepEqual(config.rules[name], [1, ...options], name);
  }
  const branches = Array.from({ length: 21 }, (_, i) => `if (a === ${i}) a++;`).join("\n");
  const body = [
    "export function f(a,b,c,d,e,f) {",
    branches,
    ...Array.from({ length: 5 }, () => "if (a) {"),
    ...Array.from({ length: 5 }, () => "a.forEach(() => {"),
    ...Array.from({ length: 505 }, () => "a++;"),
    ...Array.from({ length: 5 }, () => "});"),
    ...Array.from({ length: 5 }, () => "}"),
    "}",
  ].join("\n");
  const result = await lintDelta([
    { path: "packages/base/src/new.ts", before: "", after: body },
    { path: "packages/base/src/old.ts", before: body, after: "" },
  ]);
  assert.deepEqual(
    result.byRule,
    Object.fromEntries(
      Object.keys(HEALTH_TARGET).map((id) => {
        const count = id === "max-lines-per-function" ? 6 : 1;
        return [id, { added: count, removed: count, net: 0 }];
      }),
    ),
  );
  assert.equal(result.warningsAdded, 11);
  assert.equal(result.warningsRemoved, 11);
  assert.equal(result.netDelta, 0);
});

test("counts source lines across block comments and extracts renamed Rust dependency edges", () => {
  assert.equal(
    countSourceLines("/* opening\ncomment\n*/ let x = 1;\n// comment\n\nlet y = 2;", "rust"),
    2,
  );
  const files = new Map([
    ["Cargo.toml", '[workspace]\nmembers = ["crates/*"]'],
    [
      "crates/a/Cargo.toml",
      '[package]\nname = "a"\n[dev-dependencies]\nother = { package = "b", path = "../b" }',
    ],
    ["crates/b/Cargo.toml", '[package]\nname = "b"'],
  ]);
  assert.deepEqual(rustEdges(files), [{ fromPkg: "a", toPkg: "b", kind: "cargo_toml" }]);
});

function fixtureRepo(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), "polvo-static-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "quality test");
  const write = (file, content) => {
    file = path.join(cwd, file);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const commit = (label) => {
    git("add", "--all");
    git("commit", "-qm", label);
    return git("rev-parse", "HEAD");
  };
  return { cwd, write, commit };
}

const lines = (name, count) =>
  Array.from({ length: count }, (_, i) => `const ${name}_${i} = ${i};\n`).join("");

test("measures added, modified, deleted and renamed files at the requested Git revisions", async (t) => {
  const { cwd, write, commit } = fixtureRepo(t);
  const dir = "packages/fixture/src";
  write("eslint.config.js", "");
  write(`${dir}/deleted.ts`, lines("gone", 501) + "function f(a,b,c,d,e,f) {}");
  write(`${dir}/changed.ts`, lines("changed", 500));
  write(`${dir}/original.ts`, lines("original", 501));
  const base = commit("base");
  rmSync(path.join(cwd, dir, "deleted.ts"));
  renameSync(path.join(cwd, dir, "original.ts"), path.join(cwd, dir, "renamed.ts"));
  write(`${dir}/renamed.ts`, lines("original", 502));
  write(`${dir}/changed.ts`, lines("changed", 501));
  write(`${dir}/added.ts`, lines("added", 501));
  const head = commit("head");
  write(`${dir}/renamed.ts`, "working copy");
  const result = await computeStaticDelta({ cwd, base, head });
  assert.deepEqual(result.largeFiles, [
    { path: `${dir}/added.ts`, linesBefore: 0, linesAfter: 501, linesDelta: 501 },
    { path: `${dir}/changed.ts`, linesBefore: 500, linesAfter: 501, linesDelta: 1 },
    { path: `${dir}/renamed.ts`, linesBefore: 501, linesAfter: 502, linesDelta: 1 },
  ]);
  assert.equal(result.largeFilesGrown, 3);
  assert.deepEqual(result.eslint.byRule["max-lines"], { added: 2, removed: 1, net: 1 });
  assert.deepEqual(result.eslint.byRule["max-params"], { added: 0, removed: 1, net: -1 });
});

test("detects a Rust workspace and compares crate dependencies without ESLint", async (t) => {
  const { cwd, write, commit } = fixtureRepo(t);
  write("Cargo.toml", '[workspace]\nmembers = ["crates/*"]');
  write("crates/a/Cargo.toml", '[package]\nname = "a"');
  write("crates/b/Cargo.toml", '[package]\nname = "b"');
  write("crates/a/src/lib.rs", lines("code", 500));
  const base = commit("base");
  write("crates/a/Cargo.toml", '[package]\nname = "a"\n[dependencies]\nb = { path = "../b" }');
  write("crates/a/src/lib.rs", lines("code", 501));
  const result = await computeStaticDelta({ cwd, base, head: commit("head") });
  assert.equal(result.lang, "rust");
  assert.equal(result.eslint, null);
  assert.equal(result.eslintUnavailableReason, "not_applicable_rust");
  assert.equal(result.largeFilesGrown, 1);
  assert.deepEqual(result.importGraph.newCrossPackageEdges, [
    { fromPkg: "a", toPkg: "b", kind: "cargo_toml" },
  ]);
});
