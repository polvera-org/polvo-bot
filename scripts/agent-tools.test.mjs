// The agent's computer tools in deploy/agent/ (agent's computer design 4.2, 6): git's credential
// helper against a fake broker on loopback, the gh shim with a fake real gh, the pre-push hook
// against a local bare remote, the agent-browser shim with a fake real agent-browser, and the
// browser fallback installer against a stub download mirror on loopback. The scripts are copied
// into a temp root with their /opt/polvo/agent line pointed there. Needs bash, curl and git (the
// installer tests, Linux only, also tar and zip); no Docker, no network beyond loopback.
//
//   node --test scripts/agent-tools.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "deploy/agent");
const TMP = mkdtempSync(path.join(tmpdir(), "polvo-agent-tools-"));
const AGENT = path.join(TMP, "agent");
const HELPER = path.join(AGENT, "libexec/git-credential-polvo");
const SHIM = path.join(AGENT, "bin/gh");
const BROWSER = path.join(AGENT, "bin/agent-browser");
const TOKEN = "ab".repeat(32);
const SECRET = "ghs_fakeSecretForTests000000000000000000";
const TOKEN_FILE = path.join(TMP, "broker-token");

for (const f of ["libexec/git-credential-polvo", "libexec/gh-forward.mjs", "bin/gh", "hooks/pre-push", "bin/agent-browser"]) {
  const text = readFileSync(path.join(SRC, f), "utf8");
  // The helper needs no path; the shim and the hook name their root on one line.
  if (!f.startsWith("libexec/")) assert.match(text, /^AGENT=\/opt\/polvo\/agent$/m, f);
  mkdirSync(path.dirname(path.join(AGENT, f)), { recursive: true });
  writeFileSync(path.join(AGENT, f), text.replace(/^AGENT=.*$/m, `AGENT=${AGENT}`));
  chmodSync(path.join(AGENT, f), 0o755);
}
// The fake real gh: prints its args and whether it got the lent token, and what else it got.
writeFileSync(
  path.join(AGENT, "libexec/gh"),
  "#!/bin/bash\nprintf 'args=%s\\n' \"$*\"\n[[ $GH_TOKEN == " +
    SECRET +
    " ]] && echo token=lent\necho prompt=$GH_PROMPT_DISABLED\n",
);
chmodSync(path.join(AGENT, "libexec/gh"), 0o755);
writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 });

// ── The fake broker ─────────────────────────────────────────────────────────────────────────
let requests = [];
let reply = { status: 200 };
let url = "";
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    requests.push({ method: req.method, path: req.url, headers: req.headers, body });
    const ok = req.headers.authorization === `Bearer ${TOKEN}`;
    const status = ok ? reply.status : 401;
    if (req.url === "/broker/gh") {
      if (status !== 200) {
        res.writeHead(status, { "content-type": "text/plain" });
        res.end("error=no\n");
        return;
      }
      let args = [];
      try {
        args = JSON.parse(body).args;
      } catch {
        args = [];
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, stdout: `args=${args.join(" ")}\n`, stderr: "" }));
      return;
    }
    res.writeHead(status, { "content-type": "text/plain" });
    res.end(status === 200 ? "ok\n" : "error=no\n");
  });
});
before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(TMP, { recursive: true, force: true });
});

const baseEnv = () => ({
  PATH: process.env.PATH,
  HOME: TMP,
  POLVO_BROKER_URL: url,
  POLVO_BROKER_TOKEN_FILE: TOKEN_FILE,
  // The broker is never reached through a proxy, even with one set.
  HTTP_PROXY: "http://127.0.0.1:9",
  http_proxy: "http://127.0.0.1:9",
});

/** Async: the fake broker answers in this process, so spawnSync would deadlock. */
function run(cmd, args, { env = baseEnv(), input = "", cwd = TMP } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    // A command that cannot start (not on PATH): a failed result naming it, not a crash.
    child.on("error", (e) =>
      resolve({ code: null, stdout, stderr: `${stderr}spawn ${cmd}: ${e.message}\n` }),
    );
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // A script that exits without reading its input (a refusal) closes the pipe: not an error.
    // Nor is a pipe to a command that never started: its "error" above is the result.
    child.stdin.on("error", (e) => {
      if (e.code !== "EPIPE" && child.pid !== undefined) throw e;
    });
    child.stdin.end(input);
  });
}

// ── git-credential-polvo ────────────────────────────────────────────────────────────────────

test("helper get: github.com prints nothing and does not call the broker", async () => {
  requests = [];
  const r = await run(HELPER, ["get"], { input: "protocol=https\nhost=github.com\npath=o/r.git\n\n" });
  assert.deepEqual([r.code, r.stdout, r.stderr, requests.length], [0, "", "", 0]);
  assert.ok(!r.stdout.includes(SECRET));
});

/** git's own credential request for `target`, answered by the helper as the run configures it. */
function gitFill(target, env = baseEnv()) {
  return run(
    "git",
    ["-c", "credential.helper=", "-c", `credential.helper=${HELPER}`, "-c", "credential.useHttpPath=true", "credential", "fill"],
    { env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "/bin/false" }, input: `url=${target}\n\n` },
  );
}

test("helper get: git's request for the broker's git proxy gets the broker token, never a GitHub token (#573)", async () => {
  requests = [];
  const r = await gitFill(`${url}/git/github.com/o/r.git`);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^username=x-polvo-broker$/m);
  assert.match(r.stdout, new RegExp(`^password=${TOKEN}$`, "m"));
  assert.ok(!r.stdout.includes(SECRET));
  assert.equal(requests.length, 0);
});

test("helper get: another loopback port or github.com gets nothing", async () => {
  for (const target of ["http://127.0.0.1:9/git/github.com/o/r.git", "https://github.com/o/r.git"]) {
    const r = await gitFill(target);
    assert.notEqual(r.code, 0, target);
    assert.ok(!r.stdout.includes(TOKEN), target);
  }
});

test("helper get: a refusal or a dead broker prints nothing and exits 0", async () => {
  for (const status of [400, 403, 429, 503]) {
    reply = { status };
    const r = await run(HELPER, ["get"], { input: "protocol=https\nhost=github.com\n\n" });
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], `status ${status}`);
  }
  reply = { status: 200 };
  const dead = { ...baseEnv(), POLVO_BROKER_URL: "http://127.0.0.1:9" };
  const r = await run(HELPER, ["get"], { env: dead, input: "host=github.com\n\n" });
  assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
});

test("helper: no env, no token file, a bad token or a non-loopback URL sends nothing", async () => {
  const bad = path.join(TMP, "bad-token");
  writeFileSync(bad, "not-a-token");
  const cases = [
    { POLVO_BROKER_URL: "" },
    { POLVO_BROKER_TOKEN_FILE: "" },
    { POLVO_BROKER_TOKEN_FILE: path.join(TMP, "missing") },
    { POLVO_BROKER_TOKEN_FILE: bad },
    { POLVO_BROKER_URL: "http://example.com" },
    { POLVO_BROKER_URL: "https://127.0.0.1:1" },
  ];
  for (const c of cases) {
    requests = [];
    const r = await run(HELPER, ["get"], {
      env: { ...baseEnv(), ...c },
      input: "host=github.com\n\n",
    });
    assert.deepEqual(
      [r.code, r.stdout, r.stderr, requests.length],
      [0, "", "", 0],
      JSON.stringify(c),
    );
  }
});

test("helper store and erase do nothing", async () => {
  requests = [];
  for (const op of ["store", "erase", ""]) {
    const r = await run(HELPER, op ? [op] : [], {
      input: `protocol=https\nhost=github.com\nusername=x\npassword=${SECRET}\n\n`,
    });
    assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""]);
  }
  assert.equal(requests.length, 0);
});

test("helper: a request over 4 KiB is not sent", async () => {
  requests = [];
  const r = await run(HELPER, ["get"], { input: `host=github.com\nx=${"a".repeat(5000)}\n\n` });
  assert.deepEqual([r.code, r.stdout, requests.length], [0, "", 0]);
});

// ── gh shim ─────────────────────────────────────────────────────────────────────────────────

test("gh shim: posts the command to the broker and prints the answer, never a token", async () => {
  requests = [];
  reply = { status: 200 };
  const env = baseEnv();
  const r = await run(SHIM, ["pr", "create", "--title", "a b"], { env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "args=pr create --title a b\n");
  assert.ok(!r.stdout.includes(SECRET));
  assert.ok(!r.stderr.includes(TOKEN));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/broker/gh");
  assert.deepEqual(JSON.parse(requests[0].body).args, ["pr", "create", "--title", "a b"]);
  assert.ok(!("GH_TOKEN" in env));
});

test("gh shim: project board reads and writes get the space's credential (no repository named)", async () => {
  // The work loop reads and moves board items with gh project (docs/github.md). They name no
  // repository, so the shim asks for the space's default credential, as for any gh command.
  for (const cmd of [
    "project item-list 1 --owner o --format json --limit 200",
    "project field-list 1 --owner o --format json",
    "project item-edit --id I --project-id P --field-id F --single-select-option-id S",
    "project item-add 1 --owner o --url https://github.com/o/r/issues/1",
  ]) {
    requests = [];
    reply = { status: 200 };
    const r = await run(SHIM, cmd.split(" "));
    assert.equal(r.code, 0, `${cmd}: ${r.stderr}`);
    assert.equal(r.stdout, `args=${cmd}\n`, cmd);
    assert.ok(!r.stdout.includes(SECRET), cmd);
    assert.equal(requests.length, 1, cmd);
    assert.equal(requests[0].path, "/broker/gh", cmd);
  }
});

test("gh shim: a broker refusal is the broker's text, and the token is not in it", async () => {
  reply = { status: 403 };
  const r = await run(SHIM, ["pr", "list"]);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /error=no/);
  assert.ok(!r.stderr.includes(TOKEN));
  assert.ok(!r.stderr.includes(SECRET));
  reply = { status: 200 };
});

test("gh shim: forwards every command, including ones the host may refuse", async () => {
  for (const cmd of ["pr merge 3", "auth token", "pr view 3", "repo view"]) {
    requests = [];
    reply = { status: 200 };
    const r = await run(SHIM, cmd.split(" "));
    assert.equal(r.code, 0, `${cmd}: ${r.stderr}`);
    assert.equal(r.stdout, `args=${cmd}\n`, cmd);
    assert.equal(requests.length, 1, cmd);
    assert.equal(requests[0].path, "/broker/gh", cmd);
    assert.ok(!r.stdout.includes(SECRET), cmd);
  }
});

test("gh shim: a file named in the command is read here and sent as text, never as a path", async () => {
  const notes = path.join(TMP, "notes.md");
  writeFileSync(notes, "line one\nline two\n");
  const cases = [
    [["issue", "create", "--title", "t", "--body-file", notes], ["issue", "create", "--title", "t", "--body=line one\nline two\n"], ""],
    [["pr", "comment", "3", "-F", notes], ["pr", "comment", "3", "--body=line one\nline two\n"], ""],
    [["api", "repos/o/r/issues", "-F", `body=@${notes}`], ["api", "repos/o/r/issues", "--raw-field=body=line one\nline two\n"], ""],
    [["api", "graphql", "--input", notes], ["api", "graphql", "--input", "-"], "line one\nline two\n"],
  ];
  for (const [given, sent, stdin] of cases) {
    requests = [];
    reply = { status: 200 };
    const r = await run(SHIM, given);
    assert.equal(r.code, 0, `${given.join(" ")}: ${r.stderr}`);
    const body = JSON.parse(requests[0].body);
    assert.deepEqual(body.args, sent, given.join(" "));
    assert.equal(body.stdin, stdin, given.join(" "));
    assert.ok(!requests[0].body.includes(notes), given.join(" "));
  }
  const missing = await run(SHIM, ["issue", "create", "--body-file", path.join(TMP, "nope.md")]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /could not read/);
});

test("gh shim: sends the checkout's GitHub repository and branch", async () => {
  const repo = path.join(TMP, "checkout");
  mkdirSync(path.join(repo, ".git"), { recursive: true });
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, ".git/HEAD"), "ref: refs/heads/polvo/feature\n");
  writeFileSync(path.join(repo, ".git/config"), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/Polvera/Polvo.git\n');
  requests = [];
  const r = await run(SHIM, ["pr", "view"], { cwd: path.join(repo, "src") });
  assert.equal(r.code, 0, r.stderr);
  const body = JSON.parse(requests[0].body);
  assert.equal(body.repo, "Polvera/Polvo");
  assert.equal(body.branch, "polvo/feature");
});

test("gh shim: does not wait on stdin a command did not ask for", async () => {
  requests = [];
  const child = spawn(SHIM, ["pr", "list"], { env: baseEnv(), cwd: TMP });
  let stdout = "";
  child.stdout.on("data", (c) => (stdout += c));
  // stdin stays open, as some harnesses leave it.
  const code = await new Promise((resolve) => child.on("close", resolve));
  child.stdin.destroy();
  assert.equal(code, 0);
  assert.equal(stdout, "args=pr list\n");
});

test("pre-push: with a broker, a protected branch follows the broker, and a dead broker fails closed", async () => {
  requests = [];
  reply = { status: 200 };
  const hook = path.join(AGENT, "hooks/pre-push");
  const line = `${"a".repeat(40)} ${"b".repeat(40)} refs/heads/main ${"0".repeat(40)}\n`;
  const allowed = await run(hook, ["origin", "http://127.0.0.1/unused"], {
    env: baseEnv(),
    input: line,
  });
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.equal(requests.at(-1).path, "/broker/push-check");
  assert.ok(!allowed.stderr.includes(SECRET));
  assert.ok(!allowed.stderr.includes(TOKEN));
  requests = [];
  reply = { status: 403 };
  const refused = await run(hook, ["origin", "http://127.0.0.1/unused"], {
    env: baseEnv(),
    input: line,
  });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /error=no|no/);
  assert.ok(!refused.stderr.includes(TOKEN));
  reply = { status: 200 };
  const dead = await run(hook, ["origin", "http://127.0.0.1/unused"], {
    env: { ...baseEnv(), POLVO_BROKER_URL: "http://127.0.0.1:9" },
    input: line,
  });
  assert.equal(dead.code, 1);
  assert.match(dead.stderr, /could not check this push/);
});

// ── pre-push hook ───────────────────────────────────────────────────────────────────────────

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv() });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function gitEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: TMP,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: path.join(AGENT, "hooks"),
    ...extra,
  };
}

function repoWithRemote(name, defaultBranch) {
  const dir = path.join(TMP, name);
  const bare = `${dir}.git`;
  spawnSync("git", ["init", "-q", "--bare", "-b", defaultBranch, bare], { env: gitEnv() });
  spawnSync("git", ["init", "-q", "-b", defaultBranch, dir], { env: gitEnv() });
  git(dir, "commit", "-q", "--allow-empty", "-m", "one");
  git(dir, "remote", "add", "origin", bare);
  git(dir, "push", "-q", "--no-verify", "origin", `HEAD:refs/heads/${defaultBranch}`);
  git(dir, "fetch", "-q", "origin");
  git(dir, "remote", "set-head", "origin", defaultBranch);
  git(dir, "commit", "-q", "--allow-empty", "-m", "two");
  return dir;
}

function push(dir, ref, extra = {}) {
  return spawnSync("git", ["push", "origin", ref], {
    cwd: dir,
    encoding: "utf8",
    env: gitEnv(extra),
  });
}

test("pre-push: refuses main, master, dev, develop, development, the default, base and configured branches", () => {
  const dir = repoWithRemote("hook-a", "trunk");
  const listed = { POLVO_PROTECTED_BRANCHES: "release, staging" };
  for (const [ref, branch, extra] of [
    ["HEAD:main", "main", {}],
    ["HEAD:master", "master", {}],
    ["HEAD:dev", "dev", {}],
    ["HEAD:develop", "develop", {}],
    ["HEAD:development", "development", {}],
    ["HEAD:trunk", "trunk", {}],
    ["HEAD:next", "next", { POLVO_BASE_BRANCH: "next" }],
    ["HEAD:release", "release", listed],
    ["HEAD:staging", "staging", listed],
    ["HEAD:staging", "staging", { POLVO_PROTECTED_BRANCHES: "release\nstaging" }],
    ["HEAD:staging", "staging", { POLVO_PROTECTED_BRANCHES: "release,\n  staging\n" }],
    ["HEAD:dev", "dev", { POLVO_PROTECTED_BRANCHES: "release" }],
    [":trunk", "trunk", {}],
  ]) {
    const r = push(dir, ref, extra);
    assert.notEqual(r.status, 0, ref);
    assert.match(
      r.stderr,
      new RegExp(`polvo: you tried to update '${branch}'\\. Agents do not push to it\\.`),
      ref,
    );
    assert.match(r.stderr, /gh pr create --base /, ref);
    assert.match(r.stderr, /Rules: .*\/README\.md/, ref);
  }
});

test("pre-push: lets an own branch, and a branch named like a protected one elsewhere, through", () => {
  const dir = repoWithRemote("hook-b", "main");
  for (const ref of ["HEAD:polvo/x", "HEAD:feature/main", "HEAD:polvo/dev", "HEAD:release"]) {
    const r = push(dir, ref);
    assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
    assert.ok(!r.stderr.includes("polvo:"), ref);
  }
});

test("pre-push: refuses a plain push from a branch that tracks origin/dev", () => {
  const dir = repoWithRemote("hook-dev", "main");
  git(dir, "push", "-q", "--no-verify", "origin", "HEAD:refs/heads/dev");
  git(dir, "fetch", "-q", "origin");
  git(dir, "checkout", "-q", "-b", "agent/x", "--track", "origin/dev");
  git(dir, "commit", "-q", "--allow-empty", "-m", "three");
  const before = git(dir, "rev-parse", "origin/dev");
  const r = spawnSync("git", ["push"], {
    cwd: dir,
    encoding: "utf8",
    env: gitEnv({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_1: "push.default",
      GIT_CONFIG_VALUE_1: "upstream",
    }),
  });
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /polvo: you tried to update 'dev'\. Agents do not push to it\./);
  assert.equal(git(`${dir}.git`, "rev-parse", "refs/heads/dev"), before);
});

test("pre-push: refuses deleting or rewriting a branch polvo did not make, not its own", () => {
  const dir = repoWithRemote("hook-c", "main");
  for (const ref of ["HEAD:feature/x", "HEAD:polvo/x"]) {
    const r = push(dir, ref);
    assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
  }
  git(dir, "commit", "-q", "--amend", "--allow-empty", "-m", "two, amended");
  for (const [ref, ok] of [
    ["+HEAD:feature/x", false],
    [":feature/x", false],
    ["+HEAD:polvo/x", true],
    [":polvo/x", true],
  ]) {
    const r = push(dir, ref);
    if (ok) assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
    else {
      assert.notEqual(r.status, 0, ref);
      assert.match(r.stderr, /polvo: 'feature\/x' is not a branch polvo made/, ref);
      assert.match(r.stderr, /Rules: .*\/README\.md/, ref);
    }
  }
});

// A child started for a pull request (#530): its branch, its own, and no other.
function prChild(name) {
  const dir = repoWithRemote(name, "main");
  git(dir, "push", "-q", "--no-verify", "origin", "HEAD:refs/heads/polvo/pr-fix");
  git(dir, "fetch", "-q", "origin");
  git(dir, "commit", "-q", "--allow-empty", "-m", "three");
  const env = {
    POLVO_PR_NUMBER: "7",
    POLVO_PR_BRANCH: "polvo/pr-fix",
    POLVO_OWN_BRANCHES: "agent/me polvo/me",
  };
  const remote = (b) =>
    spawnSync("git", ["rev-parse", "-q", "--verify", `refs/heads/${b}`], {
      cwd: `${dir}.git`,
      encoding: "utf8",
      env: gitEnv(),
    }).stdout.trim();
  return { dir, env, remote };
}

test("pre-push: a child started for a pull request pushes fast-forward commits to its branch and its own", () => {
  const { dir, env, remote } = prChild("hook-pr-a");
  const tip = git(dir, "rev-parse", "HEAD");
  for (const ref of ["HEAD:polvo/pr-fix", "HEAD:polvo/me", "HEAD:agent/me"]) {
    const r = push(dir, ref, env);
    assert.equal(r.status, 0, `${ref}: ${r.stderr}`);
  }
  assert.equal(remote("polvo/pr-fix"), tip);
});

test("pre-push: that child is refused any other branch, naming the rule", () => {
  const { dir, env, remote } = prChild("hook-pr-b");
  for (const ref of ["HEAD:polvo/other", "HEAD:agent/other", "HEAD:feature/x", "HEAD:release"]) {
    const r = push(dir, ref, env);
    assert.notEqual(r.status, 0, ref);
    assert.match(r.stderr, /pull request #7.*only to its branch \(polvo\/pr-fix\) and your own.*\(other branch rule\)/, ref);
    assert.equal(remote(ref.split(":")[1]), "", ref);
  }
  // The base branch and tags stay refused as for everyone.
  assert.match(push(dir, "HEAD:main", { ...env, POLVO_BASE_BRANCH: "main" }).stderr, /you tried to update 'main'/);
});

test("pre-push: that child may not force-push, rewrite or delete the pull request's branch", () => {
  const { dir, env, remote } = prChild("hook-pr-c");
  assert.equal(push(dir, "HEAD:polvo/pr-fix", env).status, 0);
  const before = remote("polvo/pr-fix");
  git(dir, "commit", "-q", "--amend", "--allow-empty", "-m", "three, amended");
  // (A plain push of a rewrite never reaches the hook: git itself rejects it.)
  assert.notEqual(push(dir, "HEAD:polvo/pr-fix", env).status, 0);
  for (const ref of ["+HEAD:polvo/pr-fix", ":polvo/pr-fix"]) {
    const r = push(dir, ref, env);
    assert.notEqual(r.status, 0, ref);
    assert.match(r.stderr, /\(no force push rule\)/, ref);
  }
  // A head the child has not fetched is no fast-forward either: fetch and rebase first.
  const other = spawnSync("git", ["clone", "-q", `${dir}.git`, `${dir}-b`], { env: gitEnv() });
  assert.equal(other.status, 0, other.stderr);
  git(`${dir}-b`, "checkout", "-q", "-b", "w", "origin/polvo/pr-fix");
  git(`${dir}-b`, "commit", "-q", "--allow-empty", "-m", "someone else");
  git(`${dir}-b`, "push", "-q", "--no-verify", "origin", "HEAD:refs/heads/polvo/pr-fix");
  const ahead = remote("polvo/pr-fix");
  assert.notEqual(ahead, before);
  git(dir, "reset", "-q", "--hard", before);
  git(dir, "commit", "-q", "--allow-empty", "-m", "four");
  const r = push(dir, "HEAD:polvo/pr-fix", env);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /git rebase origin\/polvo\/pr-fix.*Never force-push/);
  assert.equal(remote("polvo/pr-fix"), ahead);
});

test("pre-push: a merge commit on the pull request's branch is refused: rebase instead", () => {
  const { dir, env, remote } = prChild("hook-pr-d");
  const before = remote("polvo/pr-fix");
  git(dir, "checkout", "-q", "-b", "side", "HEAD~1");
  git(dir, "commit", "-q", "--allow-empty", "-m", "side");
  git(dir, "checkout", "-q", "-");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge side", "side");
  const r = push(dir, "HEAD:polvo/pr-fix", env);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /merge commit \(no merge commit rule\)\. Rebase instead/);
  assert.equal(remote("polvo/pr-fix"), before);
  // Rebased, the same work goes through.
  git(dir, "reset", "-q", "--hard", "HEAD^");
  git(dir, "rebase", "-q", "side");
  assert.equal(push(dir, "HEAD:polvo/pr-fix", env).status, 0);
});

test("pre-push: a closed pull request's branch, or one that is not polvo/*, is closed to that child", () => {
  const { dir, env, remote } = prChild("hook-pr-e");
  const before = remote("polvo/pr-fix");
  const closed = "pull request #7 is closed, so its branch is not open to you (closed pull request rule).";
  const r = push(dir, "HEAD:polvo/pr-fix", { ...env, POLVO_PR_REFUSED: closed });
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(`polvo: ${closed}`), r.stderr);
  assert.equal(remote("polvo/pr-fix"), before);
  // The hook checks the name too, whatever the env says.
  git(dir, "push", "-q", "--no-verify", "origin", "HEAD~1:refs/heads/feature/pr");
  const n = push(dir, "HEAD:feature/pr", { ...env, POLVO_PR_BRANCH: "feature/pr" });
  assert.notEqual(n.status, 0);
  assert.match(n.stderr, /not a polvo\/\* branch.*\(polvo\/\* rule\)/);
});

test("pre-push: a run with no pull request keeps the old rules", () => {
  const dir = repoWithRemote("hook-pr-f", "main");
  assert.equal(push(dir, "HEAD:polvo/anything").status, 0);
});

test("pre-push: refuses a push that changes .github/workflows/", () => {
  const dir = repoWithRemote("hook-d", "main");
  mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(path.join(dir, ".github/workflows/ci.yml"), "on: push\n");
  git(dir, "add", ".github/workflows/ci.yml");
  git(dir, "commit", "-q", "-m", "ci");
  const r = push(dir, "HEAD:polvo/ci");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /polvo: this push changes workflow files \(\.github\/workflows\/ci\.yml\)/);
  assert.match(r.stderr, /gh issue create --label needs-human/);
  // Already on the remote (pushed past the hook): a later push of other files goes through.
  git(dir, "push", "-q", "--no-verify", "origin", "HEAD:polvo/ci");
  git(dir, "commit", "-q", "--allow-empty", "-m", "three");
  const later = push(dir, "HEAD:polvo/ci");
  assert.equal(later.status, 0, later.stderr);
});

test("pre-push: refuses a push that adds a secret-looking file, not a look-alike", () => {
  const dir = repoWithRemote("hook-f", "main");
  for (const f of [".env", "config/.env.local", "certs/server.pem", "deploy/tls.key", ".ssh/id_rsa", ".netrc"]) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), "x\n");
    git(dir, "add", "-f", f);
    git(dir, "commit", "-q", "-m", `add ${f}`);
    const r = push(dir, "HEAD:polvo/secret");
    assert.notEqual(r.status, 0, f);
    assert.match(
      r.stderr,
      new RegExp(`polvo: this push adds ${f.replaceAll(".", "\\.")}, which looks like a secret\\. Remove it from the commit \\(git rm --cached\\)`),
      f,
    );
    git(dir, "rm", "-q", "--cached", f);
    git(dir, "commit", "-q", "--amend", "--allow-empty", "-m", "dropped");
  }
  // Names that only contain the words: not refused.
  for (const f of ["keys.md", "environment.ts"]) writeFileSync(path.join(dir, f), "x\n");
  git(dir, "add", "keys.md", "environment.ts");
  git(dir, "commit", "-q", "-m", "look-alikes");
  const ok = push(dir, "HEAD:polvo/secret");
  assert.equal(ok.status, 0, ok.stderr);
});

test("pre-push: refuses tags", () => {
  const dir = repoWithRemote("hook-e", "main");
  git(dir, "tag", "v1");
  const r = push(dir, "refs/tags/v1");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /polvo: agents do not push tags\. Ask the owner\./);
});

// ── agent-browser shim ──────────────────────────────────────────────────────────────────────

// A fake agent-browser: prints what it was started with, one value per line.
const FAKE_AGENT_BROWSER = `#!/bin/bash
if [[ \${1:-} == --version ]]; then echo "agent-browser 0.45.0"; exit 0; fi
printf 'exe=%s\\n' "\${AGENT_BROWSER_EXECUTABLE_PATH-<unset>}"
printf 'sock=%s\\n' "\${AGENT_BROWSER_SOCKET_DIR-<unset>}"
printf 'nocheck=%s\\n' "\${AGENT_BROWSER_NO_VERSION_CHECK-<unset>}"
printf 'abargs=%s\\n' "\${AGENT_BROWSER_ARGS-<unset>}"
printf 'ld=%s\\n' "\${LD_LIBRARY_PATH-<unset>}"
printf 'fc=%s\\n' "\${FONTCONFIG_FILE-<unset>}"
printf 'argv=%s\\n' "$*"
`;
const FAKE_ENGINE = "#!/bin/bash\necho chrome-headless-shell\n";

function writeExe(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, 0o755);
}
const ENGINE = path.join(AGENT, "libexec/chrome-headless-shell/chrome-headless-shell");
writeExe(path.join(AGENT, "libexec/agent-browser"), FAKE_AGENT_BROWSER);
writeExe(ENGINE, FAKE_ENGINE);

/** The fake's output as an object. */
function seen(stdout) {
  return Object.fromEntries(
    stdout
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}
const uid = String(process.getuid?.() ?? "");
// A run slot of this test process: the default socket dir is on the real, shared /tmp.
const SLOT = `t${process.pid}`;
const sockDirs = [];
after(() => {
  for (const d of sockDirs) rmSync(d, { recursive: true, force: true });
});
/**
 * A PATH with no agent-browser on it and no relative entries. A dir that holds an agent-browser
 * (a real install in ~/.local/bin, the baked shim in an agent's box, a distro package in /usr/bin)
 * is not dropped, since it may hold bash, tar or curl too: it is replaced by a shadow dir under
 * root that links every other entry of it.
 */
function withoutAgentBrowser(list, root) {
  return list
    .split(":")
    .filter((d) => path.isAbsolute(d))
    .map((d, i) => {
      if (!existsSync(path.join(d, "agent-browser"))) return d;
      const shadow = path.join(root, String(i));
      mkdirSync(shadow, { recursive: true });
      let names;
      try {
        names = readdirSync(d);
      } catch (e) {
        throw new Error(`cannot shadow ${d} (holds an agent-browser) on the test PATH: ${e.message}`);
      }
      for (const name of names) {
        if (name !== "agent-browser") symlinkSync(path.join(d, name), path.join(shadow, name));
      }
      return shadow;
    })
    .join(":");
}
/** The first executable file named name on a PATH list, or "". */
function onPath(name, list) {
  for (const d of list.split(":")) {
    const f = path.join(d, name);
    try {
      accessSync(f, constants.X_OK);
      if (statSync(f).isFile()) return f;
    } catch {
      // Not there, or not executable: the next dir.
    }
  }
  return "";
}
// The caller's PATH as the browser tests see it: only the agent-browser they set up themselves.
const CALLER_PATH = withoutAgentBrowser(
  process.env.PATH ?? "",
  mkdtempSync(path.join(TMP, "path-")),
);
const browserEnv = (extra = {}) => ({
  PATH: CALLER_PATH,
  HOME: TMP,
  POLVO_RUN_SLOT: SLOT,
  ...extra,
});

/**
 * What the shim and the installer's wrapper both promise when the caller set nothing. Only the
 * shim adds --no-sandbox: deploy/workspace/seccomp.json refuses clone(CLONE_NEWPID), which
 * Chromium's own sandbox needs. The wrapper runs on hosts without that profile, where the sandbox
 * works, and inside a container agent-browser adds --no-sandbox by itself.
 */
function assertDefaults(r, engine, { noSandbox }) {
  assert.equal(r.code, 0, r.stderr);
  const s = seen(r.stdout);
  const sock = `/tmp/ab-${uid}-${SLOT}`;
  sockDirs.push(sock);
  assert.equal(s.exe, engine);
  assert.equal(s.sock, sock);
  // The socket is <dir>/<session>.sock: the dir leaves room under the 103-byte limit.
  assert.ok(sock.length < 60, sock);
  const st = statSync(sock);
  assert.ok(st.isDirectory());
  assert.equal(st.mode & 0o777, 0o700);
  assert.equal(st.uid, process.getuid());
  assert.equal(s.nocheck, "1");
  assert.match(s.abargs, /(^|[\s,])--disable-dev-shm-usage($|[\s,])/);
  if (noSandbox) assert.match(s.abargs, /(^|[\s,])--no-sandbox($|[\s,])/);
  else assert.doesNotMatch(s.abargs, /--no-sandbox/);
  assert.equal(s.argv, "open https://example.com");
  return s;
}

test("agent-browser shim: sets the engine, a short private socket dir, no version check, no /dev/shm", async () => {
  const r = await run(BROWSER, ["open", "https://example.com"], { env: browserEnv() });
  assertDefaults(r, ENGINE, { noSandbox: true });
  const s = seen(r.stdout);
  assert.equal(s.ld, "<unset>");
  assert.equal(s.fc, "<unset>");
  // No slot: slot 0.
  const env = browserEnv();
  delete env.POLVO_RUN_SLOT;
  const r0 = await run(BROWSER, ["get", "title"], { env });
  assert.equal(r0.code, 0, r0.stderr);
  assert.equal(seen(r0.stdout).sock, `/tmp/ab-${uid}-0`);
});

/**
 * A run's own socket dir (#373): from POLVO_RUN_ID, which beats the slot, private like the slot's,
 * so the engine's close at the run's end reaches this run's browser and no later run's. An id that
 * is not one is refused: it would name another dir.
 */
async function assertRunSocketDir(cmd, env) {
  const id = `r${process.pid}-0b9c`;
  const sock = `/tmp/ab-${uid}-${id}`;
  sockDirs.push(sock);
  const r = await run(cmd, ["open", "x"], { env: { ...env, POLVO_RUN_ID: id } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen(r.stdout).sock, sock);
  assert.equal(statSync(sock).mode & 0o777, 0o700);
  // A run id's dir planted as a link is refused, as the slot's is.
  rmSync(sock, { recursive: true });
  symlinkSync(TMP, sock);
  const planted = await run(cmd, ["open", "x"], { env: { ...env, POLVO_RUN_ID: id } });
  assert.equal(planted.code, 1);
  assert.match(planted.stderr, /^polvo: .*socket dir/);
  rmSync(sock);
  for (const bad of ["../x", "a/b", "a b", "x".repeat(65)]) {
    const r2 = await run(cmd, ["open", "x"], { env: { ...env, POLVO_RUN_ID: bad } });
    assert.equal(r2.code, 1, bad);
    assert.equal(r2.stdout, "");
    assert.match(r2.stderr, /^polvo: POLVO_RUN_ID is not a run id/);
  }
  // Empty: as unset, the slot's.
  const empty = await run(cmd, ["get", "title"], { env: { ...env, POLVO_RUN_ID: "" } });
  assert.equal(seen(empty.stdout).sock, `/tmp/ab-${uid}-${env.POLVO_RUN_SLOT}`);
}

test("agent-browser shim: a run's own socket dir, from POLVO_RUN_ID", async () => {
  await assertRunSocketDir(BROWSER, browserEnv());
});

test("agent-browser shim: the caller's own values win, an empty AGENT_BROWSER_ARGS too", async () => {
  const own = path.join(TMP, "own-sock");
  const r = await run(BROWSER, ["snapshot"], {
    env: browserEnv({
      AGENT_BROWSER_EXECUTABLE_PATH: ENGINE,
      AGENT_BROWSER_SOCKET_DIR: own,
      AGENT_BROWSER_NO_VERSION_CHECK: "0",
      AGENT_BROWSER_ARGS: "--lang=pt-BR,--mute-audio",
    }),
  });
  assert.equal(r.code, 0, r.stderr);
  const s = seen(r.stdout);
  assert.deepEqual(
    [s.exe, s.sock, s.nocheck, s.abargs],
    [ENGINE, own, "0", "--lang=pt-BR,--mute-audio"],
  );
  // Made private, as the default is.
  assert.equal(statSync(own).mode & 0o777, 0o700);
  const empty = await run(BROWSER, ["snapshot"], { env: browserEnv({ AGENT_BROWSER_ARGS: "" }) });
  assert.equal(seen(empty.stdout).abargs, "");
});

/**
 * The default socket dir is on the shared /tmp, where anyone may have made it first (#400): the
 * shim and the wrapper use it only if it is a real dir, of this uid, mode 0700, and leave anything
 * else as it is. Another uid's dir: a stand-in `id` says this user is another uid, so the dir this
 * test made is someone else's to the command.
 */
async function assertPrivateSocketDir(cmd, env) {
  const slot = `${SLOT}p`;
  const refused = async (extra = {}) => {
    const r = await run(cmd, ["open", "x"], { env: { ...env, POLVO_RUN_SLOT: slot, ...extra } });
    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^polvo: the socket dir .* is not a private dir of this user/);
  };
  const sock = `/tmp/ab-${uid}-${slot}`;
  sockDirs.push(sock);
  // A wider mode: refused, and not tightened (another user may already be inside).
  for (const mode of [0o755, 0o770, 0o701]) {
    rmSync(sock, { recursive: true, force: true });
    mkdirSync(sock);
    chmodSync(sock, mode);
    await refused();
    assert.equal(statSync(sock).mode & 0o777, mode);
  }
  // A symlink, even to a private dir of this user: refused and left in place.
  rmSync(sock, { recursive: true, force: true });
  const target = path.join(TMP, `link-target-${slot}`);
  mkdirSync(target, { mode: 0o700, recursive: true });
  symlinkSync(target, sock);
  await refused();
  assert.ok(lstatSync(sock).isSymbolicLink());
  rmSync(sock);
  // Another uid's dir, mode 0700.
  const otherUid = String(Number(uid) + 1);
  const ids = path.join(TMP, "other-id");
  mkdirSync(ids, { recursive: true });
  writeFileSync(
    path.join(ids, "id"),
    `#!/bin/sh\n[ "$1" = -u ] && [ $# -eq 1 ] && { echo ${otherUid}; exit 0; }\nexec /usr/bin/id "$@"\n`,
    { mode: 0o755 },
  );
  const foreign = `/tmp/ab-${otherUid}-${slot}`;
  sockDirs.push(foreign);
  rmSync(foreign, { recursive: true, force: true });
  mkdirSync(foreign, { mode: 0o700 });
  chmodSync(foreign, 0o700);
  await refused({ PATH: `${ids}:${env.PATH}` });
  // Its own dir, as it made it: used.
  rmSync(foreign, { recursive: true, force: true });
  const ok = await run(cmd, ["open", "x"], { env: { ...env, POLVO_RUN_SLOT: slot } });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(seen(ok.stdout).sock, sock);
  assert.equal(statSync(sock).mode & 0o777, 0o700);
  // And again: an existing private dir of its own is fine.
  const again = await run(cmd, ["open", "x"], { env: { ...env, POLVO_RUN_SLOT: slot } });
  assert.equal(again.code, 0, again.stderr);
}

test("agent-browser shim: refuses a socket dir that is not its own private dir", async () => {
  await assertPrivateSocketDir(BROWSER, browserEnv());
});

test("agent-browser shim: no binary or no engine is a clear polvo: error naming the installer", async () => {
  const bin = path.join(AGENT, "libexec/agent-browser");
  for (const [missing, what] of [
    [bin, /agent-browser/],
    [ENGINE, /chrome-headless-shell/],
  ]) {
    rmSync(missing);
    try {
      const r = await run(BROWSER, ["open", "x"], { env: browserEnv() });
      assert.equal(r.code, 1);
      assert.equal(r.stdout, "");
      assert.match(r.stderr, /^polvo: /);
      assert.match(r.stderr, what);
      assert.match(r.stderr, /deploy\/agent\/install-browser\.sh/);
    } finally {
      writeExe(missing, missing === bin ? FAKE_AGENT_BROWSER : FAKE_ENGINE);
    }
  }
});

// ── install-browser.sh ──────────────────────────────────────────────────────────────────────

const INSTALL = path.join(SRC, "install-browser.sh");
const REAL_PIN = path.join(SRC, "browser.pin");
const linux = process.platform === "linux";
const SKIP = !linux && "install-browser.sh is Linux only (ldd, glibc builds)";
const ARCH = process.arch === "arm64" ? "arm64" : "amd64";
const NPM_ARCH = ARCH === "arm64" ? "arm64" : "x64";
const CFT_PLAT = ARCH === "arm64" ? "linux-arm64" : "linux64";
const MM_PLAT = ARCH === "arm64" ? "linux-aarch64" : "linux-64";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Reads KEY=VALUE lines the way the installer does: comments and blanks skipped. */
function readPin(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    assert.ok(m, `not KEY=VALUE: ${line}`);
    assert.ok(!(m[1] in out), `${m[1]} set twice`);
    out[m[1]] = m[2];
  }
  return out;
}

/** Builds the fake downloads in a work dir: an npm tarball, a Chrome for Testing zip, micromamba. */
function fakeArtifacts() {
  const work = mkdtempSync(path.join(TMP, "art-"));
  writeExe(path.join(work, "npm/package/bin/agent-browser"), FAKE_AGENT_BROWSER);
  writeFileSync(path.join(work, "npm/package/package.json"), "{}\n");
  // A postinstall that must never run.
  writeFileSync(path.join(work, "npm/package/postinstall.sh"), "touch /tmp/never\n");
  const tgz = path.join(work, "ab.tgz");
  const t = spawnSync("tar", ["-czf", tgz, "-C", path.join(work, "npm"), "package"]);
  assert.equal(t.status, 0, String(t.stderr));
  const dir = `chrome-headless-shell-${CFT_PLAT}`;
  writeExe(path.join(work, "cft", dir, "chrome-headless-shell"), FAKE_ENGINE);
  writeFileSync(path.join(work, "cft", dir, "icudtl.dat"), "icu\n");
  const zip = path.join(work, "chs.zip");
  const z = spawnSync("zip", ["-qr", zip, dir], { cwd: path.join(work, "cft") });
  assert.equal(z.status, 0, String(z.stderr));
  // The fake micromamba records its args, then lays out a sysroot like conda-forge's: with
  // FAKE_MM_FAIL=1 it fails half way, and FAKE_MM_LIB names one more library it brings.
  const mm = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_MM_LOG"
[[ \${1:-} == create ]] || exit 0
p=""
while (($#)); do [[ $1 == -p || $1 == --prefix ]] && p=$2; shift; done
mkdir -p "$p/lib" "$p/etc/fonts" "$p/bin"
[[ \${FAKE_MM_FAIL:-} == 1 ]] && { echo "solver failed"; exit 1; }
echo lib > "$p/lib/libglib-2.0.so.0"
[[ -n \${FAKE_MM_LIB:-} ]] && echo lib > "$p/lib/$FAKE_MM_LIB"
echo '<fontconfig/>' > "$p/etc/fonts/fonts.conf"
printf '#!/bin/bash\\n[[ -n \${FONTCONFIG_FILE:-} ]] && echo "/f/DejaVuSansMono.ttf: DejaVu Sans Mono"\\n' > "$p/bin/fc-list"
chmod 0755 "$p/bin/fc-list"
`;
  return {
    tgz: readFileSync(tgz),
    zip: readFileSync(zip),
    mm: Buffer.from(mm),
  };
}

/** A pin for the fakes: the real file's shape, the fakes' hashes. */
function fakePin(art, override = {}) {
  const real = readPin(REAL_PIN);
  const v = {
    ...real,
    AGENT_BROWSER_SHA256_AMD64: sha256(art.tgz),
    AGENT_BROWSER_SHA256_ARM64: sha256(art.tgz),
    CHROME_HEADLESS_SHELL_SHA256_AMD64: sha256(art.zip),
    CHROME_HEADLESS_SHELL_SHA256_ARM64: sha256(art.zip),
    MICROMAMBA_SHA256_AMD64: sha256(art.mm),
    MICROMAMBA_SHA256_ARM64: sha256(art.mm),
    ...override,
  };
  const file = path.join(mkdtempSync(path.join(TMP, "pin-")), "browser.pin");
  writeFileSync(
    file,
    `# a test pin\n\n${Object.entries(v)
      .map(([k, x]) => `${k}=${x}`)
      .join("\n")}\n`,
  );
  return file;
}

// The stub mirror: serves whatever `served` holds, by path, and records every request. STALL: the
// headers and one byte of a large body, then nothing, never ending.
const STALL = Symbol("stall");
let served = {};
let mirrorHits = [];
let mirror = "";
const stalled = [];
const mirrorServer = createServer((req, res) => {
  mirrorHits.push(req.url);
  const body = served[req.url];
  if (body === STALL) {
    res.writeHead(200, { "content-length": String(1 << 20) });
    res.write("x");
    stalled.push(res);
    return;
  }
  res.writeHead(body ? 200 : 404);
  res.end(body ?? "");
});
before(async () => {
  await new Promise((r) => mirrorServer.listen(0, "127.0.0.1", r));
  mirror = `http://127.0.0.1:${mirrorServer.address().port}`;
});
after(() => {
  for (const res of stalled) res.destroy();
  mirrorServer.close();
});

function serve(art, pin) {
  const p = readPin(pin);
  const v = p.AGENT_BROWSER_VERSION;
  const c = p.CHROME_HEADLESS_SHELL_VERSION;
  served = {
    [`/npm/@agent-browser/cli-linux-${NPM_ARCH}-gnu/-/cli-linux-${NPM_ARCH}-gnu-${v}.tgz`]: art.tgz,
    [`/cft/${c}/${CFT_PLAT}/chrome-headless-shell-${CFT_PLAT}.zip`]: art.zip,
    [`/mm/${p.MICROMAMBA_VERSION}/micromamba-${MM_PLAT}`]: art.mm,
  };
  mirrorHits = [];
}

/** A fresh box: its own home, prefix and bin dir; ldd and fc-list stubs first on PATH. */
function box({ missingLibs = false, fonts = true } = {}) {
  const home = mkdtempSync(path.join(TMP, "box-"));
  const stubs = path.join(home, "stubs");
  // ldd: a missing lib unless the sysroot's lib dir is on LD_LIBRARY_PATH; FAKE_NEW_LIB, a lib a
  // newer engine needs, unless a dir on LD_LIBRARY_PATH holds it.
  writeExe(
    path.join(stubs, "ldd"),
    `#!/bin/bash
echo "	linux-vdso.so.1 (0x0)"
if [[ $FAKE_MISSING == 1 && \${LD_LIBRARY_PATH:-} != *sysroot/lib* ]]; then
  echo "	libglib-2.0.so.0 => not found"
fi
if [[ -n \${FAKE_NEW_LIB:-} ]]; then
  IFS=: read -ra dirs <<< "\${LD_LIBRARY_PATH:-}"
  for d in "\${dirs[@]}"; do [[ -e $d/$FAKE_NEW_LIB ]] && exit 0; done
  echo "	$FAKE_NEW_LIB => not found"
fi
`,
  );
  writeExe(
    path.join(stubs, "fc-list"),
    `#!/bin/bash\n[[ $FAKE_FONTS == 1 ]] && echo "/usr/share/fonts/x.ttf: X"\nexit 0\n`,
  );
  const bin = path.join(home, ".local/bin");
  const prefix = path.join(home, ".local/share/polvo-browser");
  const env = {
    PATH: `${bin}:${stubs}:${CALLER_PATH}`,
    HOME: home,
    POLVO_RUN_SLOT: SLOT,
    FAKE_MISSING: missingLibs ? "1" : "0",
    FAKE_FONTS: fonts ? "1" : "0",
    FAKE_MM_LOG: path.join(home, "mm.log"),
    POLVO_BROWSER_NPM_REGISTRY: `${mirror}/npm`,
    POLVO_BROWSER_CFT_BASE: `${mirror}/cft`,
    POLVO_BROWSER_MICROMAMBA_BASE: `${mirror}/mm`,
  };
  return { home, bin, prefix, env, wrapper: path.join(bin, "agent-browser") };
}

const install = (b, args, env = b.env) => run("bash", [INSTALL, ...args], { env, cwd: b.home });

test("test box: no agent-browser on its PATH until the test puts one there", async () => {
  // Even when the caller has one (a real install, an agent's baked shim): the installer tests
  // must see only their own.
  const b = box();
  const r = await run("bash", ["-c", "type -P agent-browser"], { env: b.env, cwd: b.home });
  assert.equal(r.code, 1, r.stdout);
  assert.equal(r.stdout, "");
  const shim = await run("bash", ["-c", "type -P agent-browser"], { env: browserEnv() });
  assert.equal(shim.stdout, "");
});

test("test PATH: a dir with an agent-browser keeps its other tools, in its place", () => {
  // As a distro package in /usr/bin or a Nix profile would: agent-browser next to the coreutils.
  const work = mkdtempSync(path.join(TMP, "pathcase-"));
  const shared = path.join(work, "shared");
  const other = path.join(work, "other");
  writeExe(path.join(shared, "agent-browser"), "#!/bin/bash\n");
  writeExe(path.join(shared, "tar"), "#!/bin/bash\n");
  writeExe(path.join(other, "curl"), "#!/bin/bash\n");
  const list = withoutAgentBrowser(
    `${other}:relative/bin::${shared}:${other}`,
    path.join(work, "shadow"),
  );
  const dirs = list.split(":");
  assert.equal(dirs.length, 3, list);
  assert.equal(dirs[0], other);
  assert.equal(dirs[2], other);
  assert.ok(dirs[1].startsWith(path.join(work, "shadow")), list);
  assert.equal(onPath("agent-browser", list), "");
  assert.equal(onPath("tar", list), path.join(dirs[1], "tar"));
  assert.equal(readFileSync(onPath("tar", list), "utf8"), "#!/bin/bash\n");
  assert.equal(onPath("curl", list), path.join(other, "curl"));
});

test("test PATH: every tool the tests need from the caller is still on it", () => {
  // Relative entries are dropped on purpose; only the caller's absolute dirs count.
  const caller = (process.env.PATH ?? "")
    .split(":")
    .filter((d) => path.isAbsolute(d))
    .join(":");
  for (const tool of ["bash", "tar", "curl", "sha256sum", "unzip", "zip", "git"]) {
    const had = onPath(tool, caller);
    if (had) assert.notEqual(onPath(tool, CALLER_PATH), "", `${tool} (${had}) left the test PATH`);
  }
  assert.equal(onPath("agent-browser", CALLER_PATH), "");
});

test("run: a command that cannot start is a failed result naming it, not a crash", async () => {
  const r = await run("polvo-no-such-command", [], { env: { PATH: CALLER_PATH } });
  assert.equal(r.code, null);
  assert.match(r.stderr, /spawn polvo-no-such-command: .*ENOENT/);
});

test("browser.pin: every key once, the pinned versions, 64-hex hashes", { skip: SKIP }, () => {
  const p = readPin(REAL_PIN);
  assert.deepEqual(Object.keys(p).sort(), [
    "AGENT_BROWSER_SHA256_AMD64",
    "AGENT_BROWSER_SHA256_ARM64",
    "AGENT_BROWSER_VERSION",
    "CHROME_HEADLESS_SHELL_SHA256_AMD64",
    "CHROME_HEADLESS_SHELL_SHA256_ARM64",
    "CHROME_HEADLESS_SHELL_VERSION",
    "MICROMAMBA_SHA256_AMD64",
    "MICROMAMBA_SHA256_ARM64",
    "MICROMAMBA_VERSION",
  ]);
  assert.equal(p.AGENT_BROWSER_VERSION, "0.45.0");
  assert.equal(p.CHROME_HEADLESS_SHELL_VERSION, "158.0.8127.107");
  assert.match(p.MICROMAMBA_VERSION, /^\d+\.\d+\.\d+-\d+$/);
  for (const [k, x] of Object.entries(p))
    if (k.includes("SHA256")) assert.match(x, /^[0-9a-f]{64}$/, k);
  // Shell-sourceable: bash reads the same values.
  const r = spawnSync(
    "bash",
    ["-c", 'set -eu; . "$1"; printf %s "$AGENT_BROWSER_VERSION"', "_", REAL_PIN],
    {
      encoding: "utf8",
    },
  );
  assert.equal(r.stdout, "0.45.0");
});

test(
  "install-browser.sh: reads the real pin and refuses downloads that do not match it",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box();
    serve(art, REAL_PIN);
    // No --pin: the browser.pin next to the script.
    const r = await install(b, []);
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stderr, /^polvo: .*sha256/m);
    assert.ok(
      r.stderr.includes(readPin(REAL_PIN)[`AGENT_BROWSER_SHA256_${ARCH.toUpperCase()}`]),
      r.stderr,
    );
    assert.ok(!existsSync(b.wrapper));
    assert.ok(!existsSync(path.join(b.prefix, "bin/agent-browser")));
  },
);

test(
  "install-browser.sh: a malformed pin is refused before any download",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box();
    for (const override of [
      { AGENT_BROWSER_SHA256_AMD64: "abc", AGENT_BROWSER_SHA256_ARM64: "abc" },
      { AGENT_BROWSER_VERSION: "0.45.0; rm -rf ~" },
    ]) {
      const pin = fakePin(art, override);
      serve(art, pin);
      const r = await install(b, ["--pin", pin]);
      assert.equal(r.code, 1, r.stdout);
      assert.match(r.stderr, /^polvo: .*browser\.pin/m);
      assert.deepEqual(mirrorHits, []);
    }
    const twice = fakePin(art);
    writeFileSync(twice, `${readFileSync(twice, "utf8")}AGENT_BROWSER_VERSION=0.45.0\n`);
    const r = await install(b, ["--pin", twice]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /AGENT_BROWSER_VERSION.*exactly once/);
    const gone = await install(b, ["--pin", path.join(TMP, "no-such.pin")]);
    assert.equal(gone.code, 1);
    assert.match(gone.stderr, /^polvo: .*no-such\.pin/m);
  },
);

test(
  "install-browser.sh: each download is checked; a mismatch leaves nothing installed",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    for (const key of ["AGENT_BROWSER", "CHROME_HEADLESS_SHELL", "MICROMAMBA"]) {
      const b = box({ missingLibs: true });
      const bad = "0".repeat(64);
      const pin = fakePin(art, { [`${key}_SHA256_AMD64`]: bad, [`${key}_SHA256_ARM64`]: bad });
      serve(art, pin);
      const r = await install(b, ["--pin", pin]);
      assert.equal(r.code, 1, `${key}: ${r.stdout}`);
      assert.match(r.stderr, /^polvo: .*sha256 mismatch/m, key);
      assert.ok(!existsSync(b.wrapper), key);
      assert.ok(!existsSync(path.join(b.prefix, "bin/agent-browser")), key);
      assert.ok(!existsSync(path.join(b.prefix, "chrome-headless-shell")), key);
      assert.ok(!existsSync(path.join(b.prefix, "sysroot")), key);
      // No temp download left behind.
      if (existsSync(b.prefix))
        assert.deepEqual(
          readdirSync(b.prefix).filter((f) => f.startsWith(".")),
          [],
          key,
        );
    }
  },
);

test(
  "install-browser.sh: installs the CLI and the engine, writes a working wrapper, then does nothing",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box();
    const pin = fakePin(art);
    serve(art, pin);
    const r = await install(b, ["--pin", pin]);
    assert.equal(r.code, 0, r.stderr);
    // Libs and fonts are there: no micromamba.
    assert.equal(mirrorHits.length, 2, mirrorHits.join(" "));
    assert.ok(!mirrorHits.some((u) => u.startsWith("/mm/")));
    assert.ok(!existsSync(path.join(b.prefix, "sysroot")));
    assert.ok(!existsSync("/tmp/never"));
    assert.equal(statSync(path.join(b.prefix, "bin/agent-browser")).mode & 0o777, 0o755);
    const engine = path.join(b.prefix, "chrome-headless-shell/chrome-headless-shell");
    assert.equal(statSync(engine).mode & 0o111, 0o111);
    assert.ok(existsSync(path.join(b.prefix, "chrome-headless-shell/icudtl.dat")));
    assert.equal(statSync(b.wrapper).mode & 0o777, 0o755);
    const w = await run(b.wrapper, ["open", "https://example.com"], { env: b.env });
    const s = assertDefaults(w, engine, { noSandbox: false });
    assert.equal(s.ld, "<unset>");
    assert.equal(s.fc, "<unset>");
    await assertRunSocketDir(b.wrapper, b.env);
    await assertPrivateSocketDir(b.wrapper, b.env);

    // Again: already installed, nothing fetched.
    mirrorHits = [];
    const again = await install(b, ["--pin", pin]);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already installed/);
    assert.deepEqual(mirrorHits, []);
    // --force fetches again.
    const forced = await install(b, ["--pin", pin, "--force"]);
    assert.equal(forced.code, 0, forced.stderr);
    assert.equal(mirrorHits.length, 2);
    // A changed pin is a reinstall too.
    mirrorHits = [];
    const newer = fakePin(art, { CHROME_HEADLESS_SHELL_VERSION: "159.0.1.2" });
    serve(art, newer);
    const re = await install(b, ["--pin", newer]);
    assert.equal(re.code, 0, re.stderr);
    assert.equal(mirrorHits.length, 2);
  },
);

test(
  "install-browser.sh: missing libs or fonts bring a micromamba sysroot, scoped to the wrapper's exec",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    for (const shape of [{ missingLibs: true }, { fonts: false }]) {
      const b = box(shape);
      const pin = fakePin(art);
      serve(art, pin);
      const r = await install(b, ["--pin", pin]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(mirrorHits.length, 3, mirrorHits.join(" "));
      const sysroot = path.join(b.prefix, "sysroot");
      const log = readFileSync(b.env.FAKE_MM_LOG, "utf8");
      assert.match(log, new RegExp(`^create .*-p ${sysroot.replaceAll("/", "\\/")}`, "m"));
      for (const pkg of [
        "nss",
        "libcups",
        "pango",
        "cairo",
        "fontconfig",
        "font-ttf-dejavu-sans-mono",
      ]) {
        assert.match(log, new RegExp(` ${pkg}( |$)`, "m"), pkg);
      }
      assert.match(log, /-c conda-forge/);
      const engine = path.join(b.prefix, "chrome-headless-shell/chrome-headless-shell");
      const w = await run(b.wrapper, ["open", "https://example.com"], {
        env: { ...b.env, LD_LIBRARY_PATH: "/caller/lib" },
      });
      const s = assertDefaults(w, engine, { noSandbox: false });
      assert.equal(s.ld, `${sysroot}/lib:/caller/lib`);
      assert.equal(s.fc, `${sysroot}/etc/fonts/fonts.conf`);
      const bare = await run(b.wrapper, ["open", "https://example.com"], { env: b.env });
      assert.equal(seen(bare.stdout).ld, `${sysroot}/lib`);
      // The sysroot counts for the next check: nothing fetched again.
      mirrorHits = [];
      const again = await install(b, ["--pin", pin]);
      assert.equal(again.code, 0, again.stderr);
      assert.match(again.stdout, /already installed/);
      assert.deepEqual(mirrorHits, []);
    }
  },
);

test(
  "install-browser.sh: an agent-browser already on PATH with a working engine is kept",
  { skip: SKIP },
  async () => {
    const b = box();
    served = {};
    mirrorHits = [];
    // As the baked image has it: the shim on PATH, its engine named by the caller's env.
    const baked = path.join(b.home, "baked");
    writeExe(path.join(baked, "agent-browser"), FAKE_AGENT_BROWSER);
    writeExe(path.join(baked, "chs"), FAKE_ENGINE);
    const env = {
      ...b.env,
      PATH: `${baked}:${b.env.PATH}`,
      AGENT_BROWSER_EXECUTABLE_PATH: path.join(baked, "chs"),
    };
    const r = await install(b, [], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /already installed/);
    assert.deepEqual(mirrorHits, []);
    assert.ok(!existsSync(b.wrapper));
    // Its engine misses a lib: install our own.
    const art = fakeArtifacts();
    const pin = fakePin(art);
    serve(art, pin);
    const broken = await install(b, ["--pin", pin], { ...env, FAKE_MISSING: "1" });
    assert.equal(broken.code, 0, broken.stderr);
    assert.ok(existsSync(b.wrapper));
    // Ours is not the one on PATH: say so.
    assert.match(broken.stderr, /another agent-browser comes first on PATH/);
    // Again: ours is installed and works, the broken one first on PATH does not matter.
    mirrorHits = [];
    const again = await install(b, ["--pin", pin], { ...env, FAKE_MISSING: "1" });
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already installed/);
    assert.ok(again.stdout.includes(b.wrapper), again.stdout);
    assert.deepEqual(mirrorHits, []);
    assert.match(again.stderr, /another agent-browser comes first on PATH/);
  },
);

test(
  "install-browser.sh: its own install counts when its bin dir is not on PATH",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box();
    const pin = fakePin(art);
    serve(art, pin);
    const env = { ...b.env, PATH: b.env.PATH.replace(`${b.bin}:`, "") };
    assert.ok(!env.PATH.split(":").includes(b.bin));
    const r = await install(b, ["--pin", pin], env);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(mirrorHits.length, 2, mirrorHits.join(" "));
    assert.match(r.stderr, /is not on PATH/);
    mirrorHits = [];
    const again = await install(b, ["--pin", pin], env);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already installed/);
    assert.ok(again.stdout.includes(b.wrapper), again.stdout);
    assert.deepEqual(mirrorHits, []);
    assert.match(again.stderr, /is not on PATH/);
  },
);

test(
  "install-browser.sh: a failed sysroot rebuild puts the previous one back",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box({ missingLibs: true });
    const pin = fakePin(art);
    serve(art, pin);
    const first = await install(b, ["--pin", pin]);
    assert.equal(first.code, 0, first.stderr);
    const sysroot = path.join(b.prefix, "sysroot");
    const marker = path.join(sysroot, "lib/marker");
    writeFileSync(marker, "the previous sysroot\n");
    const engine = path.join(b.prefix, "chrome-headless-shell/chrome-headless-shell");
    const stillWorks = async (what) => {
      assert.ok(existsSync(marker), what);
      assert.ok(!existsSync(`${sysroot}.old`), what);
      const w = await run(b.wrapper, ["open", "https://example.com"], { env: b.env });
      const s = assertDefaults(w, engine, { noSandbox: false });
      assert.equal(s.ld, `${sysroot}/lib`, what);
    };
    // A newer engine needs one more library: the sysroot is rebuilt, and micromamba fails.
    const newer = { ...b.env, FAKE_NEW_LIB: "libnew.so.1" };
    const failed = await install(b, ["--pin", pin, "--force"], { ...newer, FAKE_MM_FAIL: "1" });
    assert.equal(failed.code, 1, failed.stdout);
    assert.match(failed.stderr, /^polvo: micromamba could not install/m);
    assert.ok(existsSync(path.join(b.prefix, "micromamba.log")));
    await stillWorks("micromamba failed");
    // micromamba runs, and the library is still missing.
    const short = await install(b, ["--pin", pin, "--force"], newer);
    assert.equal(short.code, 1, short.stdout);
    assert.match(short.stderr, /^polvo: chrome-headless-shell still misses: libnew\.so\.1/m);
    await stillWorks("still misses");
    // It brings the library: the new sysroot replaces the previous one.
    const ok = await install(b, ["--pin", pin, "--force"], { ...newer, FAKE_MM_LIB: "libnew.so.1" });
    assert.equal(ok.code, 0, ok.stderr);
    assert.ok(existsSync(path.join(sysroot, "lib/libnew.so.1")));
    assert.ok(!existsSync(marker));
    assert.ok(!existsSync(`${sysroot}.old`));

    // A first install whose sysroot falls short leaves no sysroot behind.
    const fresh = box({ missingLibs: true });
    const r = await install(fresh, ["--pin", pin], { ...fresh.env, FAKE_NEW_LIB: "libnew.so.1" });
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stderr, /still misses: libnew\.so\.1/);
    assert.ok(!existsSync(path.join(fresh.prefix, "sysroot")));
    assert.ok(!existsSync(fresh.wrapper));
  },
);

test(
  "install-browser.sh: a stalled download gives up instead of hanging",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box();
    const pin = fakePin(art);
    serve(art, pin);
    const v = readPin(pin).AGENT_BROWSER_VERSION;
    served[`/npm/@agent-browser/cli-linux-${NPM_ARCH}-gnu/-/cli-linux-${NPM_ARCH}-gnu-${v}.tgz`] =
      STALL;
    const r = await install(b, ["--pin", pin], { ...b.env, POLVO_BROWSER_STALL_SECONDS: "1" });
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stderr, /^polvo: could not download agent-browser .*\(curl exit 28\)/m);
    assert.ok(!existsSync(b.wrapper));
    const bad = await install(b, ["--pin", pin], { ...b.env, POLVO_BROWSER_STALL_SECONDS: "0" });
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /^polvo: POLVO_BROWSER_STALL_SECONDS/m);
  },
);

test(
  "install-browser.sh: never prints the proxy, even when a download fails through it",
  { skip: SKIP },
  async () => {
    const art = fakeArtifacts();
    const b = box();
    const pin = fakePin(art);
    serve(art, pin);
    const proxy = "http://user:proxySecret123@127.0.0.1:9";
    const env = {
      ...b.env,
      http_proxy: proxy,
      HTTPS_PROXY: proxy,
      HTTP_PROXY: proxy,
      https_proxy: proxy,
      NO_PROXY: "",
      no_proxy: "",
    };
    const r = await install(b, ["--pin", pin], env);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^polvo: could not download /m);
    assert.ok(!`${r.stdout}${r.stderr}`.includes("proxySecret123"));
    assert.ok(!`${r.stdout}${r.stderr}`.includes("@127.0.0.1"));
    assert.ok(!existsSync(b.wrapper));
    served = {};
    const missing = await install(b, ["--pin", pin]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /^polvo: could not download /m);
  },
);

test("install-browser.sh: --help, and an unknown flag is refused", { skip: SKIP }, async () => {
  const b = box();
  const h = await install(b, ["--help"]);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /--pin/);
  assert.match(h.stdout, /--force/);
  const u = await install(b, ["--nope"]);
  assert.equal(u.code, 2);
  assert.match(u.stderr, /^polvo: unknown option --nope/m);
});
