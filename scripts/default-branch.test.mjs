// node --test scripts/default-branch.test.mjs
// The repository's default branch (default-branch.mjs): the current version branch, which local
// checks compare with and pull requests go into. POLVO_BASE_BRANCH first, then the remote's HEAD
// as ls-remote says it, then the local origin/HEAD (may be stale), else an error asking for --base.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { GIT_TIMEOUT_MS, defaultBranch, gitIn } from "./default-branch.mjs";

const LS_REMOTE = "ref: refs/heads/v0.5.0\tHEAD\n3f2a9c1b7d04aaaaaaaaaaaaaaaaaaaaaaaaaaaa\tHEAD\n";

/** A git stand-in: each `git <args>` answers from `answers` by its first two words, or throws. */
function fakeGit(answers) {
  const calls = [];
  const git = (...args) => {
    calls.push(args.join(" "));
    const key = args.slice(0, 2).join(" ");
    const a = answers[key];
    if (a === undefined || a instanceof Error) throw a ?? new Error(`fatal: ${key}`);
    return a;
  };
  return { git, calls };
}

describe("defaultBranch", () => {
  test("POLVO_BASE_BRANCH wins, and git is not asked", () => {
    const { git, calls } = fakeGit({});
    assert.equal(defaultBranch({ git, env: { POLVO_BASE_BRANCH: "v0.6.0" } }), "v0.6.0");
    assert.deepEqual(calls, []);
  });

  test("POLVO_BASE_BRANCH that is not a branch name: refused, not passed to git", () => {
    const { git } = fakeGit({ "ls-remote --symref": LS_REMOTE });
    for (const bad of ["--upload-pack=x", "a..b", "a b", "v0.5.0\n", "-x"]) {
      assert.throws(
        () => defaultBranch({ git, env: { POLVO_BASE_BRANCH: bad } }),
        /POLVO_BASE_BRANCH .* is not a branch name/,
        bad,
      );
    }
  });

  test("an empty POLVO_BASE_BRANCH counts as unset", () => {
    const { git } = fakeGit({ "ls-remote --symref": LS_REMOTE });
    assert.equal(defaultBranch({ git, env: { POLVO_BASE_BRANCH: "" } }), "v0.5.0");
  });

  test("the remote's HEAD, as ls-remote says it (authoritative)", () => {
    const { git, calls } = fakeGit({
      "ls-remote --symref": LS_REMOTE,
      "symbolic-ref --quiet": "refs/remotes/origin/dev\n",
    });
    assert.equal(defaultBranch({ git, env: {} }), "v0.5.0");
    assert.deepEqual(calls, ["ls-remote --symref origin HEAD"]);
  });

  test("ls-remote failing (offline): the local origin/HEAD, even when stale", () => {
    const { git } = fakeGit({
      "ls-remote --symref": new Error("fatal: unable to access"),
      "symbolic-ref --quiet": "refs/remotes/origin/v0.5.0\n",
    });
    assert.equal(defaultBranch({ git, env: {} }), "v0.5.0");
  });

  test("ls-remote answering without a symref: the local origin/HEAD", () => {
    const { git } = fakeGit({
      "ls-remote --symref": "3f2a9c1b7d04aaaaaaaaaaaaaaaaaaaaaaaaaaaa\tHEAD\n",
      "symbolic-ref --quiet": "refs/remotes/origin/v0.5.0\n",
    });
    assert.equal(defaultBranch({ git, env: {} }), "v0.5.0");
  });

  test("a name from git that is not a branch name: skipped, the next source asked", () => {
    const { git } = fakeGit({
      "ls-remote --symref": "ref: refs/heads/-x\tHEAD\n",
      "symbolic-ref --quiet": "refs/remotes/origin/v0.5.0\n",
    });
    assert.equal(defaultBranch({ git, env: {} }), "v0.5.0");
  });

  test("nothing known: an error that says to pass --base", () => {
    const { git } = fakeGit({});
    assert.throws(
      () => defaultBranch({ git, env: {} }),
      /cannot tell the default branch; pass --base/,
    );
  });

  test("another remote", () => {
    const { git, calls } = fakeGit({ "ls-remote --symref": LS_REMOTE });
    assert.equal(defaultBranch({ git, env: {}, remote: "upstream" }), "v0.5.0");
    assert.deepEqual(calls, ["ls-remote --symref upstream HEAD"]);
  });
});

describe("in a repository", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "default-branch-"));
  after(() => rmSync(tmp, { recursive: true, force: true }));
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  test("a clone follows the remote's default; a stale origin/HEAD loses to ls-remote", () => {
    const origin = path.join(tmp, "origin");
    run(tmp, "init", "-q", "-b", "main", origin);
    run(origin, "config", "user.email", "ci@example.invalid");
    run(origin, "config", "user.name", "ci");
    run(origin, "config", "commit.gpgsign", "false");
    writeFileSync(path.join(origin, "a.txt"), "1");
    run(origin, "add", "-A");
    run(origin, "commit", "-q", "-m", "one");
    run(origin, "branch", "v0.5.0");
    run(origin, "symbolic-ref", "HEAD", "refs/heads/v0.5.0");
    const clone = path.join(tmp, "clone");
    run(tmp, "clone", "-q", origin, clone);
    assert.equal(defaultBranch({ git: gitIn(clone), env: {} }), "v0.5.0");

    // The next cycle: the remote's default moves, the clone's origin/HEAD does not.
    run(origin, "branch", "v0.6.0");
    run(origin, "symbolic-ref", "HEAD", "refs/heads/v0.6.0");
    const stale = run(clone, "symbolic-ref", "refs/remotes/origin/HEAD");
    assert.equal(stale, "refs/remotes/origin/v0.5.0");
    assert.equal(defaultBranch({ git: gitIn(clone), env: {} }), "v0.6.0");
  });

  test("a remote that does not answer: ls-remote gives up, the local origin/HEAD answers", () => {
    assert.equal(GIT_TIMEOUT_MS, 15_000);
    const clone = path.join(tmp, "clone");
    const slow = path.join(tmp, "slow");
    run(tmp, "clone", "-q", "--no-local", clone, slow);
    const stall = "sleep 20 </dev/null >/dev/null 2>&1; git-upload-pack";
    run(slow, "config", "remote.origin.uploadpack", stall);
    const started = Date.now();
    // The clone it was made from had v0.5.0 checked out: that is its origin/HEAD.
    assert.equal(defaultBranch({ git: gitIn(slow, { timeout: 500 }), env: {} }), "v0.5.0");
    assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
  });

  test("the CLI prints the branch", () => {
    const clone = path.join(tmp, "clone");
    const script = path.join(import.meta.dirname, "default-branch.mjs");
    const out = execFileSync(process.execPath, [script], {
      cwd: clone,
      encoding: "utf8",
      env: { ...process.env, POLVO_BASE_BRANCH: "" },
    });
    assert.equal(out, "v0.6.0\n");
  });

  test("the CLI fails with the reason where nothing is known", () => {
    const lone = path.join(tmp, "lone");
    run(tmp, "init", "-q", lone);
    const script = path.join(import.meta.dirname, "default-branch.mjs");
    assert.throws(
      () =>
        execFileSync(process.execPath, [script], {
          cwd: lone,
          encoding: "utf8",
          stdio: "pipe",
          env: { ...process.env, POLVO_BASE_BRANCH: "" },
        }),
      (err) => err.status === 1 && /cannot tell the default branch; pass --base/.test(err.stderr),
    );
  });
});
