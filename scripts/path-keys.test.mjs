// node --test scripts/path-keys.test.mjs
// The guard on paths the tooling is keyed to (path-keys.mjs): brace expansion, glob matching, one
// dead key of each kind failing it, the file list from git, and that it reads this repository's
// real lists.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PINNED,
  collect,
  dead,
  expandBraces,
  globRegex,
  listFiles,
  pathAlternatives,
  repoLists,
  turboRootInputs,
} from "./path-keys.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(path.join(tmpdir(), "path-keys-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A small repository's files, and lists that all match them. */
const FILES = [
  "apps/api/src/main.ts",
  "apps/api/src/compose.ts",
  "apps/api/test/isolation/purge.test.ts",
  "apps/web/src/app.tsx",
  "apps/web/test/gen/make.mjs",
  "docs/design/a.html",
  "packages/db/src/index.ts",
  "packages/engine/src/runs/run.ts",
  "packages/engine/test/sandbox/sandbox.test.ts",
  "packages/engine/test/sandbox/support.ts",
  "packages/kernel/src/index.ts",
  "scripts/test-isolation.mjs",
];
const READ = { "apps/api/src/compose.ts": 'import x from "y";\nconst API_VERSION = "0.1.0";\n' };
const read = (f) => READ[f] ?? "";

function lists(over = {}) {
  return {
    packages: [
      { name: "@polvo/api", dir: "apps/api" },
      { name: "@polvo/engine", dir: "packages/engine" },
    ],
    serial: { "@polvo/engine": ["test/sandbox/"], "@polvo/api": ["test/isolation/purge.test.ts"] },
    suites: [{ dir: "apps/api", args: ["--project", "api", "test/isolation/"] }],
    notTests: ["apps/web/test/gen/"],
    crossPaths: ["docs/design/"],
    isolation: ["packages/engine/src/runs/", "scripts/test-isolation.mjs"],
    image: ["packages/db/", "apps/web/src/app.tsx"],
    eslint: [
      { ignores: ["**/dist/**", "docs/design/**"] },
      { files: ["**/*.ts"] },
      { files: ["apps/*/src/**/*.{ts,tsx}", ["packages/{db,kernel}/src/**/*.ts"]], rules: {} },
      { files: ["apps/api/src/main.ts", () => true] },
    ],
    turbo: ["docs/design/**", "apps/web/src/**"],
    pinned: [
      { path: "apps/api/src/main.ts", reader: "r" },
      { path: "apps/api/src/compose.ts", reader: "r", text: /^const API_VERSION = "[^"]*";/m },
    ],
    ...over,
  };
}

const check = (over) => dead(collect(lists(over)), FILES, read);

describe("braces and globs", () => {
  test("each alternative of a brace group, nested groups too", () => {
    assert.deepEqual(expandBraces("a/b.ts"), ["a/b.ts"]);
    assert.deepEqual(expandBraces("p/{a,b}/src/*.{ts,tsx}"), [
      "p/a/src/*.ts",
      "p/a/src/*.tsx",
      "p/b/src/*.ts",
      "p/b/src/*.tsx",
    ]);
    assert.deepEqual(expandBraces("x/{a,b{1,2}}.ts"), ["x/a.ts", "x/b1.ts", "x/b2.ts"]);
    assert.deepEqual(expandBraces("x/{a,b"), ["x/{a,b"]);
  });

  test("a group in a plain name is paths, each alone; in a name with a wildcard, kinds of file", () => {
    assert.deepEqual(pathAlternatives("packages/{db,kernel}/src/**/*.{ts,tsx}"), [
      "packages/db/src/**/*.{ts,tsx}",
      "packages/kernel/src/**/*.{ts,tsx}",
    ]);
    assert.deepEqual(pathAlternatives("p/src/{markup,tar}.ts"), ["p/src/markup.ts", "p/src/tar.ts"]);
    assert.deepEqual(pathAlternatives("docs/design/**"), ["docs/design/**"]);
  });

  test("** spans folders, none too; * and ? stay inside a name", () => {
    const re = globRegex("apps/*/src/**/*.ts");
    assert.ok(re.test("apps/api/src/main.ts"));
    assert.ok(re.test("apps/api/src/a/b/c.ts"));
    assert.ok(!re.test("apps/api/x/src/main.ts"));
    assert.ok(!re.test("apps/api/src/main.tsx"));
    assert.ok(globRegex("docs/design/**").test("docs/design/a/b.html"));
    assert.ok(!globRegex("docs/design/**").test("docs/designs/a"));
    assert.ok(globRegex("a/?.ts").test("a/b.ts"));
    assert.ok(!globRegex("a/?.ts").test("a/bc.ts"));
    assert.ok(globRegex("a.b+c").test("a.b+c"));
    assert.ok(!globRegex("a.b").test("axb"));
  });

  test("turbo.json: the $TURBO_ROOT$ inputs, without the prefix", () => {
    const json = {
      tasks: {
        a: { inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/x/**"] },
        b: { inputs: ["src/**", "$TURBO_ROOT$/y.md"], outputs: [] },
      },
    };
    assert.deepEqual(turboRootInputs(json), ["x/**", "y.md"]);
  });
});

describe("the guard", () => {
  test("lists that match pass; ** globs and non-strings are not checked", () => {
    assert.deepEqual(check(), []);
  });

  test("a SERIAL path that holds no test file fails, and so does an unknown package", () => {
    const bad = check({
      serial: {
        "@polvo/engine": ["test/sandbox/", "test/gone/"],
        "@polvo/api": ["src/main.ts"],
        "@polvo/nope": ["test/x/"],
      },
    });
    assert.deepEqual(
      bad.map((b) => [b.key, b.why]),
      [
        ["packages/engine/test/gone/", "holds no test file"],
        ["apps/api/src/main.ts", "holds no test file"],
        ["test/x/", "no such package"],
      ],
    );
  });

  test("a folder with files but no test (the serial lane would pass with no files) fails", () => {
    const bad = check({ serial: { "@polvo/engine": ["test/sandbox/support.ts"] } });
    assert.equal(bad.length, 1);
    assert.equal(bad[0].why, "holds no test file");
  });

  test("a SUITES folder or file filter that moved fails", () => {
    const bad = check({ suites: [{ dir: "apps/apx", args: ["--project", "api", "test/iso/"] }] });
    assert.deepEqual(
      bad.map((b) => b.key),
      ["apps/apx/", "apps/apx/test/iso/"],
    );
    assert.match(bad[0].source, /SUITES/);
  });

  test("a dead NOT_TESTS, CROSS_PATHS, ISOLATION_PATHS, IMAGE_PATHS or SCRIPT_TEST_PATHS entry fails", () => {
    const bad = check({
      notTests: ["apps/web/test/gen2/"],
      crossPaths: ["docs/designs/"],
      // A file entry matches only itself, not as a prefix.
      isolation: ["packages/engine/src/run/", "scripts/test-isolation"],
      image: ["packages/sitekit/", ".dockerignor"],
      scriptTests: ["packages/db/", "packages/dbx/"],
    });
    assert.deepEqual(
      bad.map((b) => `${b.source.split(" ")[0]} ${b.key}`),
      [
        "NOT_TESTS apps/web/test/gen2/",
        "CROSS_PATHS docs/designs/",
        "ISOLATION_PATHS packages/engine/src/run/",
        "ISOLATION_PATHS scripts/test-isolation",
        "IMAGE_PATHS packages/sitekit/",
        "IMAGE_PATHS .dockerignor",
        "SCRIPT_TEST_PATHS packages/dbx/",
      ],
    );
  });

  test("an ESLint glob fails for each brace alternative that matches nothing", () => {
    const bad = check({
      eslint: [
        { files: ["packages/{db,kernal}/src/**/*.ts"] },
        { ignores: ["apps/web/public/**"] },
        { files: [["apps/api/src/gone.ts"]] },
        // Only .tsx under apps/web/src: the .ts kind may be absent, the folder may not.
        { files: ["apps/web/src/**/*.{ts,tsx}", "apps/{web,www}/src/**/*.{ts,tsx}"] },
      ],
    });
    assert.deepEqual(
      bad.map((b) => [b.source, b.why]),
      [
        ["eslint.config.js files", "matches no file in its alternative packages/kernal/src/**/*.ts"],
        ["eslint.config.js ignores", "matches no file"],
        ["eslint.config.js files", "matches no file"],
        ["eslint.config.js files", "matches no file in its alternative apps/www/src/**/*.{ts,tsx}"],
      ],
    );
  });

  test("a turbo input that matches nothing fails", () => {
    const bad = check({ turbo: ["packages/site-kit/AGENT_GUIDE.md"] });
    assert.deepEqual(
      bad.map((b) => [b.source, b.key]),
      [["turbo.json inputs", "packages/site-kit/AGENT_GUIDE.md"]],
    );
  });

  test("a pinned file that moved, or lost the line a deploy file reads, fails", () => {
    const gone = check({ pinned: [{ path: "apps/api/src/cli.ts", reader: "r" }] });
    assert.deepEqual(
      gone.map((b) => b.why),
      ["matches no file"],
    );
    const text = /^const API_VERSION = "[^"]*";/m;
    const changed = dead(
      collect(lists({ pinned: [{ path: "apps/api/src/compose.ts", reader: "r", text }] })),
      FILES,
      () => 'export const API_VERSION = "0.1.0";\n',
    );
    assert.equal(changed.length, 1);
    assert.match(changed[0].why, /does not contain/);
  });

  test("a key repeated by a block that extends another is reported once", () => {
    const g = "apps/api/src/gone.ts";
    const bad = check({ eslint: [{ files: [g] }, { files: [g] }] });
    assert.equal(bad.length, 1);
  });
});

describe("the files", () => {
  test("from git: tracked and new files, not ignored ones, not ones deleted on disk", () => {
    const repo = path.join(tmp, "repo");
    const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe" });
    mkdirSync(path.join(repo, "a"), { recursive: true });
    git("init", "-q");
    for (const [f, body] of Object.entries({
      ".gitignore": "out/\n",
      "a/kept.ts": "",
      "a/gone.ts": "",
      "out/built.js": "",
    })) {
      mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      writeFileSync(path.join(repo, f), body);
    }
    git("add", ".gitignore", "a/kept.ts", "a/gone.ts");
    writeFileSync(path.join(repo, "a/new.ts"), "");
    unlinkSync(path.join(repo, "a/gone.ts"));
    const files = listFiles(repo).sort();
    assert.deepEqual(files, [".gitignore", "a/kept.ts", "a/new.ts"]);
    // A broken key in this fixture fails the guard; the same key fixed passes.
    const none = {
      serial: {},
      suites: [],
      notTests: [],
      crossPaths: [],
      image: [],
      eslint: [],
      turbo: [],
    };
    const run = (p) => dead(collect(lists({ ...none, isolation: [p], pinned: [] })), files, read);
    assert.deepEqual(run("a/gone.ts").map((b) => b.key), ["a/gone.ts"]);
    assert.deepEqual(run("a/kept.ts"), []);
  });
});

// The script tests run with no node_modules (CI's scripts jobs install nothing), and
// eslint.config.js imports its plugins. A package that is not installed loads as a stand-in with
// the shape the config reads and no globs of its own: the `files` and `ignores` the guard reads are
// the config's own either way. typescript-eslint's `config` keeps each block; an `extends` only
// repeats its block's globs, which collect() reports once.
const ESLINT_STANDINS = {
  "@eslint/js": "export default { configs: { recommended: {} } };",
  "typescript-eslint":
    "export default { config: (...c) => c.flat(Infinity).map(({ extends: _, ...b }) => b), configs: { recommendedTypeChecked: [], disableTypeChecked: {} } };",
  "eslint-plugin-react-hooks": "export default { configs: { recommended: { rules: {} } } };",
  globals: "export default { browser: {}, node: {} };",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (e) {
      const standIn = ESLINT_STANDINS[specifier];
      if (e?.code !== "ERR_MODULE_NOT_FOUND" || standIn === undefined) throw e;
      return { url: `data:text/javascript,${encodeURIComponent(standIn)}`, shortCircuit: true };
    }
  },
});

describe("this repository", () => {
  test("its lists are read where they live", async () => {
    const keys = collect(await repoLists(ROOT));
    const sources = new Set(keys.map((k) => k.source.split(" ")[0]));
    for (const s of [
      "SERIAL",
      "SUITES",
      "NOT_TESTS",
      "CROSS_PATHS",
      "ISOLATION_PATHS",
      "IMAGE_PATHS",
      "PINNED",
    ])
      assert.ok(sources.has(s), s);
    assert.ok(keys.some((k) => k.source === "eslint.config.js files"));
    assert.ok(keys.some((k) => k.source === "turbo.json inputs"));
    assert.ok(keys.some((k) => k.key === "apps/api/src/purge.ts"));
    assert.ok(keys.some((k) => k.key === "apps/api/src/ops/"));
    assert.equal(PINNED.length, 4);
  });
});
