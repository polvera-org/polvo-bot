// node --test scripts/cross-reads.test.mjs
// The guard that keeps EXTRA_DEPENDENTS complete (cross-reads.mjs): which reads it
// sees in a test file, when a read counts as covered, and that this repository passes it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  EXTRA_DEPENDENTS,
  check,
  covered,
  literals,
  withExtraDependents,
  workspace,
} from "./cross-reads.mjs";

const tmp = mkdtempSync(path.join(tmpdir(), "cross-reads-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

/** A workspace in a temporary folder: { "<path>": content }, package.json given as objects. */
function fixture(files) {
  const root = path.join(tmp, `w${n++}`);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), typeof body === "string" ? body : JSON.stringify(body));
  }
  return root;
}

const BASE = {
  "apps/web/package.json": { name: "@polvo/web", devDependencies: { "@polvo/ui": "workspace:*" } },
  "apps/api/package.json": { name: "@polvo/api", dependencies: { "@polvo/kernel": "workspace:*" } },
  "packages/ui/package.json": { name: "@polvo/ui" },
  "packages/ui/src/theme.css": "",
  "packages/kernel/package.json": { name: "@polvo/kernel" },
  "packages/kernel/src/index.ts": "",
  "packages/bundles/package.json": {
    name: "@polvo/bundles",
    dependencies: { "@polvo/kernel": "workspace:*" },
  },
  "packages/bundles/content/team.json": "{}",
  "packages/plugins/claude/package.json": { name: "@polvo/plugin-claude" },
  "packages/plugins/claude/test/fixtures/reply.jsonl": "",
  "apps/web/src/api/client.ts": "",
};

const lines = (bad) => bad.map((b) => `${b.file} ${b.target}`).sort();

describe("check", () => {
  test("a path climbing into a package the reader does not depend on is reported (dist/ unbuilt too)", () => {
    const root = fixture({
      ...BASE,
      "apps/api/test/contract.test.ts": `const WEB = path.resolve(here, "../../web/src");`,
      "apps/web/test/team.test.ts": `resolve(process.cwd(), "../../packages/bundles/content/team.json")`,
      "packages/ui/test/dist.test.ts": `resolve(__dirname, "../../bundles/dist/index.js")`,
    });
    assert.deepEqual(lines(check(root, {})), [
      "apps/api/test/contract.test.ts @polvo/web",
      "apps/web/test/team.test.ts @polvo/bundles",
      "packages/ui/test/dist.test.ts @polvo/bundles",
    ]);
  });

  test("EXTRA_DEPENDENTS covers a read", () => {
    const root = fixture({
      ...BASE,
      "apps/api/test/contract.test.ts": `const WEB = path.resolve(here, "../../web/src");`,
    });
    assert.deepEqual(check(root, { "@polvo/web": ["@polvo/api"] }), []);
  });

  test("reads of a dependency, of the package itself and of missing paths are fine", () => {
    const root = fixture({
      ...BASE,
      "apps/web/test/css.test.ts": `new URL("../../../packages/ui/src/theme.css", import.meta.url)`,
      "apps/web/test/own.test.ts": `import { x } from "../src/api/client"; readFileSync("../src/api/client.ts")`,
      "apps/web/test/gone.test.ts": `resolve(here, "../../../packages/nope/x.json")`,
      "apps/web/test/ui.test.ts": `import { Button } from "@polvo/ui";`,
    });
    assert.deepEqual(check(root, {}), []);
  });

  test("an @polvo import of an undeclared package is reported; the same text as data is not", () => {
    const root = fixture({
      ...BASE,
      "apps/web/test/k.test.ts": `import { a } from "@polvo/kernel";\nconst b = await import("@polvo/bundles");\nexpect(name).toBe("@polvo/api");`,
    });
    assert.deepEqual(lines(check(root, {})), [
      "apps/web/test/k.test.ts @polvo/bundles",
      "apps/web/test/k.test.ts @polvo/kernel",
    ]);
  });

  test("a repository-root path after an interpolation is reported", () => {
    const root = fixture({
      ...BASE,
      "apps/web/test/dist.test.ts": "const p = `${root}/packages/bundles/content/team.json`;",
    });
    assert.deepEqual(lines(check(root, {})), ["apps/web/test/dist.test.ts @polvo/bundles"]);
  });

  test("comments are not reads; src files and nested packages are not the reader's tests", () => {
    const root = fixture({
      ...BASE,
      "apps/web/test/c.test.ts": `// reads "../../../packages/bundles/content/team.json"\n/* "../../web/src" */`,
      "apps/web/src/x.ts": `resolve(here, "../../../packages/bundles/content/team.json")`,
      "packages/bundles/test/b.test.ts": `resolve(here, "../../plugins/claude/test/fixtures/reply.jsonl")`,
    });
    assert.deepEqual(lines(check(root, {})), [
      "packages/bundles/test/b.test.ts @polvo/plugin-claude",
    ]);
  });
});

describe("covered", () => {
  const packages = [
    { name: "k", deps: [] },
    { name: "b", deps: ["k"] },
    { name: "w", deps: [] },
    { name: "a", deps: ["b"] },
  ];
  test("a transitive dependency is covered", () => {
    assert.equal(covered("a", "k", packages, {}), true);
    assert.equal(covered("w", "k", packages, {}), false);
  });
  test("an extra dependent of a dependent is covered (the scope adds it after turbo)", () => {
    assert.equal(covered("w", "k", packages, { b: ["w"] }), true);
    assert.equal(covered("w", "b", packages, { k: ["w"] }), false);
  });
});

test("literals: strings, template parts and comments", () => {
  const src = 'a = \'x\'; // "not"\nb = "y\\"z"; /* \'no\' */ c = `p${q + `r${s}t`}u`;';
  assert.deepEqual(
    literals(src).map((l) => [l.value, l.afterInterpolation]),
    [
      ["x", false],
      ['y"z', false],
      ["p", false],
      ["r", false],
      ["t", true],
      ["u", true],
    ],
  );
});

test("workspace lists packages with their workspace dependencies only", () => {
  const root = fixture({
    "packages/a/package.json": { name: "@x/a", dependencies: { "@x/b": "workspace:*", zod: "^3" } },
    "packages/b/package.json": { name: "@x/b" },
  });
  assert.deepEqual(workspace(root), [
    { name: "@x/a", dir: "packages/a", deps: ["@x/b"] },
    { name: "@x/b", dir: "packages/b", deps: [] },
  ]);
});

test("this repository: every cross-package read in a test is covered", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.deepEqual(check(root), []);
});

describe("EXTRA_DEPENDENTS", () => {
  test("every entry names known packages, and none lists itself", () => {
    for (const [changed, readers] of Object.entries(EXTRA_DEPENDENTS)) {
      assert.match(changed, /^@polvo\//);
      assert.ok(readers.length > 0, changed);
      assert.ok(!readers.includes(changed), changed);
    }
  });

  test("withExtraDependents follows chains, stops on cycles, and sorts", () => {
    const extra = { a: ["b"], b: ["c", "a"], c: [] };
    assert.deepEqual(withExtraDependents(["a"], extra), ["a", "b", "c"]);
    assert.deepEqual(withExtraDependents(["z"], extra), ["z"]);
    assert.deepEqual(withExtraDependents([], extra), []);
  });
});
