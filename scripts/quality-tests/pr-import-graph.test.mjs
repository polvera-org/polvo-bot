import assert from "node:assert/strict";
import test from "node:test";
import { graphDelta } from "../pr-import-graph.mjs";

test("finds new cycles and changed fan-out, including bare package imports", () => {
  const files = new Map([
    ["packages/base/src/a.ts", 'import "./b.js";'],
    ["packages/base/src/b.ts", ""],
    ["packages/base/package.json", '{"name":"@polvo/base"}'],
    ["packages/engine/package.json", '{"name":"@polvo/engine"}'],
  ]);
  const head = new Map(files);
  head.set("packages/base/src/b.ts", 'import "./a.js"; import "@polvo/engine";');
  head.set(
    "packages/base/package.json",
    '{"name":"@polvo/base","dependencies":{"@polvo/engine":"workspace:*"}}',
  );
  const result = graphDelta(files, head, [
    { status: "M", oldPath: "packages/base/src/b.ts", newPath: "packages/base/src/b.ts" },
  ]);
  assert.deepEqual(result.newCycles, [["packages/base/src/a.ts", "packages/base/src/b.ts"]]);
  assert.deepEqual(result.fanOutDelta, [
    { path: "packages/base/src/b.ts", before: 0, after: 2, delta: 2 },
  ]);
  assert.deepEqual(
    result.newCrossPackageEdges.map(({ kind }) => kind),
    ["import", "package_json"],
  );
  assert.ok(
    result.packageEdgeViolations.some(({ message }) => message.includes("Only @polvo/api may")),
  );
});

test("excludes pre-existing cycles and self-loops and reports a new three-node cycle", () => {
  const before = new Map([
    ["src/a.ts", 'import "./b.js";'],
    ["src/b.ts", 'import "./a.js";'],
    ["src/c.ts", 'import "./d.js";'],
    ["src/d.ts", 'import "./e.js";'],
    ["src/e.ts", ""],
  ]);
  const after = new Map(before);
  after.set("src/e.ts", 'import "./c.js";');
  after.set("src/self.ts", 'import "./self.js";');
  const result = graphDelta(before, after, [
    { status: "M", oldPath: "src/e.ts", newPath: "src/e.ts" },
    { status: "A", oldPath: null, newPath: "src/self.ts" },
  ]);
  assert.deepEqual(result.newCycles, [["src/c.ts", "src/d.ts", "src/e.ts"]]);
});

test("a deleted file loses its outgoing imports and removes its package edge", () => {
  const before = new Map([
    ["packages/base/package.json", '{"name":"@polvo/base"}'],
    ["packages/engine/package.json", '{"name":"@polvo/engine"}'],
    ["packages/base/src/a.ts", 'import "@polvo/engine";'],
  ]);
  const after = new Map(before);
  after.delete("packages/base/src/a.ts");
  const result = graphDelta(before, after, [
    { status: "D", oldPath: "packages/base/src/a.ts", newPath: null },
  ]);
  assert.deepEqual(result.fanOutDelta, [
    { path: "packages/base/src/a.ts", before: 1, after: 0, delta: -1 },
  ]);
  assert.deepEqual(result.removedCrossPackageEdges, [
    {
      fromPkg: "@polvo/base",
      toPkg: "@polvo/engine",
      kind: "import",
      sampleFile: "packages/base/src/a.ts",
    },
  ]);
});
