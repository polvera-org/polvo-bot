// node --test scripts/test-lanes.test.mjs
// The serial test lane (test-lanes.mjs): the vitest flags each lane gets, and that the list matches
// the repository: every path exists, and CI's union of the paths (passed to every package of a job)
// excludes nothing in a package that has no serial lane.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SERIAL,
  excludeGlob,
  hasNonIsolationSerial,
  hasSerial,
  inSerial,
  parallelArgs,
  serialArgs,
  serialPaths,
} from "./test-lanes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIST = { a: ["test/slow/", "test/clock.test.ts"], b: ["test/slow/"] };

describe("lane arguments", () => {
  test("a folder excludes everything under it; a file excludes itself", () => {
    assert.equal(excludeGlob("test/slow/"), "test/slow/**");
    assert.equal(excludeGlob("test/clock.test.ts"), "test/clock.test.ts");
  });

  test("per package, and the union for every package", () => {
    assert.deepEqual(parallelArgs("a", LIST), [
      "--exclude=test/slow/**",
      "--exclude=test/clock.test.ts",
    ]);
    assert.deepEqual(parallelArgs("c", LIST), []);
    assert.deepEqual(parallelArgs(undefined, LIST), [
      "--exclude=test/clock.test.ts",
      "--exclude=test/slow/**",
    ]);
    assert.deepEqual(serialArgs("b", LIST), ["test/slow/"]);
    assert.deepEqual(serialArgs(undefined, LIST), ["test/clock.test.ts", "test/slow/"]);
    assert.deepEqual(serialPaths(LIST), ["test/clock.test.ts", "test/slow/"]);
  });

  test("membership", () => {
    assert.equal(hasSerial("a", LIST), true);
    assert.equal(hasSerial("c", LIST), false);
    assert.equal(inSerial("test/slow/x.test.ts", "b", LIST), true);
    assert.equal(inSerial("test/clock.test.ts", "b", LIST), false);
    assert.equal(inSerial("test/clock.test.ts", undefined, LIST), true);
    assert.equal(inSerial("test/slower/x.test.ts", "a", LIST), false);
  });

  test("a serial lane outside the workspace container: only paths other than test/isolation/", () => {
    const list = {
      walls: ["test/isolation/"],
      mixed: ["test/sandbox/", "test/isolation/"],
      file: ["test/clock.test.ts"],
      none: [],
    };
    assert.equal(hasNonIsolationSerial("walls", list), false);
    assert.equal(hasNonIsolationSerial("mixed", list), true);
    assert.equal(hasNonIsolationSerial("file", list), true);
    assert.equal(hasNonIsolationSerial("none", list), false);
    assert.equal(hasNonIsolationSerial("unknown", list), false);
    // The repository's list: the api's and cursor's lanes hold only the walls, which skip outside
    // the container; the engine's sandbox tests and web's settings screens still need the lane.
    assert.equal(hasNonIsolationSerial("@polvo/api"), false);
    assert.equal(hasNonIsolationSerial("@polvo/plugin-cursor"), false);
    assert.equal(hasNonIsolationSerial("@polvo/engine"), true);
    assert.equal(hasNonIsolationSerial("@polvo/web"), true);
    // The parallel lane still leaves the walls out everywhere (pnpm checks runs them alone).
    assert.deepEqual(parallelArgs("@polvo/api"), ["--exclude=test/isolation/**"]);
  });
});

/** Workspace packages: { name, dir }. */
function packages() {
  const out = [];
  for (const base of ["apps", "packages", "packages/plugins"]) {
    for (const name of readdirSync(path.join(ROOT, base))) {
      const file = path.join(ROOT, base, name, "package.json");
      if (existsSync(file))
        out.push({ name: JSON.parse(readFileSync(file, "utf8")).name, dir: path.join(base, name) });
    }
  }
  return out;
}

function testFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of readdirSync(path.join(ROOT, dir, rel), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (/\.test\.[cm]?[jt]sx?$/.test(e.name)) out.push(p);
    }
  };
  if (existsSync(path.join(ROOT, dir, "test"))) walk("test");
  return out;
}

describe("the list matches the repository", () => {
  const all = packages();

  test("every serial path is in its package", () => {
    for (const [name, paths] of Object.entries(SERIAL)) {
      const pkg = all.find((p) => p.name === name);
      assert.ok(pkg, `${name} is not a workspace package`);
      for (const p of paths)
        assert.ok(existsSync(path.join(ROOT, pkg.dir, p)), `${name}: ${p} does not exist`);
    }
  });

  test("the union excludes no test of a package without that path in its own lane", () => {
    for (const pkg of all) {
      for (const file of testFiles(pkg.dir)) {
        if (!inSerial(file)) continue;
        assert.ok(
          inSerial(file, pkg.name),
          `${pkg.dir}/${file} matches another package's serial path`,
        );
      }
    }
  });
});
