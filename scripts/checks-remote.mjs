// checks-remote: runs `pnpm checks` (scripts/checks.mjs) for a commit on a check host
// (deploy/checks/), from a laptop with ssh access to it. It pushes the commit and its base into
// the host's mirror over ssh (the host holds no GitHub credential: the commits arrive this way),
// starts the launcher there detached, and prints the run id and where its result is. Nothing is
// built or tested on this machine.
//
//   node scripts/checks-remote.mjs --scope step [--ref HEAD] [--base origin/dev]
//   node scripts/checks-remote.mjs --scope full --ref feat/x --base origin/dev --wait
//   node scripts/checks-remote.mjs --all --ref origin/dev       everything (by hand only)
//   node scripts/checks-remote.mjs result <run-id> [--wait]     exit code and summary of a run
//   node scripts/checks-remote.mjs status                       the host's slots and runs
//
//   --ref REF      the commit to check (default HEAD): a branch, a remote branch or a commit,
//                  pushed or not; local changes that are not committed are not checked
//   --base REF     what it changed since (default origin/dev): the merge base with it
//   --scope S      step (a flow step: changed packages' tests on SQLite, narrowed in engine, api
//                  and web) or full (default: both databases, every test file of the changed
//                  packages; once on the merged flow branch)
//   --host NAME    a host from the hosts file (default: its "default"; "auto" also tries its
//                  "overflow" host for a step when every slot of the default is busy)
//   --limit P      the run's --limit (default: the host's "limit", else the host's own default)
//   --wait         wait for the run's end, print its summary, exit with its exit code
//   -- …           more checks.mjs options (--only engine, --backends sqlite, --cap 4, …)
//
// Hosts file: ~/.config/polvo-checks/hosts.json (or POLVO_CHECK_HOSTS); addresses stay out of git
// (the owner's are in docs/private/hosts.md, not committed):
//   { "default": "main", "overflow": "small",
//     "hosts": { "main":  { "ssh": "user@host", "sudo": true },
//                "small": { "ssh": "root@host", "runAs": "owner", "scopes": ["step"],
//                           "limit": "50%" } } }
//   ssh      the ssh destination; `sudo`: run the launcher with sudo (a non-root login)
//   runAs    the mirror's owner, when the login is another user (root): git runs as that user
//   scopes   the scopes the host takes (default both); limit: the default --limit there
//
// Exit code: 0 started (with --wait: the run's exit code), 2 bad usage or a refused start.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SELF = fileURLToPath(import.meta.url);
/** Where the launcher keeps the mirror and the runs (deploy/checks/setup.sh). */
export const MIRROR = "/opt/polvo/checks/mirror.git";
export const RUNS = "/opt/polvo/checks/out/runs";
const POLL_MS = 15_000;

const USAGE = readFileSync(SELF, "utf8")
  .split("\n")
  .filter((l) => l.startsWith("//"))
  .slice(0, 22)
  .map((l) => l.replace(/^\/\/ ?/, ""))
  .join("\n");

/** Single-quotes a word for the remote shell when it needs it. */
export const quote = (a) => (/^[\w@%/.:=,+-]+$/.test(a) ? a : `'${String(a).replaceAll("'", "'\\''")}'`);

/** The hosts file, checked: { default, overflow, hosts: { name: { ssh, sudo, runAs, scopes, limit } } }. */
export function readHosts(text) {
  const c = JSON.parse(text);
  if (!c || typeof c.hosts !== "object") throw new Error("the hosts file has no \"hosts\"");
  for (const [name, h] of Object.entries(c.hosts)) {
    if (typeof h.ssh !== "string" || !/^[\w.@-]+$/.test(h.ssh))
      throw new Error(`host ${name}: "ssh" must be user@host`);
    if (h.runAs !== undefined && !/^[a-z_][a-z0-9_-]*$/.test(h.runAs))
      throw new Error(`host ${name}: "runAs" must be a user name`);
    for (const s of h.scopes ?? ["step", "full"])
      if (s !== "step" && s !== "full") throw new Error(`host ${name}: scope ${s}`);
  }
  if (c.default && !c.hosts[c.default]) throw new Error(`default host ${c.default} is not listed`);
  if (c.overflow && !c.hosts[c.overflow]) throw new Error(`overflow host ${c.overflow} is not listed`);
  return c;
}

/** Whether `host` takes a run of `scope` (--all counts as full). */
export const takes = (host, scope) => (host.scopes ?? ["step", "full"]).includes(scope);

/**
 * The host for a run: the named one, or with "auto" the default, unless the run is a step, the
 * default has no free slot (`free(name)` → boolean) and the overflow host has one.
 */
export function pickHost(config, name, scope, free = () => true) {
  const want = name === "auto" || !name ? config.default : name;
  if (!want || !config.hosts[want]) throw new Error(`no host ${want ?? "(none: pass --host)"}`);
  if (name === "auto" && scope === "step" && config.overflow && !free(want)) {
    const over = config.overflow;
    if (takes(config.hosts[over], scope) && free(over)) return over;
  }
  if (!takes(config.hosts[want], scope))
    throw new Error(`host ${want} takes ${config.hosts[want].scopes.join(", ")} runs only, not ${scope}`);
  return want;
}

/** git's --receive-pack / --upload-pack for a host whose mirror is another user's. */
export function packOptions(host) {
  if (!host.runAs) return [];
  return [
    `--receive-pack=runuser -u ${host.runAs} -- git-receive-pack`,
    `--upload-pack=runuser -u ${host.runAs} -- git-upload-pack`,
  ];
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

/** Whether a host has a free slot (the launcher's --status). */
function hasFreeSlot(host) {
  const r = ssh(host, `${host.sudo ? "sudo -n " : ""}polvo-checks --status`);
  return r.status === 0 && /: free$/m.test(r.stdout);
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
      base: { type: "string", default: "origin/dev" },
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
    const name = values.host && values.host !== "auto" ? values.host : config.default;
    const host = config.hosts[name];
    if (!host) throw new Error(`no host ${name}`);
    if (cmd === "status") {
      const r = ssh(host, `${host.sudo ? "sudo -n " : ""}polvo-checks --status`);
      process.stdout.write(`${name}\n${r.stdout}${r.stderr}`);
      return r.status ?? 1;
    }
    if (rest.length !== 1) throw new Error("result <run-id>");
    const code = await result(host, rest[0], { wait: values.wait });
    return code ?? 0;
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
  const base = values.all ? null : git("rev-parse", "--verify", "--end-of-options", `${values.base}^{commit}`);
  if (scope === "step" && !knowsScope(git("show", `${sha}:scripts/checks.mjs`)))
    throw new Error(
      `${values.ref}'s scripts/checks.mjs has no --scope (older than step checks): merge the branch that brought it, or run --scope full`,
    );
  const free = (name) => hasFreeSlot(config.hosts[name]);
  const name = pickHost(config, values.host ?? (config.overflow ? "auto" : config.default), scope, free);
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
    `checks ${id} on ${name}: ${values.ref} (${subject}), scope ${scope}${values.all ? " (--all)" : `, base ${values.base} (${base.slice(0, 12)})`}\n` +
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
