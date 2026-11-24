// node --test scripts/db-boundary.test.mjs
// The dependency rule of the database boundary (db-boundary.mjs): who may list a driver.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { check } from "./db-boundary.mjs";

const tmp = mkdtempSync(path.join(tmpdir(), "db-boundary-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function fixture(pkgs) {
  for (const [dir, pj] of Object.entries(pkgs)) {
    mkdirSync(path.join(tmp, dir), { recursive: true });
    writeFileSync(path.join(tmp, dir, "package.json"), JSON.stringify(pj));
  }
  return tmp;
}

test("only @polvo/db may list drivers and Drizzle", () => {
  const root = fixture({
    "packages/db": { name: "@polvo/db", dependencies: { pg: "1", "drizzle-orm": "1" } },
    "apps/api": {
      name: "@polvo/api",
      dependencies: { pg: "1", zod: "1" },
      devDependencies: { "@types/pg": "1" },
    },
    "packages/plugins/research": { name: "@polvo/plugin-research", dependencies: { "sqlite-vec": "1" } },
    "packages/kernel": { name: "@polvo/kernel", dependencies: { zod: "1" } },
  });
  assert.deepEqual(check(root), [
    { name: "@polvo/api", dir: "apps/api", deps: ["pg", "@types/pg"] },
    { name: "@polvo/plugin-research", dir: "packages/plugins/research", deps: ["sqlite-vec"] },
  ]);
});
