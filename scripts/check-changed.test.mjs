// node --test scripts/check-changed.test.mjs
// pnpm check:changed (check-changed.mjs): the commands each scope decision turns into (the same
// turbo tasks and filters as CI's jobs), what it skips and why, and that a working tree's
// uncommitted and untracked files count.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  commandLine,
  defaultBase,
  fetchDefaultBranchArgs,
  localRepo,
  plan,
  sandboxBase,
  testEnv,
  withKnownMergeBase,
} from "./check-changed.mjs";
import { decide, fullScope } from "./ci-scope.mjs";

const WORKSPACE = [
  { name: "@polvo/web", path: "apps/web" },
  { name: "@polvo/db", path: "packages/db" },
];
const decided = (files) => decide({ base: "b", files, packages: WORKSPACE });
const lines = (p) => p.run.map(commandLine);
const skippedNames = (p) => p.skipped.map((k) => k.name);

describe("plan", () => {
  test("apps/web only: build, lint and test web, typecheck it and its dependents; scripts and isolation skipped", () => {
    const p = plan(decided(["apps/web/src/App.tsx"]));
    assert.deepEqual(lines(p), [
      "pnpm turbo run build lint lint:root --filter=@polvo/web --filter=// --continue",
      "pnpm turbo run typecheck --filter=...@polvo/web --continue",
      "pnpm turbo run test --filter=@polvo/web --continue",
    ]);
    assert.deepEqual(skippedNames(p), ["script tests", "isolation"]);
  });

  test("in Polvo's sandbox: turbo runs one task at a time", () => {
    const p = plan(decided(["apps/web/src/App.tsx"]), { sandbox: true });
    assert.deepEqual(lines(p), [
      "pnpm turbo run build lint lint:root --filter=@polvo/web --filter=// --continue --concurrency=1",
      "pnpm turbo run typecheck --filter=...@polvo/web --continue --concurrency=1",
      "pnpm turbo run test --filter=@polvo/web --continue --concurrency=1",
    ]);
  });

  test("full (asked for): every package, the root lint, the script tests and shellcheck", () => {
    const p = plan(fullScope("b", ["manual run: everything"]));
    assert.deepEqual(lines(p), [
      "pnpm turbo run build lint lint:root --continue",
      "pnpm turbo run typecheck --continue",
      "pnpm turbo run test --continue",
      "pnpm test:scripts",
      `shellcheck -S warning deploy/workspace/install.sh deploy/workspace/polvo deploy/workspace/release-assets.sh deploy/workspace/backup.sh deploy/workspace/restore.sh deploy/checks/polvo-checks deploy/checks/setup.sh deploy/vm-lab/vm`,
    ]);
    assert.deepEqual(skippedNames(p), ["isolation", "script tests on macOS", "app image"]);
  });

  test("a script and a package: the root task gets its own filter next to the package's", () => {
    const p = plan(decided(["scripts/dev-stack.mjs", "packages/db/src/a.ts"]));
    assert.equal(
      lines(p)[0],
      "pnpm turbo run build lint lint:root --filter=@polvo/db --filter=// --continue",
    );
  });

  test("a script alone: root lint and script tests, no package task, no test", () => {
    const p = plan(decided(["scripts/dev-stack.mjs"]), { has: () => false });
    assert.deepEqual(lines(p), [
      "pnpm turbo run lint:root --filter=// --continue",
      "pnpm test:scripts",
    ]);
    assert.deepEqual(skippedNames(p), ["test", "shellcheck", "isolation"]);
    assert.match(p.skipped.find((k) => k.name === "shellcheck").why, /not installed/);
  });

  test("documentation only: nothing runs, every check says why it was skipped", () => {
    const p = plan(decided(["docs/dev.md"]));
    assert.deepEqual(p.run, []);
    assert.deepEqual(skippedNames(p), [
      "build, lint, typecheck",
      "test",
      "script tests",
      "isolation",
    ]);
  });

  test("the walls' code: isolation is named as CI's, with the local command", () => {
    const p = plan(decided(["deploy/workspace/install.sh"]));
    assert.match(p.skipped.find((k) => k.name === "isolation").why, /pnpm test:isolation/);
  });

  test("what the image is built from: the image build is named as CI's, with the local command", () => {
    const p = plan(decided(["deploy/workspace/Dockerfile"]));
    assert.match(
      p.skipped.find((k) => k.name === "app image").why,
      /docker build --target prod -f deploy\/workspace\/Dockerfile \./,
    );
    assert.ok(!skippedNames(plan(decided(["apps/web/src/App.tsx"]))).includes("app image"));
  });
});

test("the base: --base, else origin/<the default branch>, else the local branch", () => {
  const branch = () => "v0.5.0";
  const unasked = () => assert.fail("the default branch is not asked for when --base is given");
  assert.equal(defaultBase("main", () => true, {}, unasked), "main");
  // Full ref names: a tag of the same name (v0.5.0 is a tag once released) never wins.
  assert.equal(defaultBase(undefined, () => true, {}, branch), "refs/remotes/origin/v0.5.0");
  const local = (r) => r === "refs/heads/v0.5.0";
  assert.equal(defaultBase(undefined, local, {}, branch), "refs/heads/v0.5.0");
  assert.equal(defaultBase(undefined, () => false, {}, branch), "refs/remotes/origin/v0.5.0");
  // The next cycle's version branch, with no change here.
  assert.equal(defaultBase(undefined, () => true, {}, () => "v0.6.0"), "refs/remotes/origin/v0.6.0");
  const unknown = () => {
    throw new Error("cannot tell the default branch; pass --base");
  };
  assert.throws(() => defaultBase(undefined, () => true, {}, unknown), /pass --base/);
});

test("the default base follows scripts/default-branch.mjs (POLVO_BASE_BRANCH first)", () => {
  assert.equal(
    defaultBase(undefined, () => true, { POLVO_BASE_BRANCH: "v0.7.0" }),
    "refs/remotes/origin/v0.7.0",
  );
});

test("in polvo's check sandbox the base is POLVO_CHECK_BASE, unless --base says otherwise", () => {
  const sha = "a".repeat(40);
  const env = { POLVO_CHECK_BASE: sha };
  assert.equal(sandboxBase(env), sha);
  assert.equal(sandboxBase({ POLVO_CHECK_BASE: "origin/v0.5.0" }), null);
  assert.equal(sandboxBase({ POLVO_CHECK_BASE: "--output=x" }), null);
  assert.equal(sandboxBase({}), null);
  assert.equal(
    defaultBase(undefined, () => false, env, () => assert.fail("not asked in the sandbox")),
    sha,
  );
  assert.equal(
    defaultBase("main", () => true, env),
    "main",
  );
  assert.equal(
    defaultBase(undefined, () => true, { POLVO_CHECK_BASE: "nope" }, () => "v0.5.0"),
    "refs/remotes/origin/v0.5.0",
  );
  // The merge base it names is its own merge base, even where the copy's history stops at it.
  const r = withKnownMergeBase({ mergeBase: () => { throw new Error("shallow"); } }, sha);
  assert.equal(r.mergeBase(sha), sha);
  assert.throws(() => r.mergeBase("origin/v0.5.0"), /shallow/);
  assert.equal(withKnownMergeBase(r, null), r);
});

test("the tests run as in CI: database required when one is configured, else a note", () => {
  const url = "postgres://u:p@127.0.0.1:5432/polvo_check";
  assert.deepEqual(testEnv({ TEST_DATABASE_URL: url }), {
    env: { POLVO_REQUIRE_TEST_DB: "1", TEST_DATABASE_URL: url },
    note: null,
  });
  assert.equal(testEnv({ POLVO_TEST_DATABASE_URL: url }).env.POLVO_REQUIRE_TEST_DB, "1");
  // An explicit choice stays.
  assert.equal(
    testEnv({ TEST_DATABASE_URL: url, POLVO_REQUIRE_TEST_DB: "0" }).env.POLVO_REQUIRE_TEST_DB,
    "0",
  );
  const none = testEnv({ PATH: "/bin" });
  assert.deepEqual(none.env, { PATH: "/bin" });
  assert.match(none.note, /database suites skip here.*POLVO_TEST_DB=sqlite/);
  assert.deepEqual(testEnv({ POLVO_TEST_DB: "sqlite" }), {
    env: { POLVO_TEST_DB: "sqlite" },
    note: null,
  });
});

describe("in a git repository", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "check-changed-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test("uncommitted and untracked files count; ignored ones do not", () => {
    const dir = path.join(tmp, "r");
    mkdirSync(dir);
    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const write = (f, body) => {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), body);
    };
    git("init", "-q", "-b", "dev");
    git("config", "user.email", "ci@example.invalid");
    git("config", "user.name", "ci");
    git("config", "commit.gpgsign", "false");
    write(".gitignore", "out/\n");
    write("apps/web/src/a.ts", "1");
    write("packages/db/src/b.ts", "1");
    git("add", "-A");
    git("commit", "-q", "-m", "one");
    const base = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", "feat");
    write("packages/db/src/b.ts", "2"); // committed on the branch
    git("commit", "-qam", "two");
    write("apps/web/src/a.ts", "2"); // uncommitted
    write("apps/web/src/new.ts", "x"); // untracked
    write("out/ignored.ts", "x"); // ignored

    const r = localRepo(dir, { packages: () => WORKSPACE });
    assert.deepEqual(r.changedFiles(base), [
      "apps/web/src/a.ts",
      "apps/web/src/new.ts",
      "packages/db/src/b.ts",
    ]);
  });
});

test("the default branch is fetched as a branch, even where a tag has its name", () => {
  // After a release the tag v0.5.0 and the branch v0.5.0 coexist until the branch is deleted:
  // `git fetch origin v0.5.0` takes the tag and leaves origin/v0.5.0 behind.
  const tmp = mkdtempSync(path.join(tmpdir(), "check-changed-fetch-"));
  try {
    const id = ["-c", "user.email=ci@example.invalid", "-c", "user.name=ci"];
    const signing = ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
    const git = (cwd, ...args) =>
      execFileSync("git", [...id, ...signing, ...args], { cwd, encoding: "utf8" }).trim();
    const origin = path.join(tmp, "origin");
    execFileSync("git", ["init", "-q", "-b", "v0.5.0", origin]);
    const commit = (msg) => {
      git(origin, "commit", "-q", "--allow-empty", "-m", msg);
      return git(origin, "rev-parse", "HEAD");
    };
    const tagged = commit("one");
    git(origin, "tag", "-a", "-m", "0.5.0", "v0.5.0");
    const clone = path.join(tmp, "clone");
    execFileSync("git", ["clone", "-q", origin, clone]);
    const tip = commit("two");
    assert.notEqual(tip, tagged);

    execFileSync("git", fetchDefaultBranchArgs("v0.5.0"), { cwd: clone, stdio: "ignore" });
    const base = defaultBase(undefined, () => true, {}, () => "v0.5.0");
    assert.equal(base, "refs/remotes/origin/v0.5.0");
    assert.equal(git(clone, "rev-parse", `${base}^{commit}`), tip);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
