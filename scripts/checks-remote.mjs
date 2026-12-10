// checks-remote: runs `pnpm checks` (scripts/checks.mjs) for a commit on a check host
// (deploy/checks/), from a laptop with ssh access to it. It pushes the commit and its base into
// the host's mirror over ssh (the host holds no GitHub credential: the commits arrive this way),
// starts the launcher there detached, and prints the run id and where its result is. Nothing is
// built or tested on this machine.
//
//   node scripts/checks-remote.mjs --scope step [--ref HEAD] [--base origin/v0.5.0]
//   node scripts/checks-remote.mjs --scope full --ref feat/x --base origin/v0.5.0 --wait
//   node scripts/checks-remote.mjs --all --ref origin/v0.5.0    everything (by hand only)
//   node scripts/checks-remote.mjs result <run-id> [--wait]     exit code and summary of a run
//   node scripts/checks-remote.mjs status                       the host's slots and runs
//   node scripts/checks-remote.mjs isolation [--ref HEAD] [--wait]
//                                  the isolation suites (scripts/test-isolation.mjs) for a commit,
//                                  one run at a time per host; `result` reads it like a check
//
//   --ref REF      the commit to check (default HEAD): a branch, a remote branch or a commit,
//                  pushed or not; local changes that are not committed are not checked
//   --base REF     what it changed since (default origin/<default branch>, the version branch)
//   --scope S      step (a flow step: changed packages' tests on SQLite, narrowed in engine, api
//                  and web) or full (default: both databases, every test file of the changed
//                  packages; once on the merged flow branch)
//   --host NAME    a host from the hosts file (default: its "default"); another one only by hand,
//                  as a fallback when the default host is kept idle
//   --limit P      the run's --limit (default: the host's "limit", else the host's own default)
//   --wait         wait for the run's end, print its summary, exit with its exit code
//   -- …           more checks.mjs options (--only engine, --backends sqlite, --cap 4, …)
//
// Hosts file: ~/.config/polvo-checks/hosts.json (or POLVO_CHECK_HOSTS); addresses stay out of git
// (the owner's are in docs/private/hosts.md, not committed):
//   { "default": "main",
//     "hosts": { "main":     { "ssh": "user@host", "sudo": true },
//                "fallback": { "ssh": "root@host", "runAs": "owner", "limit": "50%" } } }
//   ssh      the ssh destination; `sudo`: run the launcher with sudo (a non-root login)
//   runAs    the mirror's owner, when the login is another user (root): git pushes as that user
//   limit    the default --limit there
//   isolationSubnet  a free a.b.c.0/24 for the isolation project's network, where the default
//            (172.30.48.0/24) is in use on that host
//
// isolation: the suites need Docker (privileged containers, the firewall), which the launcher's
// checks user must never have. So they run as the ssh login (in the docker group), not through
// polvo-checks: a systemd unit polvo-isolation-<id> in the checks' slice, its own clone of the
// mirror in /opt/polvo/isolation/repo, its own lock there (the Compose project and host ports are
// fixed: two at once would collide), output in the same runs folder as the checks.
//
// Exit code: 0 started (with --wait: the run's exit code), 2 bad usage or a refused start.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { defaultBranch, gitIn } from "./default-branch.mjs";

const SELF = fileURLToPath(import.meta.url);
/** Where the launcher keeps the mirror and the runs (deploy/checks/setup.sh). */
export const MIRROR = "/opt/polvo/checks/mirror.git";
export const RUNS = "/opt/polvo/checks/out/runs";
const POLL_MS = 15_000;

const USAGE = readFileSync(SELF, "utf8")
  .split("\n")
  .filter((l) => l.startsWith("//"))
  .slice(0, 25)
  .map((l) => l.replace(/^\/\/ ?/, ""))
  .join("\n");

/** Single-quotes a word for the remote shell when it needs it. */
export const quote = (a) => (/^[\w@%/.:=,+-]+$/.test(a) ? a : `'${String(a).replaceAll("'", "'\\''")}'`);

/** The isolation runs' clone and lock (the ssh login's), and the checks' Node they use. */
export const ISOLATION = "/opt/polvo/isolation";
const NODE_BIN = "/opt/polvo/checks/node/bin";
const SUBNET = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.0\/24$/;

/** The hosts file, checked: { default, hosts: { name: { ssh, sudo, runAs, limit } } }. */
export function readHosts(text) {
  const c = JSON.parse(text);
  if (!c || typeof c.hosts !== "object") throw new Error("the hosts file has no \"hosts\"");
  for (const [name, h] of Object.entries(c.hosts)) {
    if (typeof h.ssh !== "string" || !/^[\w.@-]+$/.test(h.ssh))
      throw new Error(`host ${name}: "ssh" must be user@host`);
    if (h.runAs !== undefined && !/^[a-z_][a-z0-9_-]*$/.test(h.runAs))
      throw new Error(`host ${name}: "runAs" must be a user name`);
    if (h.isolationSubnet !== undefined && !SUBNET.test(h.isolationSubnet))
      throw new Error(`host ${name}: "isolationSubnet" must be a /24 like 172.31.48.0/24`);
  }
  if (c.default && !c.hosts[c.default]) throw new Error(`default host ${c.default} is not listed`);
  return c;
}

/** The host for a run: the named one, else the hosts file's default. */
export function pickHost(config, name) {
  const want = name ?? config.default;
  if (!want || !config.hosts[want]) throw new Error(`no host ${want ?? "(none: pass --host)"}`);
  return want;
}

/** git push's --receive-pack for a host whose mirror is another user's: the push runs as them. */
export function packOptions(host) {
  if (!host.runAs) return [];
  return [`--receive-pack=runuser -u ${host.runAs} -- git-receive-pack`];
}

/** The launcher's command line on the host. */
export function launcherCommand(host, { sha, base, scope, all, limit, extra = [] }) {
  const args = ["polvo-checks", "--ref", sha];
  if (all) args.push("--all");
  else args.push("--base", base);
  // full is checks.mjs's default: not passed, so a ref from before --scope still runs.
  if (scope === "step") args.push("--scope", "step");
  const lim = limit ?? host.limit;
  if (lim) args.push("--limit", lim);
  args.push(...extra, "--detach");
  return [...(host.sudo ? ["sudo", "-n"] : []), ...args].map(quote).join(" ");
}

/** The run id in the launcher's answer ("checks started … run <id>, unit …"). */
export function startedRun(output) {
  return /\brun (\d{8}-\d{6}-\d+)\b/.exec(output)?.[1] ?? /polvo-checks-(\d{8}-\d{6}-\d+)/.exec(output)?.[1] ?? null;
}

/**
 * An isolation run, inside its unit, as the ssh login, from a file (systemd expands variables and
 * specifiers in a unit's command line: it emptied a `${a%b}`): $1 the commit, $2 the run's folder, $3 the
 * subnet (empty: the script's default). Waits for the host's isolation lock, checks the commit out
 * in its own clone, installs, runs scripts/test-isolation.mjs, then writes summary.txt and
 * exit-code (last), as a check does.
 */
export const ISOLATION_RUNNER = `set -u
sha=$1 dir=$2 subnet=$3
exec >>"$dir/output.txt" 2>&1
start=$(date +%s)
finish() {
  trap - INT TERM HUP
  rm -f "$0"
  if [ "$1" = 0 ]; then verdict=GREEN; else verdict=RED; fi
  {
    echo "ISOLATION \${sha:0:12}: $verdict (exit $1) in $(( $(date +%s) - start )) s"
    # vitest colours its lines inside the container: without the colours for the summary.
    sed 's/\\x1b\\[[0-9;]*m//g' "$dir/output.txt" |
      grep -E '^(== |  (pass|FAIL)  |test:isolation |polvo-isolation: | FAIL )|^ +(Test Files|Tests) '
  } >"$dir/summary.txt"
  echo "$1" >"$dir/exit-code"
  exit "$1"
}
fail() { echo "polvo-isolation: $*"; finish 2; }
trap 'finish 130' INT TERM HUP
export PATH=${NODE_BIN}:/usr/local/bin:/usr/bin:/bin CI=1
exec 9>${ISOLATION}/lock
flock -n 9 || { echo "polvo-isolation: another isolation run holds the lock: waiting"; flock 9; }
repo=${ISOLATION}/repo
[ -d "$repo/.git" ] || git clone --quiet ${MIRROR} "$repo" || fail "cloning the mirror failed"
cd "$repo" || fail "no $repo"
git fetch --quiet origin "refs/polvo-checks/$sha" || fail "$sha is not in the mirror"
git -c advice.detachedHead=false checkout --quiet --force --detach "$sha" || fail "checkout of $sha failed"
git clean -ffdxq -e node_modules -e .turbo
echo "ref: $(git log --oneline -1)"
if [ -n "$subnet" ]; then
  grep -q POLVO_ISOLATION_SUBNET scripts/test-isolation.mjs ||
    fail "this commit's test-isolation.mjs has no POLVO_ISOLATION_SUBNET: merge the branch that brought it"
  export POLVO_ISOLATION_SUBNET=$subnet
fi
# A project a killed run left up (only ours: the project name is the script's).
if [ -n "$(docker ps -aq --filter label=com.docker.compose.project=polvo-isolation)" ]; then
  echo "polvo-isolation: removing the polvo-isolation project a stopped run left"
  node scripts/test-isolation.mjs --down
fi
# Never a network over a subnet this host already routes (the script's default is 172.30.48.0/24).
sub=\${POLVO_ISOLATION_SUBNET:-172.30.48.0/24}
routes=$(ip -4 -o route show match "\${sub%.0/24}.1") || fail "ip route failed"
used=$(printf '%s\\n' "$routes" | grep -v '^default')
[ -z "$used" ] || fail "$sub is in use on this host ($used): set isolationSubnet for it in the hosts file"
pnpm install --frozen-lockfile || fail "pnpm install failed"
node scripts/test-isolation.mjs
finish $?
`;

/**
 * Starts an isolation run, as the ssh login: $1 "1" to use sudo, $2 the commit, $3 the subnet,
 * $4 the runner. The run's folder belongs to the checks user (whose checks.mjs prunes old runs)
 * and is writable by the login's group; the runner's file is the login's alone.
 */
export const ISOLATION_START = `set -eu
umask 022
s=\${1:+sudo -n}
user=$(id -un) group=$(id -gn)
id=$(date +%Y%m%d-%H%M%S)-$$
dir=${RUNS}/$id
$s install -d -o "$user" -g "$group" -m 0755 ${ISOLATION}
$s install -d -o "$(stat -c %U ${RUNS})" -g "$group" -m 2775 "$dir"
runner=${ISOLATION}/run-$id.sh
printf '%s' "$4" >"$runner"
$s systemd-run --unit="polvo-isolation-$id" --uid="$user" --gid="$group" --slice=polvo_checks.slice \\
  --quiet --collect -p Nice=19 -p UMask=0022 -p RuntimeMaxSec=3600 \\
  /bin/bash "$runner" "$2" "$dir" "$3"
echo "isolation started: run $id, unit polvo-isolation-$id"
`;

/** The ssh command that starts an isolation run of a commit (pushed to the mirror first). */
export function isolationCommand(host, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${sha}: not a full commit id`);
  const subnet = host.isolationSubnet ?? "";
  const args = [ISOLATION_START, "polvo-isolation-start", host.sudo ? "1" : "", sha, subnet];
  return ["bash", "-c", ...args, ISOLATION_RUNNER].map(quote).join(" ");
}

/** Whether a commit's checks.mjs knows `--scope` (a step needs it). */
export const knowsScope = (src) => /\bscope: \{ type: "string"/.test(src);

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

const ssh = (host, command, opts = {}) =>
  spawnSync("ssh", ["-o", "BatchMode=yes", host.ssh, command], { encoding: "utf8", ...opts });

function hostsFile() {
  const file =
    process.env.POLVO_CHECK_HOSTS ?? path.join(os.homedir(), ".config", "polvo-checks", "hosts.json");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`no hosts file at ${file} (see the top of scripts/checks-remote.mjs)`);
  }
  return readHosts(text);
}

/** Prints a run's state; with `wait`, polls until it ends. Resolves to its exit code, or null. */
async function result(host, id, { wait }) {
  if (!/^\d{8}-\d{6}-\d+$/.test(id)) throw new Error(`${id}: not a run id`);
  const dir = `${RUNS}/${id}`;
  for (;;) {
    const r = ssh(host, `cat ${dir}/exit-code 2>/dev/null || echo running`);
    const state = r.stdout.trim();
    if (r.status === 0 && /^\d+$/.test(state)) {
      process.stdout.write(ssh(host, `cat ${dir}/summary.txt`).stdout);
      return Number(state);
    }
    if (r.status !== 0) throw new Error(`ssh ${host.ssh}: ${r.stderr.trim()}`);
    if (!wait) {
      process.stdout.write(`${id}: running\n${ssh(host, `tail -5 ${dir}/output.txt`).stdout}`);
      return null;
    }
    await new Promise((res) => setTimeout(res, POLL_MS));
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      ref: { type: "string", default: "HEAD" },
      base: { type: "string" },
      scope: { type: "string", default: "full" },
      host: { type: "string" },
      limit: { type: "string" },
      all: { type: "boolean", default: false },
      wait: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const config = hostsFile();
  const [cmd, ...rest] = positionals;
  if (cmd === "result" || cmd === "status") {
    const name = pickHost(config, values.host);
    const host = config.hosts[name];
    if (cmd === "status") {
      const lock = `${ISOLATION}/lock`;
      const r = ssh(
        host,
        `${host.sudo ? "sudo -n " : ""}polvo-checks --status; ` +
          `if [ -e ${lock} ] && ! flock -n ${lock} true; then echo "isolation: busy"; ` +
          `else echo "isolation: free"; fi; ` +
          `systemctl list-units 'polvo-isolation-*' --no-legend --plain | awk '{ print "run: " $1 }'`,
      );
      process.stdout.write(`${name}\n${r.stdout}${r.stderr}`);
      return r.status ?? 1;
    }
    if (rest.length !== 1) throw new Error("result <run-id>");
    const code = await result(host, rest[0], { wait: values.wait });
    return code ?? 0;
  }
  if (cmd === "isolation") {
    if (rest.length) throw new Error(`isolation takes no arguments (${rest.join(" ")})`);
    const sha = git("rev-parse", "--verify", "--end-of-options", `${values.ref}^{commit}`);
    const name = pickHost(config, values.host);
    const host = config.hosts[name];
    const push = spawnSync(
      "git",
      ["push", "--quiet", ...packOptions(host), `${host.ssh}:${MIRROR}`, `${sha}:refs/polvo-checks/${sha}`],
      { stdio: ["ignore", "inherit", "inherit"] },
    );
    if (push.status !== 0) throw new Error(`git push to ${name} failed`);
    const r = ssh(host, isolationCommand(host, sha));
    const id = startedRun(r.stdout);
    if (r.status !== 0 || !id) {
      process.stderr.write(r.stdout + r.stderr);
      throw new Error(`the isolation run on ${name} did not start`);
    }
    process.stdout.write(
      `isolation ${id} on ${name}: ${values.ref} (${git("log", "--format=%h %s", "-1", sha)})\n` +
        `  result:   node scripts/checks-remote.mjs result ${id} --host ${name} [--wait]\n` +
        `  follow:   ssh ${host.ssh} tail -f ${RUNS}/${id}/output.txt\n` +
        `  stop:     ssh ${host.ssh} sudo systemctl stop polvo-isolation-${id}\n`,
    );
    if (!values.wait) return 0;
    return (await result(host, id, { wait: true })) ?? 1;
  }
  // The rest of the positionals ("-- --only engine") pass through to checks.mjs.
  const extra = positionals;
  for (const a of extra)
    if (/^--(ref|base|scope|dir|lock|detach|inner)\b/.test(a))
      throw new Error(`${a}: set by this command`);
  const scope = values.all ? "full" : values.scope;
  if (scope !== "step" && scope !== "full") throw new Error(`--scope ${scope}: step or full`);
  if (values.all && values.scope === "step") throw new Error("--all is a full run: not with --scope step");
  if (values.limit && !/^(\d+(\.\d+)?%|priority)$/.test(values.limit))
    throw new Error(`--limit ${values.limit}: a share like 50%, or priority`);

  const sha = git("rev-parse", "--verify", "--end-of-options", `${values.ref}^{commit}`);
  // The default base is the current version branch (scripts/default-branch.mjs).
  const baseRef = values.all
    ? null
    : (values.base ?? `origin/${defaultBranch({ git: gitIn(process.cwd()), env: process.env })}`);
  const base = values.all ? null : git("rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`);
  if (scope === "step" && !knowsScope(git("show", `${sha}:scripts/checks.mjs`)))
    throw new Error(
      `${values.ref}'s scripts/checks.mjs has no --scope (older than step checks): merge the branch that brought it, or run --scope full`,
    );
  const name = pickHost(config, values.host);
  const host = config.hosts[name];

  // The commits into the mirror, under refs/polvo-checks/<sha> (the clones there fetch those).
  const refs = [sha, base].filter(Boolean).map((c) => `${c}:refs/polvo-checks/${c}`);
  const push = spawnSync(
    "git",
    ["push", "--quiet", ...packOptions(host), `${host.ssh}:${MIRROR}`, ...refs],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  if (push.status !== 0) throw new Error(`git push to ${name} failed`);

  const command = launcherCommand(host, { sha, base, scope, all: values.all, limit: values.limit, extra });
  const r = ssh(host, command);
  const id = startedRun(r.stdout);
  if (r.status !== 0 || !id) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`the launcher on ${name} did not start the run`);
  }
  const subject = git("log", "--format=%h %s", "-1", sha);
  process.stdout.write(
    `checks ${id} on ${name}: ${values.ref} (${subject}), scope ${scope}${values.all ? " (--all)" : `, base ${baseRef} (${base.slice(0, 12)})`}\n` +
      `  result:   node scripts/checks-remote.mjs result ${id} --host ${name} [--wait]\n` +
      `  or:       ssh ${host.ssh} cat ${RUNS}/${id}/exit-code ${RUNS}/${id}/summary.txt\n` +
      `  follow:   ssh ${host.ssh} tail -f ${RUNS}/${id}/output.txt\n`,
  );
  if (!values.wait) return 0;
  return (await result(host, id, { wait: true })) ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`checks-remote: ${err.message}\n`);
      process.exit(2);
    },
  );
}
