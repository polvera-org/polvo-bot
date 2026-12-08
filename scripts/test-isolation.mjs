#!/usr/bin/env node
// `pnpm test:isolation`: the isolation suites, inside the workspace container, for real (design
// 7.4). Every other test stubs setpriv; these run the privilege drop, the per-uid firewall and the
// folder modes as the product does, on a Mac (Docker Desktop) and in CI (Linux Docker) alike.
//
//   node scripts/test-isolation.mjs              build, start, test, tear down
//   node scripts/test-isolation.mjs --keep       leave the stack up afterwards (to look around);
//                                                `node scripts/test-isolation.mjs --down` removes it
//   node scripts/test-isolation.mjs --no-build   skip the host build (apps/api/dist is current)
//   node scripts/test-isolation.mjs --no-image-build
//                                                use the image polvo-isolation:base as it is (CI
//                                                builds it beforehand with its layer cache)
//
// What it does, in order:
//   1. Builds the API and what it imports on the host (`turbo run build`): the container runs the
//      host's build from the read-only repository mount.
//   2. Writes throwaway env files (fresh random passwords) into a temporary folder, 0600.
//   3. Builds the image's `base` target and starts compose.yaml + compose.isolation.yaml as the
//      Compose project `polvo-isolation`, with its own host ports, subnet and volumes. Never the
//      product's (`polvo`) or the development stack's.
//   4. Checks the entrypoint refuses to start without the firewall (a container without NET_ADMIN,
//      and one without POLVO_AGENT_POOL), and starts with it.
//   5. Runs the suites inside the running workspace container as `polvo`, holding exactly the
//      capabilities the entrypoint gives the API (the same setpriv line as entrypoint.sh's last
//      one; a test compares the two processes), with POLVO_REQUIRE_ISOLATION=1 so a suite that
//      would skip fails instead. `exec` into the running container, not a `compose run` of a
//      second one (design 7.4 said run): the suites need the API's proxies, test-db (which lives
//      in the workspace's network namespace) and the firewall the entrypoint loaded at start.
//      Then, in the same container, agent-browser screenshots a page as a pool uid with no
//      capability (the browser under seccomp.json, issue #219).
//   6. Tears the project down with `down -v` (its own volumes and network only), also on failure
//      or Ctrl-C. On failure it first prints what is needed to debug from a CI log: the ruleset,
//      `id`, capabilities, kernel, container state and logs.
//
// Settings (environment): POLVO_PG_IMAGE (default compose.yaml's) for db and test-db;
// POLVO_ISOLATION_SUBNET, a free a.b.c.0/24 for the project's network (default 172.30.48.0/24).
// Needs Docker with Compose 2.17 or newer. Never changes the Docker context.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPOSE_DIR = path.join(ROOT, "deploy/workspace");
const PROJECT = "polvo-isolation";
const IMAGE = "polvo-isolation";
const TAG = "base";
// Host ports and subnet of this project alone: not the product's 4420/4430, not the development
// ports (4400-4430, 5440), not 47xx (W5's checks). A host whose own interfaces already use the
// subnet (the check box: Sandcrab's taps are 172.30.<n>.0/30) passes another /24 in
// POLVO_ISOLATION_SUBNET; the gateway is its .1.
const HOST_PORT = "4820";
const HOST_PAGES_PORT = "4830";
const SUBNET = process.env.POLVO_ISOLATION_SUBNET || "172.30.48.0/24";
const GATEWAY = SUBNET.replace(/\.0\/24$/, ".1");
// The pools the suites run as. Inside the image's baked ranges (Dockerfile), and leaving uids of
// those ranges outside the pool, which a test uses as "a uid the firewall does not know".
const AGENT_POOL = "61001-61008";
const UNTRUSTED_POOL = "62001-62004";
// The entrypoint's five ambient capabilities (entrypoint.sh, CAPS).
const CAPS = "+setuid,+setgid,+setpcap,+kill,+chown";
/**
 * The suites: package folder and vitest arguments. Exported for scripts/path-keys.mjs, which fails
 * when a folder here holds no test file.
 */
export const SUITES = [
  { dir: "packages/engine", args: ["test/isolation/"] },
  { dir: "packages/plugins/cursor", args: ["test/isolation/"] },
  { dir: "apps/api", args: ["--project", "api", "test/isolation/"] },
];

const args = new Set(process.argv.slice(2));
const say = (s) => process.stdout.write(`${s}\n`);
const warn = (s) => process.stderr.write(`test-isolation: ${s}\n`);

// Set by prepare(), when this file runs as a script: importing it (for SUITES) creates nothing.
let configDir;
let env;

function prepare() {
  configDir = mkdtempSync(path.join(tmpdir(), "polvo-isolation-"));
  env = {
    ...process.env,
    POLVO_VERSION: TAG,
    POLVO_IMAGE: IMAGE,
    POLVO_BUILD: "isolation",
    POLVO_CONFIG_DIR: configDir,
    POLVO_HOST_PORT: HOST_PORT,
    POLVO_HOST_PAGES_PORT: HOST_PAGES_PORT,
    POLVO_NET_SUBNET: SUBNET,
    POLVO_NET_GATEWAY: GATEWAY,
    POLVO_TRUSTED_PROXY: GATEWAY,
    POLVO_ISOLATION: "users",
    POLVO_DATA_VOLUME: `${PROJECT}_data`,
    POLVO_HARNESS_VOLUME: `${PROJECT}_harness`,
    POLVO_PG_VOLUME: `${PROJECT}_pgdata`,
    POLVO_MEMORY: process.env.POLVO_MEMORY ?? "3g",
  };
  // Compose reads `.env` beside compose.yaml; the variables above win over it, and nothing of a
  // developer's own stack settings may leak in.
  delete env.COMPOSE_PROJECT_NAME;
  delete env.COMPOSE_FILE;
}

const compose = (...a) => [
  "compose",
  "-p",
  PROJECT,
  "-f",
  path.join(COMPOSE_DIR, "compose.yaml"),
  "-f",
  path.join(COMPOSE_DIR, "compose.postgres.yaml"),
  "-f",
  path.join(COMPOSE_DIR, "compose.isolation.yaml"),
  ...a,
];

/** Runs a command with output shown; returns its exit code. */
function run(cmd, a, o = {}) {
  const r = spawnSync(cmd, a, {
    cwd: ROOT,
    env,
    stdio: o.input ? ["pipe", "inherit", "inherit"] : "inherit",
    input: o.input,
  });
  if (r.error) {
    warn(`${cmd} could not start: ${r.error.message}`);
    return 127;
  }
  return r.status ?? 1;
}

/** Runs a command and captures it. */
function capture(cmd, a) {
  const r = spawnSync(cmd, a, { cwd: ROOT, env, encoding: "utf8" });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function writeEnvFiles() {
  const pg = randomBytes(24).toString("hex");
  const testPg = randomBytes(24).toString("hex");
  const files = {
    "postgres.env": `POSTGRES_PASSWORD=${pg}\n`,
    "test-postgres.env": `POSTGRES_PASSWORD=${testPg}\n`,
    "polvo.env": [
      `DATABASE_URL=postgres://polvo:${pg}@db:5432/polvo`,
      `POLVO_TEST_PG_URL=postgres://postgres:${testPg}@127.0.0.1:5442/postgres`,
      `POLVO_PUBLIC_URL=http://localhost:${HOST_PORT}`,
      `POLVO_PAGES_URL=http://localhost:${HOST_PAGES_PORT}`,
      `BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
      `CREDENTIALS_MASTER_KEY=${randomBytes(32).toString("hex")}`,
      `POLVO_SETUP_TOKEN=${randomBytes(16).toString("hex")}`,
      "POLVO_MAX_RUNS=4",
      `POLVO_AGENT_POOL=${AGENT_POOL}`,
      `POLVO_UNTRUSTED_POOL=${UNTRUSTED_POOL}`,
      "POLVO_LOG_LEVEL=info",
      "",
    ].join("\n"),
  };
  for (const [name, body] of Object.entries(files))
    writeFileSync(path.join(configDir, name), body, { mode: 0o600 });
}

/**
 * polvo's TMPDIR tmpfs, exactly as compose.yaml mounts it (one source: read from that file). The
 * entrypoint refuses to start without it (review N7).
 */
function polvoTmpfs() {
  const m = /^\s*-\s*(\/run\/polvo-tmp:\S+)\s*$/m.exec(
    readFileSync(path.join(COMPOSE_DIR, "compose.yaml"), "utf8"),
  );
  if (!m) throw new Error("compose.yaml mounts no /run/polvo-tmp tmpfs");
  return m[1];
}

/** A container of the image started like the workspace, without the stack: the entrypoint alone. */
function entrypointRun(o) {
  const a = ["run", "--rm", "--init", "--cap-drop=ALL"];
  for (const c of o.caps) a.push(`--cap-add=${c}`);
  a.push(
    "--security-opt",
    "no-new-privileges:true",
    "--security-opt",
    `seccomp=${path.join(COMPOSE_DIR, "seccomp.json")}`,
  );
  a.push("--tmpfs", "/run:size=16m");
  if (o.tmpfs !== false) a.push("--tmpfs", polvoTmpfs());
  for (const [k, v] of Object.entries(o.env)) a.push("-e", `${k}=${v}`);
  a.push(...(o.mounts ?? []));
  a.push(
    `${IMAGE}:${TAG}`,
    "/bin/sh",
    "-c",
    `echo "started as $(id -un) POLVO_WORKSPACE=$POLVO_WORKSPACE"${o.then ? ` && ${o.then}` : ""}`,
  );
  return capture("docker", a);
}

/**
 * The entrypoint is the firewall's only gate: without NET_ADMIN (the table cannot load) or without
 * a pool (nothing to filter) it must refuse to run the command at all. A control with the full
 * set must start. Returns the failures.
 */
function entrypointChecks() {
  const full = ["SETUID", "SETGID", "SETPCAP", "KILL", "CHOWN", "NET_ADMIN"];
  const pool = { POLVO_AGENT_POOL: AGENT_POOL };
  const cases = [
    {
      name: "starts with the firewall loaded",
      caps: full,
      env: pool,
      ok: true,
      want: /started as polvo POLVO_WORKSPACE=container/,
    },
    {
      name: "refuses to start without NET_ADMIN (no firewall)",
      caps: full.filter((c) => c !== "NET_ADMIN"),
      env: pool,
      ok: false,
      want: /nft -c failed|could not load the table/,
    },
    {
      name: "refuses to start without POLVO_AGENT_POOL",
      caps: full,
      env: {},
      ok: false,
      want: /POLVO_AGENT_POOL must look like/,
    },
    {
      name: "refuses to start without its TMPDIR tmpfs",
      caps: full,
      env: pool,
      tmpfs: false,
      ok: false,
      want: /\/run\/polvo-tmp is not a tmpfs mount/,
    },
    {
      // A server install binds the host folder, which install.sh makes root 0755 (finding 1 of
      // the rc.1 live QA): polvo must own it after the start, or no harness CLI installs.
      name: "gives a root-owned harness root to polvo",
      caps: full,
      env: pool,
      mounts: ["--tmpfs", "/opt/polvo-harness:mode=0755,uid=0,gid=0"],
      then: 'mkdir /opt/polvo-harness/probe && echo "harness writable by $(id -un)"',
      ok: true,
      want: /harness writable by polvo/,
    },
    {
      name: "drops a POLVO_WORKSPACE passed in from outside when it refuses",
      caps: full.filter((c) => c !== "NET_ADMIN"),
      env: { ...pool, POLVO_WORKSPACE: "container" },
      ok: false,
      want: /nft -c failed|could not load the table/,
    },
  ];
  const failures = [];
  for (const c of cases) {
    const r = entrypointRun(c);
    const good =
      (r.code === 0) === c.ok && c.want.test(r.out) && (c.ok || !/started as/.test(r.out));
    say(`  ${good ? "pass" : "FAIL"}  entrypoint ${c.name} (exit ${r.code})`);
    if (!good) {
      failures.push(c.name);
      say(
        r.out
          .trim()
          .split("\n")
          .map((l) => `        ${l}`)
          .join("\n"),
      );
    }
  }
  return failures;
}

/** The suites, inside the workspace container, as polvo with the API's capabilities. */
function suites() {
  const script = [
    "umask 0007",
    "status=0",
    ...SUITES.map(
      (s) =>
        `echo; echo "== ${s.dir}"; (cd /opt/polvo/current/${s.dir} && node node_modules/vitest/vitest.mjs run --configLoader runner --no-cache ${s.args.join(" ")}) || status=1`,
    ),
    "exit $status",
  ].join("\n");
  return run(
    "docker",
    compose(
      "exec",
      "-T",
      "-e",
      "POLVO_WORKSPACE=container",
      "-e",
      "POLVO_REQUIRE_ISOLATION=1",
      "-e",
      "HOME=/var/lib/polvo",
      "-e",
      "CI=1",
      "workspace",
      "/usr/bin/setpriv",
      "--reuid=polvo",
      "--regid=polvo",
      "--init-groups",
      "--no-new-privs",
      `--inh-caps=-all,${CAPS}`,
      `--ambient-caps=-all,${CAPS}`,
      `--bounding-set=-all,${CAPS}`,
      "--",
      "/bin/bash",
      "-c",
      script,
    ),
  );
}

/**
 * The agents' browser (issue #219) as a run uses it: a pool uid with no capability, inside the
 * running workspace container (seccomp.json, cap_drop ALL, no-new-privileges, the firewall
 * loaded), computer-run PATH. agent-browser must render a page to a PNG. seccomp.json refuses
 * clone(CLONE_NEWPID), so Chromium's own sandbox cannot start: this holds the shim's --no-sandbox
 * to account. The /usr/local/bin link standard runs use must lead to the same shim.
 */
function browserCheck() {
  const uid = AGENT_POOL.split("-")[0];
  const script = [
    "set -eu",
    '[ "$(readlink -f /usr/local/bin/agent-browser)" = /opt/polvo/agent/bin/agent-browser ]',
    '[ "$(command -v agent-browser)" = /opt/polvo/agent/bin/agent-browser ]',
    "d=$(mktemp -d)",
    'export HOME="$d" TMPDIR="$d"',
    `trap 'agent-browser close >/dev/null 2>&1 || true; rm -rf "$d" /tmp/ab-${uid}-*' EXIT`,
    "agent-browser open 'data:text/html,<h1>ok</h1>'",
    'agent-browser screenshot "$d/ok.png"',
    "agent-browser close",
    `[ "$(head -c 8 "$d/ok.png" | od -An -tx1 | tr -d ' \\n')" = 89504e470d0a1a0a ]`,
    'echo "a PNG of $(stat -c %s "$d/ok.png") bytes, as uid $(id -u)"',
  ].join("\n");
  return run(
    "docker",
    compose(
      "exec",
      "-T",
      "-u",
      "root",
      "workspace",
      "/usr/bin/setpriv",
      `--reuid=${uid}`,
      `--regid=${uid}`,
      "--clear-groups",
      "--no-new-privs",
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--bounding-set=-all",
      "--",
      "/usr/bin/env",
      "-i",
      "PATH=/opt/polvo/agent/bin:/usr/local/bin:/usr/bin:/bin",
      "/bin/bash",
      "-c",
      script,
    ),
  );
}

function diagnostics() {
  say("\n== diagnostics");
  const sh = (title, a) => {
    say(`-- ${title}`);
    const r = capture("docker", a);
    say(r.out.trim() || "(nothing)");
  };
  sh("docker version", [
    "version",
    "--format",
    "client {{.Client.Version}}, server {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
  ]);
  sh("compose ps", compose("ps", "-a"));
  sh(
    "kernel, id, sysctls",
    compose(
      "exec",
      "-T",
      "workspace",
      "/bin/sh",
      "-c",
      "uname -a; id polvo; cat /proc/sys/fs/protected_hardlinks /proc/sys/net/ipv4/ip_local_port_range",
    ),
  );
  sh(
    "capabilities of every process",
    compose(
      "exec",
      "-T",
      "workspace",
      "/bin/sh",
      "-c",
      'for s in /proc/[0-9]*/status; do awk \'/^(Name|Uid|CapInh|CapPrm|CapEff|CapBnd|CapAmb|NoNewPrivs):/ {printf "%s ", $0} END {print ""}\' "$s"; done',
    ),
  );
  // As root: the entrypoint drops NET_ADMIN from the API's bounding set only, and a fresh exec as
  // root gets the container's configured capabilities (which include NET_ADMIN). Absolute path: the
  // exec's PATH has no sbin (the entrypoint uses /usr/sbin/nft too).
  sh(
    "ruleset",
    compose("exec", "-T", "-u", "root", "workspace", "/usr/sbin/nft", "list", "ruleset"),
  );
  sh("logs (last 80 lines)", compose("logs", "--no-color", "--tail", "80"));
}

function down() {
  say(`\n== removing the ${PROJECT} project (containers, network, its own volumes)`);
  run("docker", compose("down", "-v", "--remove-orphans", "--timeout", "10"));
}

function main() {
  if (args.has("--down")) {
    writeEnvFiles();
    down();
    return 0;
  }
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.0\/24$/.test(SUBNET)) {
    warn(`POLVO_ISOLATION_SUBNET ${SUBNET}: a /24 like 172.31.48.0/24`);
    return 2;
  }
  const v = capture("docker", ["compose", "version", "--short"]);
  if (v.code !== 0) {
    warn("needs Docker with Compose v2 (`docker compose version` failed).");
    return 2;
  }
  writeEnvFiles();
  if (!args.has("--no-build")) {
    say("== building the API on the host (the container runs this build)");
    if (run("pnpm", ["turbo", "run", "build", "--filter=@polvo/api..."]) !== 0) return 1;
  }
  if (!args.has("--no-image-build")) {
    say(`\n== image ${IMAGE}:${TAG} (target base)`);
    if (run("docker", compose("build", "workspace")) !== 0) return 1;
  } else if (capture("docker", ["image", "inspect", `${IMAGE}:${TAG}`]).code !== 0) {
    warn(`--no-image-build, but there is no image ${IMAGE}:${TAG}`);
    return 1;
  }

  let failed = false;
  let stackUp = false;
  const stop = () => {
    if (stackUp && !args.has("--keep")) down();
    process.exit(130);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    say("\n== entrypoint: refuses without its firewall");
    const ep = entrypointChecks();
    if (ep.length) failed = true;

    say(`\n== starting ${PROJECT}`);
    stackUp = true;
    if (run("docker", compose("up", "-d", "--wait", "--wait-timeout", "240")) !== 0) {
      warn("the stack did not become healthy");
      failed = true;
    } else {
      say("\n== suites, inside the workspace container");
      if (suites() !== 0) failed = true;
      say(
        `\n== agent-browser as pool uid ${AGENT_POOL.split("-")[0]}, inside the workspace container`,
      );
      if (browserCheck() !== 0) {
        warn("agent-browser could not screenshot a page as a pool user");
        failed = true;
      }
    }
    if (failed) diagnostics();
  } finally {
    if (stackUp && !args.has("--keep")) down();
    else if (stackUp)
      say(`\nLeft running (--keep). Remove with: node scripts/test-isolation.mjs --down`);
    rmSync(configDir, { recursive: true, force: true });
  }
  say(failed ? "\ntest:isolation FAILED" : "\ntest:isolation passed");
  return failed ? 1 : 0;
}

// Run as a script, not imported. realpath: a path through a symlink (macOS /tmp) still counts.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    prepare();
    process.exitCode = main();
  } catch (err) {
    warn(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
