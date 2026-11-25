// node --test scripts/ci-scope.test.mjs
// What a change needs checked (ci-scope.mjs): the decision from changed files, the base for each
// event, and that every failure, unknown path or missing base turns into a full run. The decision
// is tested without a repository; a few cases run the git calls in a temporary repository, with
// turbo replaced (a temporary repository has no node_modules).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  EXTRA_DEPENDENTS,
  FULL_FILES,
  classify,
  decide,
  groupsFor,
  inputFrom,
  outputLines,
  parseTurboLs,
  repo,
  resolveBase,
  scope,
  withExtraDependents,
} from "./ci-scope.mjs";

/** The workspace as `turbo ls` lists it, trimmed to what the cases need. */
const WORKSPACE = [
  { name: "@polvo/api", path: "apps/api" },
  { name: "@polvo/web", path: "apps/web" },
  { name: "@polvo/www", path: "apps/www" },
  { name: "@polvo/db", path: "packages/db" },
  { name: "@polvo/engine", path: "packages/engine" },
  { name: "@polvo/kernel", path: "packages/kernel" },
  { name: "@polvo/ui", path: "packages/ui" },
  { name: "@polvo/workspaces", path: "packages/workspaces" },
  { name: "@polvo/automations", path: "packages/automations" },
  { name: "@polvo/plugin-github", path: "packages/plugins/github" },
];
/** Dependents, as turbo's --affected would add them. */
const DEPENDENTS = {
  "@polvo/web": [],
  "@polvo/db": ["@polvo/engine", "@polvo/api", "@polvo/automations", "@polvo/plugin-github"],
  "@polvo/workspaces": ["@polvo/engine", "@polvo/api"],
};
const fakeAffected = (files) => () => {
  const owners = new Set();
  for (const f of files) {
    const p = WORKSPACE.find((w) => f.startsWith(`${w.path}/`));
    if (p) [p.name, ...(DEPENDENTS[p.name] ?? [])].forEach((n) => owners.add(n));
  }
  return [...owners];
};
const run = (files) =>
  decide({ base: "abc", files, packages: WORKSPACE, affected: fakeAffected(files) });
const groupNames = (s) => [...new Set(s.groups.map((g) => g.group))];
const unused = () => assert.fail("not asked for when no package changed");

describe("decide: skip", () => {
  test("documentation at the root, under docs/ and nested Markdown outside packages: skip", () => {
    const s = decide({
      base: "abc",
      files: [
        "README.md",
        "docs/dev.md",
        "docs/intro.html",
        "deploy/workspace/README.md",
        "LICENSE",
      ],
      packages: unused,
      affected: unused,
    });
    assert.equal(s.mode, "skip");
    assert.deepEqual(s.groups, []);
    assert.equal(s.code, false);
    for (const k of ["lint_root", "isolation", "scripts", "macos"]) assert.equal(s[k], false, k);
  });

  test("agent instructions and packs (.claude/, .ministack/) are documentation", () => {
    const files = [".claude/packs/sdlc/pack.yaml", ".claude/agents/ada.md", ".ministack/manual.md"];
    assert.equal(decide({ base: "abc", files, packages: unused, affected: unused }).mode, "skip");
  });

  test("issue and pull request templates are documentation", () => {
    const files = [".github/ISSUE_TEMPLATE/bug.yml", ".github/PULL_REQUEST_TEMPLATE.md"];
    assert.equal(decide({ base: "abc", files, packages: unused, affected: unused }).mode, "skip");
  });

  test("Markdown under apps/ and packages/ ships: not documentation", () => {
    const s = run(["packages/plugins/github/README.md"]);
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.packages, ["@polvo/plugin-github"]);
  });
});

describe("decide: affected", () => {
  test("apps/web only: web and api (its contract tests), no isolation and no macOS", () => {
    const s = run(["apps/web/src/App.tsx", "apps/web/test/app.test.tsx"]);
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.packages, ["@polvo/api", "@polvo/web"]);
    assert.equal(s.filter, "--filter=@polvo/api --filter=@polvo/web");
    assert.deepEqual(groupNames(s), ["api", "frontend"]);
    const frontend = s.groups.find((g) => g.group === "frontend");
    assert.deepEqual(frontend.packages, ["@polvo/web"]);
    assert.equal(frontend.db, false);
    assert.equal(s.code, true);
    for (const k of ["lint_root", "isolation", "scripts", "macos"]) assert.equal(s[k], false, k);
  });

  test("packages/db: the engine (two shards), api and rest groups, each on Postgres and SQLite", () => {
    const s = run(["packages/db/src/repos/agents.ts"]);
    assert.deepEqual(groupNames(s), ["engine", "api", "rest"]);
    assert.deepEqual(
      s.groups.map((g) => [g.name, g.shard, g.db]),
      [
        ["engine 1/2", "1/2", "pg"],
        ["engine 2/2", "2/2", "pg"],
        ["engine 1/2 sqlite", "1/2", "sqlite"],
        ["engine 2/2 sqlite", "2/2", "sqlite"],
        ["api", "", "pg"],
        ["api sqlite", "", "sqlite"],
        ["rest", "", "pg"],
        ["rest sqlite", "", "sqlite"],
      ],
    );
    assert.deepEqual(
      s.groups.map((g) => g.id),
      [
        "engine-1",
        "engine-2",
        "engine-1-sqlite",
        "engine-2-sqlite",
        "api",
        "api-sqlite",
        "rest",
        "rest-sqlite",
      ],
    );
    const rest = s.groups.find((g) => g.group === "rest");
    assert.deepEqual(rest.packages, ["@polvo/automations", "@polvo/db", "@polvo/plugin-github"]);
    assert.equal(
      rest.filter,
      "--filter=@polvo/automations --filter=@polvo/db --filter=@polvo/plugin-github",
    );
    assert.equal(s.isolation, false);
  });

  test("the walls' code turns isolation on", () => {
    assert.equal(run(["packages/workspaces/src/index.ts"]).isolation, true);
    assert.equal(run(["packages/engine/src/sandbox/slot.ts"]).isolation, true);
    assert.equal(run(["packages/engine/src/core/context.ts"]).isolation, false);
  });

  test("a package owner turbo missed is added back", () => {
    const s = decide({
      base: "abc",
      files: ["apps/www/src/a.ts"],
      packages: WORKSPACE,
      affected: [],
    });
    assert.deepEqual(s.packages, ["@polvo/www"]);
  });

  test("deploy/workspace/install.sh: scripts, macOS and isolation, no test group, no package check", () => {
    const s = decide({
      base: "abc",
      files: ["deploy/workspace/install.sh"],
      packages: unused,
      affected: unused,
    });
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.groups, []);
    assert.deepEqual(s.packages, []);
    assert.equal(s.code, false);
    assert.equal(s.scripts, true);
    assert.equal(s.macos, true);
    assert.equal(s.isolation, true);
    assert.equal(s.lint_root, false);
  });

  test("a script: its lint and the Linux script tests, not macOS", () => {
    const s = decide({
      base: "abc",
      files: ["scripts/dev-stack.mjs"],
      packages: unused,
      affected: unused,
    });
    assert.equal(s.lint_root, true);
    assert.equal(s.scripts, true);
    assert.equal(s.macos, false);
    assert.equal(s.isolation, false);
  });

  test("docs next to code do not change the code's scope", () => {
    const s = run(["apps/www/src/App.tsx", "docs/dev.md"]);
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.packages, ["@polvo/www"]);
  });
});

describe("decide: extra dependents (tests reading a package they do not depend on)", () => {
  const WS = [
    ...WORKSPACE,
    { name: "@polvo/bundles", path: "packages/bundles" },
    { name: "@polvo/site-kit", path: "packages/site-kit" },
  ];
  // Turbo's dependents only: api depends on bundles and site-kit, nothing depends on web.
  const only = (names) => () => names;
  const decideOn = (file, affected) =>
    decide({ base: "abc", files: [file], packages: WS, affected: only(affected) });

  test("every entry names known packages, and none lists itself", () => {
    for (const [changed, readers] of Object.entries(EXTRA_DEPENDENTS)) {
      assert.match(changed, /^@polvo\//);
      assert.ok(readers.length > 0, changed);
      assert.ok(!readers.includes(changed), changed);
    }
  });

  test("@polvo/web: the api group runs (its contract tests load apps/web/src)", () => {
    const s = decideOn("apps/web/src/api/automations.ts", ["@polvo/web"]);
    assert.deepEqual(s.packages, ["@polvo/api", "@polvo/web"]);
    assert.deepEqual(groupNames(s), ["api", "frontend"]);
  });

  test("@polvo/bundles: web's tests run (they read its dist and content)", () => {
    const s = decideOn("packages/bundles/content/team.json", ["@polvo/bundles", "@polvo/api"]);
    assert.deepEqual(s.packages, ["@polvo/api", "@polvo/bundles", "@polvo/web"]);
    assert.deepEqual(groupNames(s), ["api", "frontend", "rest"]);
  });

  test("@polvo/site-kit: bundles' tests run, and through bundles web's", () => {
    const s = decideOn("packages/site-kit/AGENT_GUIDE.md", ["@polvo/site-kit", "@polvo/api"]);
    assert.deepEqual(s.packages, ["@polvo/api", "@polvo/bundles", "@polvo/site-kit", "@polvo/web"]);
  });

  test("withExtraDependents follows chains, stops on cycles, and sorts", () => {
    const extra = { a: ["b"], b: ["c", "a"], c: [] };
    assert.deepEqual(withExtraDependents(["a"], extra), ["a", "b", "c"]);
    assert.deepEqual(withExtraDependents(["z"], extra), ["z"]);
    assert.deepEqual(withExtraDependents([], extra), []);
  });
});

describe("decide: full", () => {
  for (const file of FULL_FILES) {
    test(`${file} is a full run`, () => {
      const s = decide({
        base: "abc",
        files: ["apps/web/src/a.ts", file],
        packages: unused,
        affected: unused,
      });
      assert.equal(s.mode, "full");
      assert.deepEqual(groupNames(s), ["engine", "api", "frontend", "rest"]);
      for (const k of ["code", "lint_root", "isolation", "scripts"]) assert.equal(s[k], true, k);
      assert.equal(s.macos, file !== "pnpm-lock.yaml", "macos");
    });
  }

  test("a lockfile change alone: full, without macOS unless the installer's paths changed", () => {
    const only = decide({
      base: "abc",
      files: ["pnpm-lock.yaml"],
      packages: unused,
      affected: unused,
    });
    assert.equal(only.mode, "full");
    assert.equal(only.scripts, true);
    assert.equal(only.macos, false);
    assert.match(only.reasons.at(-1), /macOS: not for a lockfile change alone/);
    const withInstaller = run(["pnpm-lock.yaml", "deploy/workspace/install.sh"]);
    assert.equal(withInstaller.macos, true);
  });

  test("the lockfile with another full trigger or an unknown path: full with macOS", () => {
    assert.equal(run(["pnpm-lock.yaml", "package.json"]).macos, true);
    assert.equal(run(["pnpm-lock.yaml", ".nvmrc"]).macos, true);
    const unknown = run(["pnpm-lock.yaml", "Makefile"]);
    assert.equal(unknown.mode, "full");
    assert.equal(unknown.macos, true);
  });

  test("docs/design/ is a full run, Markdown included (a ui test reads it)", () => {
    assert.equal(run(["docs/design/moodboard-a/polvo-engine.js"]).mode, "full");
    assert.equal(run(["docs/design/notes.md"]).mode, "full");
  });

  test("scripts/ci-scope.mjs itself is a full run; its test file is not", () => {
    assert.equal(run(["scripts/ci-scope.mjs"]).mode, "full");
    assert.equal(run(["scripts/ci-scope.test.mjs"]).mode, "affected");
  });

  test("an unknown root file, another workflow or a dotfile: full", () => {
    for (const f of ["Makefile", ".github/workflows/image.yml", ".dockerignore", "tools/x.ts"]) {
      assert.equal(run([f]).mode, "full", f);
    }
  });

  test("a file under packages/ that no package owns: full", () => {
    assert.equal(run(["packages/new-thing/src/index.ts"]).mode, "full");
  });

  test("no changed files: full", () => {
    assert.equal(run([]).mode, "full");
  });

  test("serial lane: the first shard of a group runs it for its packages that have one", () => {
    const s = run(["packages/db/src/repos/agents.ts", "packages/workspaces/src/x.ts"]);
    assert.deepEqual(
      s.groups.map((g) => [g.id, g.serial]),
      [
        ["engine-1", "--filter=@polvo/engine"],
        ["engine-2", ""],
        ["engine-1-sqlite", "--filter=@polvo/engine"],
        ["engine-2-sqlite", ""],
        ["api", "--filter=@polvo/api"],
        ["api-sqlite", "--filter=@polvo/api"],
        ["rest", ""],
        ["rest-sqlite", ""],
      ],
    );
    const full = groupsFor([], { full: true });
    assert.equal(full.find((g) => g.id === "rest").serial, "--filter=@polvo/plugin-cursor");
    assert.equal(full.find((g) => g.id === "frontend").serial, "--filter=@polvo/web");
  });

  test("full mode needs no package list: the rest group excludes the named ones", () => {
    const rest = groupsFor([], { full: true }).find((g) => g.group === "rest");
    assert.equal(
      rest.filter,
      "--filter=!@polvo/engine --filter=!@polvo/api --filter=!@polvo/web --filter=!@polvo/ui --filter=!@polvo/www",
    );
  });
});

test("classify sorts each path into one kind", () => {
  assert.equal(classify("pnpm-lock.yaml").kind, "full");
  assert.equal(classify("apps/api/src/main.ts").kind, "package");
  assert.equal(classify("scripts/README.md").kind, "docs");
  assert.equal(classify("deploy/homelab/backup.sh").kind, "side");
  assert.equal(classify(".claude/packs/sdlc/pack.yaml").kind, "docs");
  assert.equal(classify(".ministack/manual.md").kind, "docs");
  assert.equal(classify(".mystery/x.json").kind, "unknown");
});

describe("resolveBase", () => {
  const git = { mergeBase: (ref) => `mb(${ref})`, isAncestor: () => true };

  test("pull request: the merge base with origin/<base>", () => {
    assert.equal(
      resolveBase({ event: "pull_request", baseRef: "dev" }, git).base,
      "mb(origin/dev)",
    );
  });

  test("push to dev: the commit before it", () => {
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/dev", before: "b4" }, git).base,
      "b4",
    );
  });

  test("push to dev with an all-zero, missing or non-ancestor before: full", () => {
    const zero = "0".repeat(40);
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/dev", before: zero }, git).base,
      null,
    );
    assert.equal(resolveBase({ event: "push", ref: "refs/heads/dev" }, git).base, null);
    const forced = { ...git, isAncestor: () => false };
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/dev", before: "b4" }, forced).base,
      null,
    );
  });

  test("push to main, schedule, manual run, unknown event: full", () => {
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/main", before: "b4" }, git).base,
      null,
    );
    assert.equal(resolveBase({ event: "schedule", ref: "refs/heads/dev" }, git).base, null);
    assert.equal(
      resolveBase({ event: "workflow_dispatch", ref: "refs/heads/dev" }, git).base,
      null,
    );
    assert.equal(resolveBase({}, git).base, null);
  });

  test("a merge base that cannot be found: full", () => {
    const broken = { mergeBase: () => assert.fail("fatal: Not a valid object name origin/dev") };
    const r = resolveBase({ event: "pull_request", baseRef: "dev" }, broken);
    assert.equal(r.base, null);
    assert.match(r.reason, /base not found/);
  });

  test("an explicit base (local use) wins over the event", () => {
    assert.equal(
      resolveBase({ base: "dev", event: "push", ref: "refs/heads/main" }, git).base,
      "mb(dev)",
    );
  });
});

describe("scope fails closed", () => {
  const ok = {
    head: () => "h",
    mergeBase: () => "b",
    isAncestor: () => true,
    changedFiles: () => ["apps/web/src/a.ts"],
    packages: () => WORKSPACE,
    affected: () => ["@polvo/web"],
  };

  test("the happy path is affected", () => {
    const s = scope({ event: "pull_request", baseRef: "dev" }, ok);
    assert.equal(s.mode, "affected");
    assert.equal(s.base, "b");
    assert.match(s.reasons[0], /merge base with origin\/dev/);
  });

  for (const broken of ["head", "changedFiles", "packages", "affected"]) {
    test(`${broken} throwing: full`, () => {
      const r = { ...ok, [broken]: () => assert.fail(`${broken} broke`) };
      const s = scope({ event: "pull_request", baseRef: "dev" }, r);
      assert.equal(s.mode, "full");
      assert.match(s.reasons.at(-1), new RegExp(`${broken} broke`));
    });
  }

  test("turbo printing something unexpected: full", () => {
    assert.throws(() => parseTurboLs("{}"));
    assert.throws(() => parseTurboLs("not json"));
    const r = { ...ok, affected: () => parseTurboLs('{"packages":{"items":[{"name":1}]}}') };
    assert.equal(scope({ event: "pull_request", baseRef: "dev" }, r).mode, "full");
  });
});

test("parseTurboLs reads names and paths", () => {
  const out = JSON.stringify({
    packages: { count: 1, items: [{ name: "@polvo/web", path: "apps/web" }] },
  });
  assert.deepEqual(parseTurboLs(out), [{ name: "@polvo/web", path: "apps/web" }]);
});

describe("inputs and outputs", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "ci-scope-io-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));

  test("the push's before comes from the event file; flags override the environment", () => {
    const eventPath = path.join(tmp, "event.json");
    writeFileSync(eventPath, JSON.stringify({ before: "b4" }));
    const env = {
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/dev",
      GITHUB_EVENT_PATH: eventPath,
    };
    assert.deepEqual(inputFrom([], env), {
      base: undefined,
      event: "push",
      ref: "refs/heads/dev",
      baseRef: undefined,
      before: "b4",
    });
    assert.equal(inputFrom(["--base", "dev"], env).base, "dev");
  });

  test("an unreadable event file leaves no before (a full run)", () => {
    const eventPath = path.join(tmp, "broken.json");
    writeFileSync(eventPath, "{");
    assert.equal(inputFrom([], { GITHUB_EVENT_PATH: eventPath }).before, undefined);
  });

  test("GITHUB_OUTPUT lines are one line each, arrays as JSON", () => {
    const lines = outputLines(run(["apps/web/src/a.ts"]))
      .trimEnd()
      .split("\n");
    const out = Object.fromEntries(
      lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    assert.equal(out.mode, "affected");
    assert.deepEqual(JSON.parse(out.packages), ["@polvo/api", "@polvo/web"]);
    assert.deepEqual(
      JSON.parse(out.groups).map((g) => g.name),
      ["api", "api sqlite", "frontend"],
    );
    assert.equal(out.macos, "false");
    assert.ok(Array.isArray(JSON.parse(out.reasons)));
  });
});

describe("in a git repository", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "ci-scope-git-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const here = path.dirname(new URL(import.meta.url).pathname);
  let n = 0;

  function gitRepo() {
    const dir = path.join(tmp, `r${n++}`);
    mkdirSync(dir);
    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "dev");
    git("config", "user.email", "ci@example.invalid");
    git("config", "user.name", "ci");
    git("config", "commit.gpgsign", "false");
    const commit = (files, msg) => {
      for (const [f, body] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
        writeFileSync(path.join(dir, f), body);
      }
      git("add", "-A");
      git("commit", "-q", "-m", msg);
      return git("rev-parse", "HEAD");
    };
    return { dir, git, commit };
  }

  test("a push to dev compares with the commit before it", () => {
    const { dir, commit } = gitRepo();
    const before = commit({ "apps/web/src/a.ts": "1", "docs/a.md": "x" }, "one");
    commit({ "apps/web/src/a.ts": "2" }, "two");
    const r = { ...repo(dir), packages: () => WORKSPACE, affected: () => ["@polvo/web"] };
    const s = scope({ event: "push", ref: "refs/heads/dev", before }, r);
    assert.equal(s.mode, "affected");
    assert.equal(s.base, before);
    assert.deepEqual(s.packages, ["@polvo/api", "@polvo/web"]);
  });

  test("a docs-only push skips; a renamed file counts at both paths", () => {
    const { dir, git, commit } = gitRepo();
    const before = commit({ "docs/a.md": "x", "apps/web/src/a.ts": "1" }, "one");
    commit({ "docs/a.md": "y", "README.md": "z" }, "docs");
    assert.equal(scope({ event: "push", ref: "refs/heads/dev", before }, repo(dir)).mode, "skip");

    const mid = git("rev-parse", "HEAD");
    git("mv", "apps/web/src/a.ts", "docs/a.ts.md");
    git("commit", "-q", "-m", "move");
    const files = repo(dir).changedFiles(mid, "HEAD");
    assert.deepEqual(files.sort(), ["apps/web/src/a.ts", "docs/a.ts.md"]);
  });

  test("a before that is not an ancestor (force push): full", () => {
    const { dir, git, commit } = gitRepo();
    commit({ "apps/web/src/a.ts": "1" }, "one");
    const gone = commit({ "apps/web/src/a.ts": "2" }, "two");
    git("reset", "-q", "--hard", "HEAD~1");
    commit({ "apps/web/src/a.ts": "3" }, "three");
    const s = scope({ event: "push", ref: "refs/heads/dev", before: gone }, repo(dir));
    assert.equal(s.mode, "full");
    assert.match(s.reasons[0], /not an ancestor/);
  });

  test("a before the clone does not have: full", () => {
    const { dir, commit } = gitRepo();
    commit({ "apps/web/src/a.ts": "1" }, "one");
    const s = scope({ event: "push", ref: "refs/heads/dev", before: "1".repeat(40) }, repo(dir));
    assert.equal(s.mode, "full");
  });

  test("the CLI without turbo installed: a package change is a full run, written to GITHUB_OUTPUT", () => {
    const { dir, commit } = gitRepo();
    const before = commit({ "apps/web/src/a.ts": "1" }, "one");
    commit({ "apps/web/src/a.ts": "2" }, "two");
    const out = path.join(dir, "..", `out-${n}.txt`);
    const stdout = execFileSync("node", [path.join(here, "ci-scope.mjs")], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/dev",
        GITHUB_EVENT_PATH: "",
        GITHUB_STEP_SUMMARY: "",
        GITHUB_OUTPUT: out,
      },
      input: "",
    });
    // No before in the environment: full, before turbo is ever asked.
    assert.equal(JSON.parse(stdout).mode, "full");
    const withBefore = execFileSync("node", [path.join(here, "ci-scope.mjs"), "--before", before], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/dev",
        GITHUB_OUTPUT: out,
      },
    });
    const s = JSON.parse(withBefore);
    assert.equal(s.mode, "full");
    assert.match(s.reasons.at(-1), /turbo is not installed/);
    assert.match(readFileSync(out, "utf8"), /^mode=full$/m);
  });
});
