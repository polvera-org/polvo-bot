import assert from "node:assert/strict";
import test from "node:test";
import { graphDelta } from "./pr-import-graph.mjs";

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
