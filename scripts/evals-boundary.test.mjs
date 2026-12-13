// node --test scripts/evals-boundary.test.mjs
// The import boundary of the evals seam (evals-boundary.mjs): core evals and scorecard code reach
// a source only through @polvo/kernel. Each case builds a tree where every guarded path exists,
// then plants one violation and proves the guard reports it, or leaves the tree clean.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { check } from "./evals-boundary.mjs";

const TAIL =
  "Evals and scorecard code reach a source only through @polvo/kernel (evalSourceKey, ScorecardEvidenceSource).";
const CORE = "Core evals code names no GitHub concept.";

/** Every guarded path, holding a clean file, so only a planted violation can fail. */
const CLEAN = {
  "apps/api/src/evals/service.ts": "export {};\n",
  "apps/api/src/evals/static.ts": "export {};\n",
  "apps/api/src/modules/evals/evals.routes.ts": "export {};\n",
  "packages/base/src/evals.ts": "export {};\n",
  "packages/kernel/src/points/evals.ts": "export {};\n",
  "packages/shared/src/evals.ts": "export {};\n",
  "packages/shared/src/rubrics/pr-quality.ts": "export {};\n",
  "packages/db/src/repos/evals.ts": "export {};\n",
  "packages/router/src/quality-judge.ts": "export {};\n",
  "apps/api/src/scorecard/evidence.ts": "export {};\n",
  "apps/api/src/scorecard/window.ts": "export {};\n",
};

const tmp = mkdtempSync(path.join(tmpdir(), "evals-boundary-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A guarded tree named `name`: every clean file, with `overrides` added (null deletes one). */
function tree(name, overrides = {}) {
  const root = path.join(tmp, name);
  for (const [rel, content] of Object.entries({ ...CLEAN, ...overrides })) {
    if (content === null) continue;
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

test("R2, R3 and R4: a plugin-registry import in core evals", () => {
  const root = tree("plugin-registry", {
    "apps/api/src/evals/service.ts": 'import type { GitHubWorkService } from "../plugins/registry.js";\n',
  });
  assert.deepEqual(check(root), [
    {
      file: "apps/api/src/evals/service.ts",
      line: 1,
      message: `apps/api/src/evals/service.ts:1 imports ../plugins/registry.js (the plugin registry). ${TAIL}`,
    },
    {
      file: "apps/api/src/evals/service.ts",
      line: 1,
      message: `apps/api/src/evals/service.ts:1 imports GitHubWorkService, a GitHub type. ${TAIL}`,
    },
    {
      file: "apps/api/src/evals/service.ts",
      line: 1,
      message: `apps/api/src/evals/service.ts:1 imports GitHubWorkService. ${CORE}`,
    },
  ]);
});

test("R1: a plugin package import in the scorecard", () => {
  const root = tree("plugin-package", {
    "apps/api/src/scorecard/evidence.ts": 'import { createGithubPlugin } from "@polvo/plugin-github";\n',
  });
  assert.deepEqual(check(root), [
    {
      file: "apps/api/src/scorecard/evidence.ts",
      line: 1,
      message: `apps/api/src/scorecard/evidence.ts:1 imports @polvo/plugin-github. ${TAIL}`,
    },
  ]);
});

test("R4: a lowercase GitHub name in core evals", () => {
  const root = tree("lowercase-core", {
    "packages/router/src/quality-judge.ts": 'import { githubFullName } from "@polvo/shared";\n',
  });
  assert.deepEqual(check(root), [
    {
      file: "packages/router/src/quality-judge.ts",
      line: 1,
      message: `packages/router/src/quality-judge.ts:1 imports githubFullName. ${CORE}`,
    },
  ]);
});

test("the scorecard may keep a lowercase core helper", () => {
  const root = tree("lowercase-scorecard", {
    "apps/api/src/scorecard/window.ts": 'import { githubFullName } from "@polvo/shared";\n',
  });
  assert.deepEqual(check(root), []);
});

test("R3 and R4: a re-exported GitHub type in core evals", () => {
  const root = tree("re-export", {
    "packages/db/src/repos/evals.ts": 'export { GithubError as E } from "x";\n',
  });
  assert.deepEqual(check(root), [
    {
      file: "packages/db/src/repos/evals.ts",
      line: 1,
      message: `packages/db/src/repos/evals.ts:1 imports GithubError, a GitHub type. ${TAIL}`,
    },
    {
      file: "packages/db/src/repos/evals.ts",
      line: 1,
      message: `packages/db/src/repos/evals.ts:1 imports GithubError. ${CORE}`,
    },
  ]);
});

test("R5: the GitHub ledger in core evals", () => {
  const root = tree("ledger", {
    "apps/api/src/evals/static.ts": 'import { listGhRuns } from "@polvo/db/github";\n',
  });
  assert.deepEqual(check(root), [
    {
      file: "apps/api/src/evals/static.ts",
      line: 1,
      message: `apps/api/src/evals/static.ts:1 imports @polvo/db/github. ${CORE}`,
    },
  ]);
});

test("R0: a guarded path is gone", () => {
  const root = tree("gone", { "packages/shared/src/evals.ts": null });
  assert.deepEqual(check(root), [
    {
      file: "packages/shared/src/evals.ts",
      line: null,
      message: "packages/shared/src/evals.ts is gone: update scripts/evals-boundary.mjs",
    },
  ]);
});

test("a clean tree passes", () => {
  assert.deepEqual(check(tree("clean")), []);
});

test("a violation in a comment passes", () => {
  const root = tree("comment", {
    "apps/api/src/evals/service.ts":
      '// import type { GitHubWorkService } from "../plugins/registry.js";\n' +
      '/* import { createGithubPlugin } from "@polvo/plugin-github"; */\n' +
      "export {};\n",
  });
  assert.deepEqual(check(root), []);
});

// Fails until step 5 (#608) creates apps/api/src/modules/evals, as #609's Done-when says.
test("the repository passes", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  assert.deepEqual(check(root), []);
});
