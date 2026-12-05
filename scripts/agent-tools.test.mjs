// The agent's computer tools in deploy/agent/ (agent's computer design 4.2, 6): git's credential
// helper against a fake broker on loopback, the gh shim with a fake real gh, and the pre-push hook
// against a local bare remote. The scripts are copied into a temp root with their /opt/polvo/agent
// line pointed there. Needs bash, curl and git; no Docker, no network beyond loopback.
//
//   node --test scripts/agent-tools.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const TOKEN = "ab".repeat(32);
const SECRET = "ghs_fakeSecretForTests000000000000000000";
const TOKEN_FILE = path.join(TMP, "broker-token");

for (const f of ["libexec/git-credential-polvo", "bin/gh", "hooks/pre-push"]) {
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
    res.writeHead(status, { "content-type": "text/plain" });
    res.end(status === 200 ? `username=x-access-token\npassword=${SECRET}\n` : "error=no\n");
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
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // A script that exits without reading its input (a refusal) closes the pipe: not an error.
    child.stdin.on("error", (e) => {
      if (e.code !== "EPIPE") throw e;
    });
    child.stdin.end(input);
  });
}

// ── git-credential-polvo ────────────────────────────────────────────────────────────────────

test("helper get: posts git's request with the bearer, prints the 200 body unchanged", async () => {
  requests = [];
  reply = { status: 200 };
  const input = "protocol=https\nhost=github.com\npath=o/r.git\n\n";
  const r = await run(HELPER, ["get"], { input });
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, `username=x-access-token\npassword=${SECRET}\n`);
  assert.equal(requests.length, 1);
  const q = requests[0];
  assert.equal(q.method, "POST");
  assert.equal(q.path, "/broker/git-credential");
  assert.equal(q.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(q.headers["content-type"], "text/plain");
  assert.equal(q.body, "protocol=https\nhost=github.com\npath=o/r.git\n");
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

test("gh shim: asks for the default credential and execs the real gh with it", async () => {
  requests = [];
  reply = { status: 200 };
  const env = baseEnv();
  const r = await run(SHIM, ["pr", "create", "--title", "a b"], { env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "args=pr create --title a b\ntoken=lent\nprompt=1\n");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body, "protocol=https\nhost=github.com\n");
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
    assert.equal(r.stdout, `args=${cmd}\ntoken=lent\nprompt=1\n`, cmd);
    assert.equal(requests.length, 1, cmd);
    assert.equal(requests[0].body, "protocol=https\nhost=github.com\n", cmd);
  }
});

test("gh shim: no token from the broker, no gh, and the token never in an error", async () => {
  reply = { status: 403 };
  const r = await run(SHIM, ["pr", "list"]);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^polvo: no GitHub credential for this run/);
  assert.ok(!r.stderr.includes(TOKEN));
  reply = { status: 200 };
});

test("gh shim: refuses the owner's commands before asking the broker", async () => {
  const refused = {
    "pr merge 3": /agents do not merge/,
    "repo create x": /create or change repositories/,
    "repo delete o/r": /create or change repositories/,
    "secret list": /secrets or variables/,
    "variable set X": /secrets or variables/,
    "workflow run ci": /do not change or start workflows/,
    "run rerun 1": /do not change or start workflows/,
    "auth login": /sign-in is handled for you/,
    "auth token": /sign-in is handled for you/,
    "gist create f": /gists/,
    "project delete 1 --owner o": /delete, close or unlink project boards/,
    "project close 1 --owner o": /delete, close or unlink project boards/,
    "project unlink 1 --owner o --repo r": /delete, close or unlink project boards/,
    "project field-delete --id F": /delete, close or unlink project boards/,
    "api -X PUT repos/o/r/pulls/1/merge": /agents do not merge/,
    "api --method=PATCH repos/o/r/git/refs/heads/main": /create or change repositories/,
    "api -XPOST repos/o/r/actions/workflows/1/dispatches": /do not change or start workflows/,
    "api -f ref=main -X POST repos/o/r/actions/workflows/1/dispatches":
      /do not change or start workflows/,
  };
  for (const [cmd, msg] of Object.entries(refused)) {
    requests = [];
    const r = await run(SHIM, cmd.split(" "));
    assert.equal(r.code, 1, cmd);
    assert.equal(r.stdout, "", cmd);
    assert.match(r.stderr, msg, cmd);
    assert.match(r.stderr, /Rules: .*\/README\.md/, cmd);
    assert.equal(requests.length, 0, cmd);
  }
  for (const cmd of [
    "pr view 3",
    "run list",
    "api repos/o/r/pulls/1/merge",
    "repo view",
    "auth status",
  ]) {
    const r = await run(SHIM, cmd.split(" "));
    assert.equal(r.code, 0, `${cmd}: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`^args=${cmd}\n`), cmd);
  }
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

test("pre-push: POLVO_BRANCH_PROTECTION=off lets a push to any protected branch through", () => {
  const dir = repoWithRemote("hook-off", "trunk");
  const off = {
    POLVO_BRANCH_PROTECTION: "off",
    POLVO_BASE_BRANCH: "next",
    POLVO_PROTECTED_BRANCHES: "release",
  };
  for (const branch of ["main", "master", "dev", "develop", "development", "trunk", "next", "release"]) {
    const r = push(dir, `HEAD:${branch}`, off);
    assert.equal(r.status, 0, `${branch}: ${r.stderr}`);
    assert.ok(!r.stderr.includes("polvo:"), branch);
    assert.equal(git(`${dir}.git`, "rev-parse", `refs/heads/${branch}`), git(dir, "rev-parse", "HEAD"));
  }
});

test("pre-push: any other POLVO_BRANCH_PROTECTION value keeps the protection on", () => {
  const dir = repoWithRemote("hook-on", "trunk");
  for (const value of ["", "on", "OFF", "Off", "0", "false", " off"]) {
    const r = push(dir, "HEAD:main", { POLVO_BRANCH_PROTECTION: value });
    assert.notEqual(r.status, 0, JSON.stringify(value));
    assert.match(r.stderr, /polvo: you tried to update 'main'\./, JSON.stringify(value));
  }
});

test("pre-push: POLVO_BRANCH_PROTECTION=off keeps the other rules", () => {
  const dir = repoWithRemote("hook-off-rules", "main");
  const off = { POLVO_BRANCH_PROTECTION: "off" };
  // A tag, a delete of a branch polvo did not make, a rewrite of the default branch.
  git(dir, "tag", "v1");
  let r = push(dir, "refs/tags/v1", off);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /polvo: agents do not push tags\./);
  r = push(dir, ":main", off);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /polvo: 'main' is not a branch polvo made/);
  r = push(dir, "HEAD:main", off);
  assert.equal(r.status, 0, r.stderr);
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  git(dir, "commit", "-q", "--allow-empty", "-m", "other");
  r = push(dir, "+HEAD:main", off);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /polvo: 'main' is not a branch polvo made/);
  // A secret-looking file and a workflow change.
  git(dir, "fetch", "-q", "origin");
  git(dir, "reset", "-q", "--hard", "origin/main");
  writeFileSync(path.join(dir, ".env"), "X=1\n");
  mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(path.join(dir, ".github/workflows/ci.yml"), "on: push\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "secret and workflow");
  r = push(dir, "HEAD:main", off);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /polvo: this push adds \.env, which looks like a secret/);
  assert.match(r.stderr, /polvo: this push changes workflow files \(\.github\/workflows\/ci\.yml\)/);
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
