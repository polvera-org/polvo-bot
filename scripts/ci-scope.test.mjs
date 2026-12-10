// node --test scripts/ci-scope.test.mjs
// What a change needs checked (ci-scope.mjs): only the changed packages are tested, their
// dependents typechecked; a change outside the packages runs the script tests; a missing base or
// any failure turns into a full run. The decision is tested without a repository; a few cases run
// the git calls in a temporary repository, with turbo replaced (it has no node_modules).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  classify,
  decide,
  groupsFor,
  inputFrom,
  isQueuedPr,
  isVersionBranch,
  macosAllowed,
  outputLines,
  parseTurboLs,
  summary,
  pathsRegex,
  prChecked,
  repo,
  resolveBase,
  scope,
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
  { name: "@polvo/character", path: "packages/character" },
  { name: "@polvo/workspaces", path: "packages/workspaces" },
  { name: "@polvo/automations", path: "packages/automations" },
  { name: "@polvo/plugin-github", path: "packages/plugins/github" },
];
const run = (files) => decide({ base: "abc", files, packages: WORKSPACE });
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
    });
    assert.equal(s.mode, "skip");
    assert.deepEqual(s.groups, []);
    assert.equal(s.code, false);
    for (const k of ["lint_root", "isolation", "scripts", "macos", "image"])
      assert.equal(s[k], false, k);
  });

  test("agent instructions, packs and issue templates are documentation", () => {
    const files = [
      ".claude/packs/sdlc/pack.yaml",
      ".ministack/manual.md",
      ".github/ISSUE_TEMPLATE/bug.yml",
      ".github/PULL_REQUEST_TEMPLATE.md",
    ];
    assert.equal(decide({ base: "abc", files, packages: unused }).mode, "skip");
  });

  test("no changed files: skip", () => {
    assert.equal(run([]).mode, "skip");
  });

  test("changelog entries with documentation: the root lint checks them, nothing else runs", () => {
    for (const files of [["changes/415-a.md", "docs/dev.md"], ["CHANGELOG.md"]]) {
      const s = decide({ base: "abc", files, packages: unused });
      assert.equal(s.mode, "affected", files.join());
      assert.equal(s.lint_root, true);
      assert.equal(s.code, false);
      assert.deepEqual(s.groups, []);
      assert.equal(s.filter, "");
      assert.equal(s.typecheck, "");
      for (const k of ["isolation", "scripts", "macos", "image"]) assert.equal(s[k], false, k);
      assert.match(s.reasons.join(), /changelog/);
    }
  });

  test("Markdown under apps/ and packages/ ships: not documentation", () => {
    const s = run(["packages/plugins/github/README.md"]);
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.packages, ["@polvo/plugin-github"]);
  });
});

describe("decide: changed packages only", () => {
  test("apps/web: web is built, linted and tested, it and its dependents typechecked", () => {
    const s = run(["apps/web/src/App.tsx", "apps/web/test/app.test.tsx"]);
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.packages, ["@polvo/web"]);
    assert.equal(s.filter, "--filter=@polvo/web");
    assert.equal(s.typecheck, "--filter=...@polvo/web");
    assert.deepEqual(groupNames(s), ["frontend"]);
    assert.equal(s.code, true);
    assert.equal(s.lint_root, true);
    for (const k of ["isolation", "scripts", "macos"]) assert.equal(s[k], false, k);
  });

  test("packages/db: only its own tests, on Postgres and SQLite; its dependents are typechecked", () => {
    const s = run(["packages/db/src/repos/agents.ts"]);
    assert.deepEqual(s.packages, ["@polvo/db"]);
    assert.equal(s.typecheck, "--filter=...@polvo/db");
    assert.deepEqual(
      s.groups.map((g) => [g.id, g.db, g.filter]),
      [
        ["rest", "pg", "--filter=@polvo/db"],
        ["rest-sqlite", "sqlite", "--filter=@polvo/db"],
      ],
    );
  });

  test("the engine: its two shards on each backend", () => {
    const s = run(["packages/engine/src/core/context.ts"]);
    assert.deepEqual(
      s.groups.map((g) => g.id),
      ["engine-1", "engine-2", "engine-1-sqlite", "engine-2-sqlite"],
    );
  });

  test("the files a script test reads turn the script tests on: the engine and the tokens", () => {
    // scripts/app-icons.test.mjs holds the icons to the engine's drawing in the tokens' colours
    for (const f of [
      "packages/character/src/engine.ts",
      "packages/character/src/svg.ts",
      "packages/ui/src/theme/tokens.css",
    ]) {
      const s = run([f]);
      assert.equal(s.scripts, true, f);
      assert.ok(s.reasons.some((r) => r.startsWith("read by the script tests:")), f);
    }
    for (const f of ["packages/character/test/polvoStyle.test.ts", "packages/ui/src/index.ts"])
      assert.equal(run([f]).scripts, false, f);
  });

  test("the walls' code turns isolation on", () => {
    assert.equal(run(["packages/workspaces/src/index.ts"]).isolation, true);
    assert.equal(run(["packages/engine/src/sandbox/slot.ts"]).isolation, true);
    assert.equal(run(["packages/engine/src/core/context.ts"]).isolation, false);
    // What apps/api/test/isolation runs for real.
    assert.equal(run(["apps/api/src/purge.ts"]).isolation, true);
    assert.equal(run(["apps/api/src/ops/isolation.ts"]).isolation, true);
    // The launcher bound and proven, the sign-in uid's sweep, and the conformance the pool-uid suite runs.
    for (const f of [
      "apps/api/src/compose.ts",
      "apps/api/src/compose/harness.ts",
      "packages/kernel/src/testing/conformance/launcher.ts",
    ])
      assert.equal(run([f]).isolation, true, f);
    assert.equal(run(["apps/api/src/compose/spaces.ts"]).isolation, false);
    // What the image's `base` stage takes from deploy/agent: only the isolation job builds `base`,
    // and its suites run the browser as a pool uid. The user-space installer is not in the image.
    for (const f of [
      "deploy/agent/browser.pin",
      "deploy/agent/bin/agent-browser",
      "deploy/agent/bin/gh",
      "deploy/agent/libexec/git-credential-polvo",
      "deploy/agent/hooks/pre-push",
    ])
      assert.equal(run([f]).isolation, true, f);
    assert.equal(run(["deploy/agent/install-browser.sh"]).isolation, false);
    assert.equal(run(["packages/kernel/src/testing/conformance/harness.ts"]).isolation, false);
    // What starts processes as other users (01-launcher spec, finding F2).
    for (const f of [
      "packages/engine/src/checks/index.ts",
      "packages/engine/src/harness-login/session.ts",
      "packages/engine/src/harness-install/installer.ts",
      "packages/engine/src/recovery/index.ts",
      "packages/acp/src/local.ts",
    ])
      assert.equal(run([f]).isolation, true, f);
    assert.equal(run(["packages/acp/src/bridge.ts"]).isolation, false);
  });

  test("what the app image is built from turns the image build on", () => {
    for (const f of [
      "deploy/workspace/Dockerfile",
      "deploy/workspace/entrypoint.sh",
      "packages/site-kit/bin/polvo-site.mjs",
      "packages/site-kit/template/src/pages/Home.tsx",
      "packages/site-kit/README.md",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "package.json",
      ".dockerignore",
      ".github/workflows/ci.yml",
      // The kit's workspace dependencies: `pnpm deploy --prod` lays out their production output,
      // and the smoke step builds a page from it. Their manifests, sources and assets.
      "packages/ui/package.json",
      "packages/character/package.json",
      "packages/base/package.json",
      "packages/ui/src/index.ts",
      "packages/character/src/index.ts",
      "packages/character/src/engine.ts",
      "packages/base/src/index.ts",
    ])
      assert.equal(run([f]).image, true, f);
    for (const f of [
      "apps/api/src/compose/site-kit-export.ts",
      "apps/web/src/App.tsx",
      "apps/www/package.json",
      "packages/engine/package.json",
      "apps/api/package.json",
      "deploy/agent/bin/gh",
      ".github/workflows/image.yml",
      "scripts/ci-scope.mjs",
      "turbo.json",
    ])
      assert.equal(run([f]).image, false, f);
    // With other changes alongside: still on.
    assert.equal(run(["apps/web/src/App.tsx", "pnpm-lock.yaml"]).image, true);
  });

  test("an isolation path is a folder (everything under it) or one file (only itself)", () => {
    const re = pathsRegex(["deploy/workspace/", "scripts/test-isolation.mjs"]);
    assert.ok(re.test("deploy/workspace/a/b.sh"));
    assert.ok(re.test("scripts/test-isolation.mjs"));
    assert.ok(!re.test("scripts/test-isolation.mjs.bak"));
    assert.ok(!re.test("deploy/workspacex/a"));
    assert.ok(!re.test("x/deploy/workspace/a"));
  });

  test("root files (workflows, scripts): script tests only", () => {
    for (const f of [
      ".github/workflows/ci.yml",
      "scripts/ci-scope.mjs",
      "scripts/test-lanes.mjs",
      "Makefile",
    ]) {
      const s = decide({ base: "abc", files: [f], packages: unused });
      assert.equal(s.mode, "affected", f);
      assert.deepEqual(s.groups, [], f);
      assert.equal(s.code, false, f);
      assert.equal(s.typecheck, "", f);
      assert.equal(s.scripts, true, f);
      assert.equal(s.lint_root, true, f);
    }
  });

  test("root configs: script tests and every package typechecked, no package tested", () => {
    const every = WORKSPACE.map((p) => p.name)
      .sort()
      .map((n) => `--filter=${n}`)
      .join(" ");
    for (const f of [
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "vitest.shared.ts",
      "turbo.json",
      "package.json",
      "tsconfig.base.json",
      "eslint.config.js",
    ]) {
      const s = run([f]);
      assert.equal(s.mode, "affected", f);
      assert.deepEqual(s.groups, [], f);
      assert.deepEqual(s.packages, [], f);
      assert.equal(s.code, false, f);
      assert.equal(s.typecheck, every, f);
      assert.equal(s.scripts, true, f);
    }
    // With a package change too: every package, not only its dependents.
    const s = run(["turbo.json", "apps/web/src/App.tsx"]);
    assert.deepEqual(s.packages, ["@polvo/web"]);
    assert.equal(s.typecheck, every);
  });

  test("deploy/workspace/install.sh: scripts, macOS and isolation, no test group, no package check", () => {
    const s = decide({ base: "abc", files: ["deploy/workspace/install.sh"], packages: unused });
    assert.deepEqual(s.groups, []);
    assert.deepEqual(s.packages, []);
    assert.equal(s.code, false);
    assert.equal(s.scripts, true);
    assert.equal(s.macos, true);
    assert.equal(s.isolation, true);
  });

  test("docs/design/ counts as @polvo/ui (a ui test reads it)", () => {
    const s = run(["docs/design/moodboard-a/polvo-engine.js"]);
    assert.deepEqual(s.packages, ["@polvo/ui"]);
    assert.equal(run(["docs/design/notes.md"]).packages[0], "@polvo/ui");
    assert.equal(s.scripts, false);
  });

  test("the entrypoint counts as @polvo/engine and still runs the script and isolation tests", () => {
    const s = run(["deploy/workspace/entrypoint.sh"]);
    assert.deepEqual(s.packages, ["@polvo/engine"]);
    assert.equal(s.scripts, true);
    assert.equal(s.isolation, true);
  });

  test("the Dockerfile counts as @polvo/engine (its ENV block is read by the settings test)", () => {
    const s = run(["deploy/workspace/Dockerfile"]);
    assert.deepEqual(s.packages, ["@polvo/engine"]);
    assert.equal(s.scripts, true);
    assert.equal(s.isolation, true);
  });

  test("a file under packages/ that no package owns: a root change", () => {
    const s = run(["packages/new-thing/src/index.ts"]);
    assert.equal(s.mode, "affected");
    assert.deepEqual(s.packages, []);
    assert.equal(s.scripts, true);
  });

  test("docs next to code do not change the code's scope", () => {
    assert.deepEqual(run(["apps/www/src/App.tsx", "docs/dev.md"]).packages, ["@polvo/www"]);
  });

  test("api and frontend: two shards each (api on each backend)", () => {
    assert.deepEqual(
      run(["apps/api/src/b.ts"]).groups.map((g) => [g.name, g.id, g.shard, g.db]),
      [
        ["api 1/2", "api-1", "1/2", "pg"],
        ["api 2/2", "api-2", "2/2", "pg"],
        ["api 1/2 sqlite", "api-1-sqlite", "1/2", "sqlite"],
        ["api 2/2 sqlite", "api-2-sqlite", "2/2", "sqlite"],
      ],
    );
    assert.deepEqual(
      run(["apps/web/src/App.tsx", "packages/ui/src/index.ts"]).groups.map((g) => [
        g.name,
        g.id,
        g.shard,
        g.db,
        g.filter,
      ]),
      [
        ["frontend 1/2", "frontend-1", "1/2", false, "--filter=@polvo/web --filter=@polvo/ui"],
        ["frontend 2/2", "frontend-2", "2/2", false, "--filter=@polvo/web --filter=@polvo/ui"],
      ],
    );
    assert.deepEqual(
      groupsFor([], { full: true }).map((g) => g.id),
      [
        "engine-1",
        "engine-2",
        "engine-1-sqlite",
        "engine-2-sqlite",
        "api-1",
        "api-2",
        "api-1-sqlite",
        "api-2-sqlite",
        "frontend-1",
        "frontend-2",
        "rest",
        "rest-sqlite",
      ],
    );
  });

  test("serial lane: the first shard of a group runs it for its packages that have one", () => {
    const s = run(["packages/engine/src/a.ts", "apps/api/src/b.ts", "apps/web/src/c.tsx"]);
    assert.deepEqual(
      s.groups.map((g) => [g.id, g.serial]),
      [
        ["engine-1", "--filter=@polvo/engine"],
        ["engine-2", ""],
        ["engine-1-sqlite", "--filter=@polvo/engine"],
        ["engine-2-sqlite", ""],
        // The api's lane holds only test/isolation/, which skips outside the workspace container.
        ["api-1", ""],
        ["api-2", ""],
        ["api-1-sqlite", ""],
        ["api-2-sqlite", ""],
        ["frontend-1", "--filter=@polvo/web"],
        ["frontend-2", ""],
      ],
    );
    const full = groupsFor([], { full: true });
    // Cursor's lane is only test/isolation/ too.
    assert.equal(full.find((g) => g.id === "rest").serial, "");
    assert.equal(full.find((g) => g.id === "rest-sqlite").serial, "");
    assert.equal(full.find((g) => g.id === "api-1").serial, "");
    assert.equal(full.find((g) => g.id === "engine-1").serial, "--filter=@polvo/engine");
    assert.equal(full.find((g) => g.id === "frontend-1").serial, "--filter=@polvo/web");
  });

  test("groups on chosen database backends: a group without database suites runs once", () => {
    const sqlite = groupsFor(["@polvo/engine", "@polvo/web"], { dbBackends: ["sqlite"] });
    assert.deepEqual(
      sqlite.map((g) => [g.id, g.db]),
      [
        ["engine-1-sqlite", "sqlite"],
        ["engine-2-sqlite", "sqlite"],
        ["frontend-1", false],
        ["frontend-2", false],
      ],
    );
    assert.equal(sqlite[0].serial, "--filter=@polvo/engine");
  });

  test("full mode builds the image too", () => {
    const s = scope({ event: "workflow_dispatch" }, {});
    assert.equal(s.mode, "full");
    assert.equal(s.image, true);
  });

  test("full mode needs no package list: the rest group excludes the named ones", () => {
    const rest = groupsFor([], { full: true }).find((g) => g.group === "rest");
    assert.equal(
      rest.filter,
      "--filter=!@polvo/engine --filter=!@polvo/api --filter=!@polvo/web --filter=!@polvo/ui " +
        "--filter=!@polvo/character --filter=!@polvo/www",
    );
  });
});

test("a change @polvo/api's tests read (cross-reads.mjs) tests web only, not the api", () => {
  assert.deepEqual(run(["apps/web/src/api/automations.ts"]).packages, ["@polvo/web"]);
});

test("classify sorts each path into one kind", () => {
  assert.equal(classify("pnpm-lock.yaml").kind, "side");
  assert.equal(classify("apps/api/src/main.ts").kind, "package");
  assert.equal(classify("scripts/README.md").kind, "docs");
  assert.equal(classify("deploy/homelab/backup.sh").kind, "side");
  assert.equal(classify(".claude/packs/sdlc/pack.yaml").kind, "docs");
  assert.equal(classify(".mystery/x.json").kind, "side");
  assert.deepEqual(classify("docs/design/a.css"), { kind: "cross", pkg: "@polvo/ui" });
});

describe("resolveBase", () => {
  const git = { mergeBase: (ref) => `mb(${ref})`, isAncestor: () => true };

  test("pull request: the merge base with origin/<base>", () => {
    assert.equal(
      resolveBase({ event: "pull_request", baseRef: "v0.5.0" }, git).base,
      "mb(origin/v0.5.0)",
    );
  });

  test("push to a version branch: the commit before it", () => {
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/v0.5.0", before: "b4" }, git).base,
      "b4",
    );
  });

  test("push to a version branch with an all-zero, missing or non-ancestor before: full", () => {
    const zero = "0".repeat(40);
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/v0.5.0", before: zero }, git).base,
      null,
    );
    assert.equal(resolveBase({ event: "push", ref: "refs/heads/v0.5.0" }, git).base, null);
    const forced = { ...git, isAncestor: () => false };
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/v0.5.0", before: "b4" }, forced).base,
      null,
    );
  });

  test("push to main: the commit before it, as a version branch", () => {
    assert.equal(
      resolveBase({ event: "push", ref: "refs/heads/main", before: "b4" }, git).base,
      "b4",
    );
  });

  test("push to dev (retired), a branch that only looks like a version, or a tag: full", () => {
    for (const ref of [
      "refs/heads/dev",
      "refs/heads/v0.5",
      "refs/heads/v0.5.0-rc.1",
      "refs/heads/voice-fix",
      "refs/heads/v01.5.0",
      "refs/tags/v0.5.0",
    ]) {
      assert.equal(resolveBase({ event: "push", ref, before: "b4" }, git).base, null, ref);
    }
  });

  test("schedule, manual run without a base, unknown event: full", () => {
    assert.equal(resolveBase({ event: "schedule", ref: "refs/heads/v0.5.0" }, git).base, null);
    assert.equal(
      resolveBase({ event: "workflow_dispatch", ref: "refs/heads/v0.5.0" }, git).base,
      null,
    );
    assert.equal(resolveBase({}, git).base, null);
  });

  test("a merge base that cannot be found: full", () => {
    const broken = { mergeBase: () => assert.fail("fatal: Not a valid object name origin/v0.5.0") };
    const r = resolveBase({ event: "pull_request", baseRef: "v0.5.0" }, broken);
    assert.equal(r.base, null);
    assert.match(r.reason, /base not found/);
  });

  test("an explicit base (local use) wins over the event", () => {
    assert.equal(
      resolveBase({ base: "v0.5.0", event: "push", ref: "refs/heads/main" }, git).base,
      "mb(v0.5.0)",
    );
  });
});

test("isVersionBranch: vX.Y.Z exactly, no leading zeros, nothing after", () => {
  for (const ok of ["v0.5.0", "v0.5.1", "v1.0.0", "v10.20.30"]) {
    assert.equal(isVersionBranch(ok), true, ok);
  }
  for (const no of [
    "dev",
    "main",
    "v0.5",
    "v0.5.0-rc.1",
    "v0.5.0.1",
    "v01.5.0",
    "v0.05.0",
    "0.5.0",
    "V0.5.0",
    "voice-fix",
    "refs/heads/v0.5.0",
    "",
    undefined,
  ]) {
    assert.equal(isVersionBranch(no), false, String(no));
  }
});

describe("which pull requests are checked", () => {
  const ok = {
    head: () => "h",
    mergeBase: () => "b",
    isAncestor: () => true,
    changedFiles: () => ["apps/web/src/a.ts"],
    packages: () => WORKSPACE,
  };

  test("into a version branch, into main, and polvo's fix PRs into any base", () => {
    assert.equal(prChecked({ baseRef: "v0.5.0", headRef: "agent/x" }), true);
    assert.equal(prChecked({ baseRef: "main", headRef: "agent/x" }), true);
    assert.equal(prChecked({ baseRef: "agent/x", headRef: "polvo/fix-12" }), true);
    const s = scope({ event: "pull_request", baseRef: "v0.5.0", headRef: "agent/x" }, ok);
    assert.equal(s.mode, "affected");
  });

  // ci.yml's filter is only startsWith(base, 'v'): this is the exact rule.
  test("into another branch, even one starting with v: skip", () => {
    for (const baseRef of ["voice-fix", "v0.5", "dev", "agent/x"]) {
      assert.equal(prChecked({ baseRef, headRef: "agent/y" }), false, baseRef);
      const s = scope({ event: "pull_request", baseRef, headRef: "agent/y" }, ok);
      assert.equal(s.mode, "skip", baseRef);
      assert.equal(s.code, false);
      assert.deepEqual(s.groups, []);
      assert.match(s.reasons[0], /not checked/);
    }
  });

  // The release PR: the repository's own default branch (the current version branch) into main.
  const repo = "polvera-org/polvo-bot";
  const release = {
    baseRef: "main",
    headRef: "v0.6.0",
    headRepo: repo,
    repository: repo,
    defaultBranch: "v0.6.0",
  };

  // It skips the ordinary pull request checks (prChecked false, no affected scope), and runs the
  // whole suite instead: nothing else checked its head (no push run on a version branch).
  test("the release PR (the same repository's default branch into main): skip", () => {
    assert.equal(prChecked(release), false);
    const s = scope({ event: "pull_request", ...release }, ok);
    assert.equal(s.mode, "full");
    assert.match(s.reasons[0], /release pull request/);
  });

  test("the release PR into main: the whole branch at its head, not a skip", () => {
    // No git call is needed: the release PR is checked in full whatever changed.
    const noGit = {
      head: () => assert.fail("head"),
      mergeBase: () => assert.fail("mergeBase"),
      isAncestor: () => assert.fail("isAncestor"),
      changedFiles: () => assert.fail("changedFiles"),
      packages: () => assert.fail("packages"),
    };
    for (const r of [ok, noGit]) {
      for (const lightPr of [false, true]) {
        const s = scope({ event: "pull_request", lightPr, ...release }, r);
        assert.equal(s.mode, "full");
        assert.equal(s.code, true);
        assert.equal(s.lint_root, true);
        assert.equal(s.isolation, true);
        assert.equal(s.scripts, true);
        assert.equal(s.image, true);
        assert.equal(s.macos, true);
        assert.ok(s.groups.length > 0);
        assert.deepEqual(s.reasons, [
          "the release pull request v0.6.0 into main: the whole branch at its head",
        ]);
        assert.equal(s.audit, false);
      }
    }
  });

  test("anything else into main is checked, even a head that looks like a version", () => {
    const cases = {
      "a v-prefixed name that is no version": { headRef: "v1.2.3-evil" },
      "a branch starting with v": { headRef: "voice-fix" },
      "another v branch": { headRef: "vero/x" },
      "a fork's branch named like the default": { headRepo: "someone/polvo-bot" },
      "a patch branch that is not the default": { headRef: "v0.5.1" },
      "no head repository known": { headRepo: undefined },
      "no default branch known": { defaultBranch: undefined },
      "no repository known": { repository: undefined },
    };
    for (const [name, change] of Object.entries(cases)) {
      const pr = { ...release, ...change };
      assert.equal(prChecked(pr), true, name);
      assert.equal(scope({ event: "pull_request", ...pr }, ok).mode, "affected", name);
    }
  });

  test("pushes and manual runs are not pull requests: not narrowed here", () => {
    const s = scope({ event: "push", ref: "refs/heads/v0.5.0", before: "b4" }, ok);
    assert.equal(s.mode, "affected");
  });
});

describe("scope fails closed", () => {
  const ok = {
    head: () => "h",
    mergeBase: () => "b",
    isAncestor: () => true,
    changedFiles: () => ["apps/web/src/a.ts"],
    packages: () => WORKSPACE,
  };

  test("the happy path is affected", () => {
    const s = scope({ event: "pull_request", baseRef: "v0.5.0" }, ok);
    assert.equal(s.mode, "affected");
    assert.equal(s.base, "b");
    assert.match(s.reasons[0], /merge base with origin\/v0.5.0/);
  });

  for (const broken of ["head", "changedFiles", "packages"]) {
    test(`${broken} throwing: full`, () => {
      const r = { ...ok, [broken]: () => assert.fail(`${broken} broke`) };
      const s = scope({ event: "pull_request", baseRef: "v0.5.0" }, r);
      assert.equal(s.mode, "full");
      assert.match(s.reasons.at(-2), new RegExp(`${broken} broke`));
      assert.equal(s.reasons.at(-1), "macOS script tests: only on the way to main");
      assert.equal(s.macos, false);
    });
  }

  test("macOS script tests only on the way to main", () => {
    assert.equal(macosAllowed({ event: "pull_request", baseRef: "v0.5.0" }), false);
    assert.equal(macosAllowed({ event: "pull_request", baseRef: "polvo/fix-1" }), false);
    assert.equal(macosAllowed({ event: "pull_request", baseRef: "main" }), true);
    assert.equal(macosAllowed({ event: "push", ref: "refs/heads/v0.5.0" }), true);
    assert.equal(macosAllowed({ event: "push", ref: "refs/heads/main" }), true);
    assert.equal(macosAllowed({ event: "push", ref: "refs/heads/voice-fix" }), false);
    assert.equal(macosAllowed({ event: "push", ref: "refs/heads/polvo/fix-1" }), false);
    assert.equal(macosAllowed({ event: "workflow_dispatch" }), true);
    assert.equal(macosAllowed({}), true);
    const installer = { ...ok, changedFiles: () => ["deploy/workspace/install.sh"] };
    const intoVersion = scope({ event: "pull_request", baseRef: "v0.5.0" }, installer);
    assert.equal(intoVersion.macos, false);
    assert.equal(intoVersion.scripts, true);
    assert.match(intoVersion.reasons.at(-1), /only on the way to main/);
    assert.equal(scope({ event: "pull_request", baseRef: "main" }, installer).macos, true);
    // A push to a version branch is on the way to main (ci.yml does not run on one today; the
    // release pull request into main is the gate, scope mode full).
    const versionPush = scope({ event: "push", ref: "refs/heads/v0.5.0", before: "b4" }, installer);
    assert.equal(versionPush.mode, "affected");
    assert.equal(versionPush.macos, true);
    assert.ok(
      !versionPush.reasons.some((r) => /only on the way to main/.test(r)),
      versionPush.reasons.join("\n"),
    );
    // dev is retired: a push there is not on the way to main any more.
    assert.equal(macosAllowed({ event: "push", ref: "refs/heads/dev" }), false);
  });

  test("turbo printing something unexpected: full", () => {
    assert.throws(() => parseTurboLs("{}"));
    assert.throws(() => parseTurboLs("not json"));
    const r = { ...ok, packages: () => parseTurboLs('{"packages":{"items":[{"name":1}]}}') };
    assert.equal(scope({ event: "pull_request", baseRef: "v0.5.0" }, r).mode, "full");
  });
});

describe("merge queue tiers", () => {
  /** git and turbo, with `files` as the diff; records the base the diff was asked from. */
  const fake = (files, { ancestor = true } = {}) => {
    const seen = [];
    return {
      seen,
      head: () => "h",
      mergeBase: (ref) => `mb(${ref})`,
      isAncestor: () => ancestor,
      changedFiles: (base) => {
        seen.push(base);
        return files;
      },
      packages: () => WORKSPACE,
    };
  };
  const queued = { event: "pull_request", baseRef: "v0.5.0", defaultBranch: "v0.5.0" };
  const light = { ...queued, lightPr: true };
  const legs = (s) => [...new Set(s.groups.map((g) => g.db))];
  const CODE = ["apps/web/src/a.ts", "packages/engine/src/core/context.ts"];
  const DIFFS = {
    "web and engine": CODE,
    "the database package": ["packages/db/src/repos/agents.ts"],
    "the walls and the image": ["deploy/workspace/Dockerfile", "packages/workspaces/src/a.ts"],
    "the installer": ["deploy/workspace/install.sh"],
    "scripts only": ["scripts/ci-scope.mjs"],
    "a root config": ["pnpm-lock.yaml"],
    "changelog entries": ["changes/424-a.md"],
    "documentation only": ["docs/dev.md"],
    nothing: [],
  };

  test("isQueuedPr: a pull request into the default branch when it is a version branch", () => {
    assert.equal(isQueuedPr(queued), true);
    assert.equal(isQueuedPr({ ...queued, baseRef: "v0.5.1" }), false);
    assert.equal(isQueuedPr({ ...queued, baseRef: "main", defaultBranch: "main" }), false);
    assert.equal(isQueuedPr({ ...queued, defaultBranch: undefined }), false);
    assert.equal(isQueuedPr({ ...queued, event: "push" }), false);
    assert.equal(isQueuedPr({ ...queued, event: "merge_group" }), false);
  });

  // The safety property: until ci.yml sets CI_MERGE_QUEUE=1 (with the merge queue live), a pull
  // request is checked exactly as before the merge queue existed: the same decision, audit off.
  test("without CI_MERGE_QUEUE=1 a pull request's checks are today's, whatever it changes", () => {
    for (const env of [{}, { CI_MERGE_QUEUE: "0" }, { CI_MERGE_QUEUE: "true" }]) {
      const input = {
        ...inputFrom([], {
          ...env,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_BASE_REF: "v0.5.0",
          GITHUB_HEAD_REF: "agent/x",
          DEFAULT_BRANCH: "v0.5.0",
        }),
      };
      assert.equal(input.lightPr, false);
      for (const [name, files] of Object.entries(DIFFS)) {
        const d = decide({ base: "mb(origin/v0.5.0)", files, packages: WORKSPACE });
        const today = {
          ...d,
          reasons: ["merge base with origin/v0.5.0", ...d.reasons],
          audit: false,
        };
        if (d.macos) {
          today.macos = false;
          today.reasons.push("macOS script tests: only on the way to main");
        }
        assert.deepEqual(scope(input, fake(files)), today, name);
        // Every database group on both backends, as before.
        for (const g of today.groups.filter((x) => x.db)) {
          const legsOf = today.groups.filter((x) => x.group === g.group).map((x) => x.db);
          assert.deepEqual([...new Set(legsOf)], ["pg", "sqlite"], `${name}: ${g.group}`);
        }
      }
    }
  });

  test("light PR, @polvo/db untouched: SQLite only, no image, no audit; static and isolation as before", () => {
    const files = ["packages/engine/src/runs/a.ts", "apps/web/src/a.ts", "pnpm-lock.yaml"];
    const s = scope(light, fake(files));
    const full = scope(queued, fake(files));
    assert.equal(s.mode, "affected");
    assert.deepEqual(legs(s), ["sqlite", false]);
    assert.deepEqual(
      s.groups.map((g) => g.id),
      ["engine-1-sqlite", "engine-2-sqlite", "frontend-1", "frontend-2"],
    );
    assert.equal(s.groups[0].serial, "--filter=@polvo/engine");
    assert.equal(full.image, true);
    assert.equal(s.image, false);
    assert.equal(s.audit, false);
    assert.equal(s.macos, false);
    const same = ["packages", "filter", "typecheck", "code", "lint_root", "isolation", "scripts"];
    for (const k of same) assert.deepEqual(s[k], full[k], k);
    assert.equal(s.isolation, true);
    assert.ok(s.reasons.includes("app image: deferred to the merge queue"), s.reasons.join("\n"));
    assert.ok(
      s.reasons.includes("database tests: sqlite only on PR (postgres runs in the merge queue)"),
      s.reasons.join("\n"),
    );
    // Isolation stays path-gated.
    assert.equal(scope(light, fake(["apps/web/src/a.ts"])).isolation, false);
  });

  test("light PR, @polvo/db changed: Postgres and SQLite", () => {
    const s = scope(light, fake(["packages/db/src/a.ts", "packages/engine/src/core/a.ts"]));
    assert.deepEqual(legs(s), ["pg", "sqlite"]);
    assert.deepEqual(
      s.groups.map((g) => g.id),
      ["engine-1", "engine-2", "engine-1-sqlite", "engine-2-sqlite", "rest", "rest-sqlite"],
    );
    assert.equal(s.audit, false);
    assert.ok(!s.reasons.some((r) => /sqlite only/.test(r)), s.reasons.join("\n"));
  });

  test("light PR, documentation only or nothing: skip", () => {
    for (const files of [["docs/a.md", "README.md"], []]) {
      const s = scope(light, fake(files));
      assert.equal(s.mode, "skip", files.join());
      assert.equal(s.audit, false);
    }
  });

  test("light PR whose base cannot be found: full, as before (fails closed)", () => {
    const broken = { ...fake(CODE), mergeBase: () => assert.fail("no base") };
    const s = scope(light, broken);
    assert.equal(s.mode, "full");
    assert.deepEqual(legs(s), ["pg", "sqlite", false]);
    assert.equal(s.image, true);
  });

  test("light asked for, but into main or a patch branch (no merge queue): the full PR checks", () => {
    const files = ["packages/engine/src/core/a.ts", "pnpm-lock.yaml"];
    for (const input of [
      { ...light, baseRef: "main" },
      { ...light, baseRef: "v0.5.1" },
      { ...light, defaultBranch: undefined },
    ]) {
      const s = scope(input, fake(files));
      const name = `${input.baseRef} (default ${input.defaultBranch})`;
      assert.deepEqual(legs(s), ["pg", "sqlite"], name);
      assert.equal(s.image, true, name);
      assert.deepEqual(s, scope({ ...input, lightPr: false }, fake(files)), name);
    }
    // Image stays path-gated there.
    assert.equal(scope({ ...light, baseRef: "v0.5.1" }, fake(["apps/web/src/a.ts"])).image, false);
  });

  const group = (files, more = {}) => {
    const r = fake(files, more);
    return { r, s: scope({ event: "merge_group", mergeGroupBase: "q0", ...more.input }, r) };
  };

  test("merge group: the diff from the group's base commit", () => {
    const { r, s } = group(CODE);
    assert.deepEqual(r.seen, ["q0"]);
    assert.equal(s.base, "q0");
    assert.equal(s.reasons[0], "merge group: base q0");
  });

  test("merge group of documentation only (or nothing): skip, no audit", () => {
    for (const files of [["docs/a.md", "README.md"], []]) {
      const { s } = group(files);
      assert.equal(s.mode, "skip", files.join());
      assert.equal(s.audit, false);
      assert.deepEqual(s.groups, []);
    }
  });

  test("merge group with code: the whole heavy suite on both backends", () => {
    for (const files of [["apps/web/src/a.ts"], ["scripts/ci-scope.mjs"], ["changes/424-a.md"]]) {
      const { s } = group(files);
      const name = files.join();
      assert.equal(s.mode, "full", name);
      assert.deepEqual(s.groups, groupsFor([], { full: true }), name);
      assert.deepEqual(legs(s), ["pg", "sqlite", false], name);
      for (const k of ["code", "lint_root", "isolation", "image", "scripts", "audit"])
        assert.equal(s[k], true, `${name}: ${k}`);
      assert.equal(s.macos, false, name);
      assert.equal(s.filter, "", name);
      assert.equal(s.typecheck, "", name);
    }
  });

  test("merge group: macOS only when the installer's files changed", () => {
    assert.equal(group(["deploy/workspace/install.sh", "apps/web/src/a.ts"]).s.macos, true);
    assert.equal(group(["scripts/workspace-install.test.mjs"]).s.macos, true);
    assert.equal(group(["deploy/workspace/compose.yaml"]).s.macos, false);
  });

  test("merge group without a base, with an all-zero one, or one not an ancestor: full", () => {
    for (const [name, mergeGroupBase, ancestor] of [
      ["missing", undefined, true],
      ["empty", "", true],
      ["all zero", "0".repeat(40), true],
      ["not an ancestor", "q0", false],
    ]) {
      const r = fake(["docs/a.md"], { ancestor });
      const s = scope({ event: "merge_group", mergeGroupBase }, r);
      assert.equal(s.mode, "full", name);
      assert.deepEqual(r.seen, [], name);
      assert.equal(s.audit, true, name);
      assert.equal(s.image, true, name);
      assert.equal(s.isolation, true, name);
      assert.equal(s.macos, true, name);
    }
    const r = resolveBase({ event: "merge_group" }, fake([]));
    assert.deepEqual(r, { base: null, reason: "merge group without a base commit: everything" });
    const odd = resolveBase(
      { event: "merge_group", mergeGroupBase: "q0" },
      fake([], { ancestor: false }),
    );
    assert.equal(odd.base, null);
    assert.match(odd.reason, /q0 is not an ancestor/);
  });

  test("merge group whose diff fails: full", () => {
    const r = { ...fake([]), changedFiles: () => assert.fail("bad object q0") };
    const s = scope({ event: "merge_group", mergeGroupBase: "q0" }, r);
    assert.equal(s.mode, "full");
    assert.equal(s.audit, true);
    assert.match(s.reasons.join(), /bad object q0/);
  });

  test("schedule: everything with audit, never macOS", () => {
    const s = scope({ event: "schedule", ref: "refs/heads/v0.5.0" }, fake(CODE));
    assert.equal(s.mode, "full");
    assert.equal(s.audit, true);
    assert.equal(s.macos, false);
    assert.equal(s.image, true);
    assert.equal(macosAllowed({ event: "schedule" }), false);
    assert.equal(macosAllowed({ event: "merge_group" }), true);
  });

  test("push and manual runs: audit unless skipped; pull requests never", () => {
    const push = { event: "push", ref: "refs/heads/v0.5.0", before: "b4" };
    assert.equal(scope(push, fake(CODE)).audit, true);
    assert.equal(scope(push, fake(["docs/a.md"])).audit, false);
    assert.equal(scope({ event: "workflow_dispatch" }, fake(CODE)).audit, true);
    assert.equal(scope({ ...queued, baseRef: "main" }, fake(CODE)).audit, false);
    assert.equal(scope(queued, fake(CODE)).audit, false);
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
      GITHUB_REF: "refs/heads/v0.5.0",
      GITHUB_EVENT_PATH: eventPath,
    };
    assert.deepEqual(inputFrom([], env), {
      base: undefined,
      event: "push",
      ref: "refs/heads/v0.5.0",
      baseRef: undefined,
      headRef: undefined,
      headRepo: undefined,
      repository: undefined,
      defaultBranch: undefined,
      before: "b4",
      mergeGroupBase: undefined,
      lightPr: false,
    });
    assert.equal(inputFrom(["--base", "v0.5.0"], env).base, "v0.5.0");
    const pr = {
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_BASE_REF: "main",
      GITHUB_HEAD_REF: "v0.5.0",
    };
    assert.equal(inputFrom([], pr).headRef, "v0.5.0");
    assert.equal(inputFrom(["--head-ref", "agent/x"], pr).headRef, "agent/x");
    const ids = { GITHUB_REPOSITORY: "o/r", HEAD_REPO: "f/r", DEFAULT_BRANCH: "v0.5.0" };
    const got = inputFrom([], ids);
    assert.deepEqual([got.repository, got.headRepo, got.defaultBranch], ["o/r", "f/r", "v0.5.0"]);
    const flags = ["--repository", "a/b", "--head-repo", "c/d", "--default-branch", "v0.6.0"];
    const over = inputFrom(flags, ids);
    assert.deepEqual([over.repository, over.headRepo, over.defaultBranch], ["a/b", "c/d", "v0.6.0"]);
  });

  test("an unreadable event file leaves no before (a full run)", () => {
    const eventPath = path.join(tmp, "broken.json");
    writeFileSync(eventPath, "{");
    assert.equal(inputFrom([], { GITHUB_EVENT_PATH: eventPath }).before, undefined);
    assert.equal(inputFrom([], { GITHUB_EVENT_PATH: eventPath }).mergeGroupBase, undefined);
  });

  test("the merge group's base: flag, then MERGE_GROUP_BASE, then the event file", () => {
    const eventPath = path.join(tmp, "merge-group.json");
    writeFileSync(eventPath, JSON.stringify({ merge_group: { base_sha: "q0", head_sha: "q1" } }));
    const env = { GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventPath };
    assert.equal(inputFrom([], env).mergeGroupBase, "q0");
    assert.equal(inputFrom([], { ...env, MERGE_GROUP_BASE: "e0" }).mergeGroupBase, "e0");
    const flag = ["--merge-group-base", "f0"];
    assert.equal(inputFrom(flag, { ...env, MERGE_GROUP_BASE: "e0" }).mergeGroupBase, "f0");
    // An empty variable (ci.yml sets it from an expression that is empty off merge_group).
    assert.equal(inputFrom([], { ...env, MERGE_GROUP_BASE: "" }).mergeGroupBase, "q0");
  });

  test("the light PR tier is on only with --light-pr or CI_MERGE_QUEUE=1", () => {
    assert.equal(inputFrom([], {}).lightPr, false);
    for (const v of ["", "0", "true", "yes", " 1"])
      assert.equal(inputFrom([], { CI_MERGE_QUEUE: v }).lightPr, false, JSON.stringify(v));
    assert.equal(inputFrom([], { CI_MERGE_QUEUE: "1" }).lightPr, true);
    assert.equal(inputFrom(["--light-pr"], {}).lightPr, true);
  });

  test("audit is an output and in the summary", () => {
    const s = scope({ event: "workflow_dispatch" }, {});
    assert.match(outputLines(s), /^audit=true$/m);
    assert.match(summary(s), /audit: yes/);
    const pr = run(["apps/web/src/a.ts"]);
    assert.match(outputLines({ ...pr, audit: false }), /^audit=false$/m);
  });

  test("GITHUB_OUTPUT lines are one line each, arrays as JSON", () => {
    const lines = outputLines(run(["apps/web/src/a.ts"]))
      .trimEnd()
      .split("\n");
    const out = Object.fromEntries(
      lines.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    assert.equal(out.mode, "affected");
    assert.deepEqual(JSON.parse(out.packages), ["@polvo/web"]);
    assert.equal(out.typecheck, "--filter=...@polvo/web");
    assert.deepEqual(
      JSON.parse(out.groups).map((g) => g.name),
      ["frontend 1/2", "frontend 2/2"],
    );
    assert.equal(out.macos, "false");
    assert.equal(out.image, "false");
    assert.equal(outputLines(run(["deploy/workspace/Dockerfile"])).includes("image=true\n"), true);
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
    git("init", "-q", "-b", "v0.5.0");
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

  test("a push to a version branch compares with the commit before it", () => {
    const { dir, commit } = gitRepo();
    const before = commit({ "apps/web/src/a.ts": "1", "docs/a.md": "x" }, "one");
    commit({ "apps/web/src/a.ts": "2" }, "two");
    const r = { ...repo(dir), packages: () => WORKSPACE };
    const s = scope({ event: "push", ref: "refs/heads/v0.5.0", before }, r);
    assert.equal(s.mode, "affected");
    assert.equal(s.base, before);
    assert.deepEqual(s.packages, ["@polvo/web"]);
  });

  test("a docs-only push skips; a renamed file counts at both paths", () => {
    const { dir, git, commit } = gitRepo();
    const before = commit({ "docs/a.md": "x", "apps/web/src/a.ts": "1" }, "one");
    commit({ "docs/a.md": "y", "README.md": "z" }, "docs");
    assert.equal(scope({ event: "push", ref: "refs/heads/v0.5.0", before }, repo(dir)).mode, "skip");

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
    const s = scope({ event: "push", ref: "refs/heads/v0.5.0", before: gone }, repo(dir));
    assert.equal(s.mode, "full");
    assert.match(s.reasons[0], /not an ancestor/);
  });

  test("a before the clone does not have: full", () => {
    const { dir, commit } = gitRepo();
    commit({ "apps/web/src/a.ts": "1" }, "one");
    const s = scope({ event: "push", ref: "refs/heads/v0.5.0", before: "1".repeat(40) }, repo(dir));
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
        GITHUB_REF: "refs/heads/v0.5.0",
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
        GITHUB_REF: "refs/heads/v0.5.0",
        GITHUB_OUTPUT: out,
      },
    });
    const s = JSON.parse(withBefore);
    assert.equal(s.mode, "full");
    assert.match(s.reasons.at(-1), /turbo is not installed/);
    assert.match(readFileSync(out, "utf8"), /^mode=full$/m);
  });
});
