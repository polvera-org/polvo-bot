#!/usr/bin/env node
// The development stack, in one command (docs/dev.md). The API runs in the workspace container
// with POLVO_ISOLATION=users, the production path (design 7.1); the web app and the landing page
// run on the host with Vite.
//
//   node scripts/dev-stack.mjs          start: runtime check, secrets, image, the container stack
//                                       (workspace, db, test-db), the wall check, then web and www
//   node scripts/dev-stack.mjs stop     web and www (by pid file), then the containers (`down`,
//                                       volumes and image kept)
//   node scripts/dev-stack.mjs status   what is running, and where the database is published
//   node scripts/dev-stack.mjs check    the wall check again: as a run user, only the allowlist is
//                                       mounted and probes planted in the checkout stay invisible,
//                                       node/pnpm/git run; from the host, the container has no
//                                       bind but the allowlist's; `polvo verify`
//   node scripts/dev-stack.mjs restart  restart the API's container (after a migration, or when a
//                                       rebuild was missed: tools that save by rename defeat --watch)
//                                       After `pnpm install` or a new migration: stop, then start
//                                       (the mounted tree is written at start).
//   node scripts/dev-stack.mjs reset --yes
//                                       stop, then delete this stack's three volumes (data, harness
//                                       CLIs, database). Secrets and image are kept.
//   node scripts/dev-stack.mjs start --build
//                                       rebuild the image (target base) first, after a Dockerfile
//                                       or entrypoint change
//
// Run `pnpm install && pnpm build` first: the container runs the host's apps/api/dist, read-only.
// The first start builds the image's `base` target (several hundred MB, a few minutes).
//
// Only this stack's own objects are touched: Compose project `polvo-dev`, image `polvo-dev:base`,
// volumes `polvo-dev_*`. The old `polvo-pg` container is never started, stopped or removed; when it
// holds port 5440 this stack's database is published on another port and the move is explained.
// The Docker context is never changed: set DOCKER_CONTEXT or DOCKER_HOST to pick a runtime.
//
// Secrets (generated once, never printed) live in POLVO_DEV_STACK_DIR (default ~/.polvo-dev-stack,
// 0700), outside the checkout, so no run user can read them through the mount. Of the checkout, the
// container sees only what the API runs: an allowlist generated at every start
// (dev-stack-mounts.mjs). Logs of web and www: .dev/ (git-ignored).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkBinds,
  mountOverride,
  plan,
  plantProbes,
  staleTrees,
  writeTree,
} from "./dev-stack-mounts.mjs";
import { VOICE_COMPOSE, VOICE_PORT, voiceOn } from "./dev-stack-voice.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV = path.join(ROOT, ".dev");
const COMPOSE_DIR = path.join(ROOT, "deploy/workspace");
const STACK_DIR = path.resolve(
  process.env.POLVO_DEV_STACK_DIR || path.join(homedir(), ".polvo-dev-stack"),
);
const MOUNTS = path.join(STACK_DIR, "compose.mounts.yaml");
// The generated trees (dev-stack-mounts.mjs), one per distinct content.
const TREES = path.join(STACK_DIR, "mounts");
// Compose's own `.env` (interpolation) for this project: empty, so a product `.env` beside
// compose.yaml never leaks in.
const COMPOSE_ENV = path.join(STACK_DIR, "compose.env");
const LEGACY_ENV = path.join(ROOT, "apps/api/.env");
const MOUNT = "/opt/polvo/current";

const PROJECT = "polvo-dev";
const IMAGE = "polvo-dev";
const TAG = "base";
// Not the product's 172.30.44.0/24, not the isolation suite's 172.30.48.0/24.
const SUBNET = "172.30.46.0/24";
const GATEWAY = "172.30.46.1";
// Inside the image's baked ranges (Dockerfile), as the isolation suite's.
const AGENT_POOL = "61001-61008";
const UNTRUSTED_POOL = "62001-62004";
const PROBE_UID = 61001;
const LEGACY_PG = "polvo-pg";

const PORTS = { api: 4420, pages: 4430, voice: VOICE_PORT, web: 4410, www: 4400, pg: 5440 };

const HOST_SERVICES = [
  {
    name: "web",
    port: PORTS.web,
    url: `http://localhost:${PORTS.web}/`,
    cwd: path.join(ROOT, "apps/web"),
    cmd: path.join(ROOT, "apps/web/node_modules/.bin/vite"),
    args: [],
    // The real API through Vite's proxy, on the container's published port.
    env: { VITE_MOCK: "0", VITE_DEV_API_TARGET: `http://127.0.0.1:${PORTS.api}` },
  },
  {
    name: "www",
    port: PORTS.www,
    url: `http://localhost:${PORTS.www}/`,
    cwd: path.join(ROOT, "apps/www"),
    cmd: path.join(ROOT, "apps/www/node_modules/.bin/vite"),
    args: [],
    env: {},
    // The landing page is not part of the app: when its port is taken it is skipped, not fatal.
    optional: true,
  },
];

const args = process.argv.slice(2);
const say = (s) => process.stdout.write(`${s}\n`);
const fail = (s) => {
  process.stderr.write(`dev-stack: ${s}\n`);
  process.exit(1);
};

// ── Docker ──────────────────────────────────────────────────────────────────────────────────────

/** The environment every compose command of this project gets (interpolation of the two files). */
function composeEnv(pgPort) {
  const env = {
    ...process.env,
    POLVO_VERSION: TAG,
    POLVO_IMAGE: IMAGE,
    POLVO_BUILD: "dev",
    POLVO_CONFIG_DIR: STACK_DIR,
    POLVO_HOST_PORT: String(PORTS.api),
    POLVO_HOST_PAGES_PORT: String(PORTS.pages),
    POLVO_HOST_VOICE_PORT: String(PORTS.voice),
    POLVO_NET_SUBNET: SUBNET,
    POLVO_NET_GATEWAY: GATEWAY,
    POLVO_TRUSTED_PROXY: GATEWAY,
    POLVO_ISOLATION: "users",
    POLVO_DATA_VOLUME: `${PROJECT}_data`,
    POLVO_HARNESS_VOLUME: `${PROJECT}_harness`,
    POLVO_PG_VOLUME: `${PROJECT}_pgdata`,
    POLVO_MEMORY: process.env.POLVO_MEMORY ?? "4g",
    POLVO_DEV_PG_PORT: pgPort ?? String(PORTS.pg),
  };
  delete env.COMPOSE_PROJECT_NAME;
  delete env.COMPOSE_FILE;
  delete env.COMPOSE_PROFILES;
  return env;
}

/**
 * True while the stack's polvo.env sets POLVO_VOICE_URL: the voice listener runs, and its port is
 * published on 127.0.0.1 (compose.voice.yaml). Unset, 4440 is left alone.
 */
function voice() {
  const file = path.join(STACK_DIR, "polvo.env");
  return existsSync(file) && voiceOn(readFileSync(file, "utf8"));
}

/** `docker compose` arguments for this project; `mounts` adds the generated mount file. */
function compose(a, o = {}) {
  return [
    "compose",
    "-p",
    PROJECT,
    "--env-file",
    COMPOSE_ENV,
    "-f",
    path.join(COMPOSE_DIR, "compose.yaml"),
    // The development stack keeps Postgres: CONTRIBUTING.md's TEST_DATABASE_URL is its database.
    "-f",
    path.join(COMPOSE_DIR, "compose.postgres.yaml"),
    "-f",
    path.join(COMPOSE_DIR, "compose.dev.yaml"),
    // The voice listener's port, only while POLVO_VOICE_URL is set (docs/dev.md, "A first real call").
    ...(voice() ? ["-f", path.join(COMPOSE_DIR, VOICE_COMPOSE)] : []),
    ...(o.mounts ? ["-f", MOUNTS] : []),
    ...a,
  ];
}

/** Runs docker with output shown; returns the exit code. */
function run(a, env) {
  const r = spawnSync("docker", a, { cwd: ROOT, env, stdio: "inherit" });
  if (r.error) fail(`docker could not start: ${r.error.message}`);
  return r.status ?? 1;
}

/** Runs docker and captures it. */
function capture(a, env = process.env) {
  const r = spawnSync("docker", a, { cwd: ROOT, env, encoding: "utf8" });
  return {
    code: r.error ? 127 : (r.status ?? 1),
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
  };
}

/**
 * Docker Desktop, Colima, OrbStack or a Linux engine: whichever the current context (or
 * DOCKER_CONTEXT / DOCKER_HOST) names. Never changes the context. Needs Engine 25 (health check
 * start_interval) and Compose 2.17 (depends_on restart).
 */
function checkRuntime() {
  const which = spawnSync("docker", ["--version"], { encoding: "utf8" });
  if (which.error)
    fail(
      "no `docker` command. Install a container runtime: Docker Desktop, Colima (`brew install colima docker docker-compose`) or, on Linux, Docker Engine with the compose plugin.",
    );
  const ctx = process.env.DOCKER_HOST
    ? `DOCKER_HOST=${process.env.DOCKER_HOST}`
    : capture(["context", "show"]).out || "default";
  const v = capture(["version", "--format", "{{.Server.Version}}"]);
  if (v.code !== 0 || !v.out)
    fail(
      `no container runtime answers on ${ctx}. Start it (Docker Desktop: open the app; Colima: \`colima start\`; Linux: \`systemctl start docker\`). ` +
        "To use another runtime without changing your default: DOCKER_CONTEXT=<name> pnpm dev:stack (`docker context ls` lists them).",
    );
  if (Number(v.out.split(".")[0]) < 25)
    fail(`Docker Engine ${v.out} on ${ctx}: 25 or newer is needed.`);
  const c = capture(["compose", "version", "--short"]);
  if (c.code !== 0)
    fail(
      `Docker Compose v2 is missing on ${ctx} (\`docker compose version\` failed). Install the compose plugin.`,
    );
  const [maj, min] = c.out.replace(/^v/, "").split(".").map(Number);
  if (maj < 2 || (maj === 2 && min < 17)) fail(`Docker Compose ${c.out}: 2.17 or newer is needed.`);
  return { ctx, engine: v.out, compose: c.out };
}

/** The host port of a service of this project, or null when it is not running. */
function publishedPort(service, port) {
  const r = capture(compose(["port", service, String(port)]), composeEnv());
  const m = /:(\d+)$/.exec(r.out);
  return r.code === 0 && m ? Number(m[1]) : null;
}

function running(env) {
  const r = capture(compose(["ps", "--status", "running", "--format", "{{.Service}}"]), env);
  return new Set(r.code === 0 ? r.out.split("\n").filter(Boolean) : []);
}

// ── Host ports and processes ────────────────────────────────────────────────────────────────────

/** True when something accepts a connection on 127.0.0.1:<port> or [::1]:<port>. */
function portBusy(port) {
  const tryHost = (host) =>
    new Promise((resolve) => {
      const s = net.connect({ host, port });
      const done = (busy) => {
        s.destroy();
        resolve(busy);
      };
      s.setTimeout(1000, () => done(true));
      s.once("connect", () => done(true));
      s.once("error", () => done(false));
    });
  return Promise.all([tryHost("127.0.0.1"), tryHost("::1")]).then((r) => r.some(Boolean));
}

const pidFile = (name) => path.join(DEV, `${name}.pid`);
const logFile = (name) => path.join(DEV, `${name}.log`);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function readPid(name) {
  try {
    const pid = Number(readFileSync(pidFile(name), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

async function waitFor(url, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function startHost(s) {
  const pid = readPid(s.name);
  if (pid && alive(pid)) {
    say(`${s.name.padEnd(4)} already running (pid ${pid})`);
    return;
  }
  if (await portBusy(s.port)) {
    const msg = `port ${s.port} is taken by something this script did not start (lsof -i :${s.port}).`;
    if (!s.optional) fail(msg);
    say(`${s.name.padEnd(4)} skipped: ${msg}`);
    return;
  }
  const out = openSync(logFile(s.name), "a");
  const child = spawn(s.cmd, s.args, {
    cwd: s.cwd,
    env: { ...process.env, ...s.env },
    detached: true, // its own process group: `stop` signals the whole group
    stdio: ["ignore", out, out],
  });
  closeSync(out);
  writeFileSync(pidFile(s.name), String(child.pid));
  child.unref();
  if (!(await waitFor(s.url, 30_000)))
    fail(
      `${s.name} did not come up on port ${s.port}; see .dev/${s.name}.log. Stop with \`pnpm dev:stack:stop\`.`,
    );
  say(`${s.name.padEnd(4)} started (pid ${child.pid})`);
}

/** Stops a host process by pid file: its whole group, TERM then KILL after 20 s. */
async function stopHost(name) {
  const pid = readPid(name);
  if (!pid) return;
  if (alive(pid)) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
    const deadline = Date.now() + 20_000;
    while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    if (alive(pid)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* gone */
      }
      say(`${name.padEnd(4)} killed (pid ${pid}) after 20 s`);
    } else say(`${name.padEnd(4)} stopped (pid ${pid})`);
  }
  rmSync(pidFile(name), { force: true });
}

// ── Secrets and mounts, outside the checkout ────────────────────────────────────────────────────

/** KEY=value lines of an env file; the values are never printed. */
function readEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && m[2]) out[m[1]] = m[2];
  }
  return out;
}

/**
 * Writes the three env files once, 0600 in a 0700 folder. When apps/api/.env exists (the
 * by-hand `none` path), its two keys and optional service keys are carried over, so a database
 * moved from polvo-pg keeps its sessions and saved logins readable.
 */
function ensureSecrets() {
  mkdirSync(STACK_DIR, { recursive: true, mode: 0o700 });
  chmodSync(STACK_DIR, 0o700);
  writeFileSync(COMPOSE_ENV, "", { mode: 0o600 });
  const polvoEnv = path.join(STACK_DIR, "polvo.env");
  if (existsSync(polvoEnv)) return;
  const old = existsSync(LEGACY_ENV) ? readEnvFile(LEGACY_ENV) : {};
  const keep = (k, fresh) => (old[k] && old[k].length >= 32 ? old[k] : fresh);
  const carried = ["BETTER_AUTH_SECRET", "CREDENTIALS_MASTER_KEY"].filter(
    (k) => old[k]?.length >= 32,
  );
  const optional = [
    "POLVO_OPENROUTER_API_KEY",
    "POLVO_TAVILY_API_KEY",
    "POLVO_ROUTER_MODEL",
    "POLVO_ROUTER_FALLBACK",
  ].filter((k) => old[k]);
  const testPg = randomBytes(24).toString("hex");
  const files = {
    // The development database's password is the one CONTRIBUTING.md's TEST_DATABASE_URL uses.
    // It is published on the host's loopback only; run users cannot reach it.
    "postgres.env": "POSTGRES_PASSWORD=polvo\n",
    "test-postgres.env": `POSTGRES_PASSWORD=${testPg}\n`,
    "polvo.env": [
      "# Written by scripts/dev-stack.mjs, once. Edit it, then `pnpm dev:stack:stop && pnpm dev:stack`.",
      "# The template of every setting: apps/api/.env.example. Never commit or paste this file.",
      "DATABASE_URL=postgres://polvo:polvo@db:5432/polvo",
      `POLVO_TEST_PG_URL=postgres://postgres:${testPg}@127.0.0.1:5442/postgres`,
      // `localhost` everywhere, so the session cookie set by the app (4410) also reaches pages (4430).
      `POLVO_PUBLIC_URL=http://localhost:${PORTS.web}`,
      `POLVO_PAGES_URL=http://localhost:${PORTS.pages}`,
      `BETTER_AUTH_SECRET=${keep("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"))}`,
      `CREDENTIALS_MASTER_KEY=${keep("CREDENTIALS_MASTER_KEY", randomBytes(32).toString("hex"))}`,
      `POLVO_SETUP_TOKEN=${randomBytes(16).toString("hex")}`,
      "POLVO_MAX_RUNS=4",
      `POLVO_AGENT_POOL=${AGENT_POOL}`,
      `POLVO_UNTRUSTED_POOL=${UNTRUSTED_POOL}`,
      // The API refuses to start when its boot self-test of the walls fails.
      "POLVO_REQUIRE_ISOLATION=1",
      "POLVO_LOG_LEVEL=info",
      ...optional.map((k) => `${k}=${old[k]}`),
      "",
    ].join("\n"),
  };
  for (const [name, body] of Object.entries(files))
    writeFileSync(path.join(STACK_DIR, name), body, { mode: 0o600 });
  say(`wrote the stack's secrets to ${STACK_DIR} (0600; never printed)`);
  if (carried.length || optional.length)
    say(`  carried over from apps/api/.env: ${[...carried, ...optional].join(", ")}`);
}

/**
 * The mounts for this start: the allowlist tree (written, or reused when unchanged) and the live
 * binds over it. Fails when something the API needs is missing. Returns the tree's folder.
 */
function writeMounts() {
  let p;
  try {
    p = plan(ROOT);
  } catch (err) {
    fail(`cannot build the mount allowlist: ${err instanceof Error ? err.message : String(err)}`);
  }
  mkdirSync(TREES, { recursive: true, mode: 0o700 });
  const tree = writeTree(ROOT, p, TREES);
  writeFileSync(MOUNTS, mountOverride(ROOT, p, tree, MOUNT), { mode: 0o600 });
  say(
    `mounted in the container: ${p.files.length} files and ${p.links.length} dependency links (copied), ${p.binds.length} build folders (live); nothing else of the checkout`,
  );
  return tree;
}

// ── Checks ──────────────────────────────────────────────────────────────────────────────────────

/**
 * From the host: the workspace container's binds are exactly the override's, read-only (review
 * N3). The pool uid's walk only sees under /opt/polvo/current; a bind added elsewhere (a compose
 * file edited by hand) would not show there. `docker inspect` lists every mount with its source.
 */
function bindCheck(env) {
  const id = capture(compose(["ps", "-q", "workspace"]), env).out;
  const r = id ? capture(["inspect", "-f", "{{json .Mounts}}", id]) : null;
  let problems;
  try {
    if (!r || r.code !== 0) throw new Error(r?.err || "no workspace container");
    problems = checkBinds(JSON.parse(r.out), readFileSync(MOUNTS, "utf8"));
  } catch (err) {
    problems = [
      `the mounts could not be read: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  say(
    `  ${problems.length ? "FAIL" : "pass"}  the container's binds are the allowlist's, read-only`,
  );
  for (const p of problems) say(`        ${p}`);
  return problems.length === 0;
}

function ensureBuilt() {
  for (const f of [
    "apps/api/dist/main.js",
    "apps/api/dist/ops/cli.js",
    "packages/site-kit/dist/index.js",
  ])
    if (!existsSync(path.join(ROOT, f)))
      fail(`${f} is missing: run \`pnpm install && pnpm build\` first.`);
  for (const s of HOST_SERVICES)
    if (!existsSync(s.cmd)) fail(`${s.cmd} is missing: run \`pnpm install\` first.`);
}

/**
 * The database port: 5440 unless something else holds it. polvo-pg (the old development
 * Postgres) is detected and left alone; the move is explained.
 */
async function pickPgPort(env) {
  const legacy = capture(["inspect", "-f", "{{.State.Running}}", LEGACY_PG]);
  const ours = running(env).has("db") ? publishedPort("db", 5432) : null;
  if (ours) return String(ours);
  if (legacy.code === 0) {
    say(
      `note: the old development database container ${LEGACY_PG} exists (${legacy.out === "true" ? "running" : "stopped"}). This script never changes it.`,
    );
    say('      To move its data into this stack, see "Moving from polvo-pg" in docs/dev.md.');
  }
  if (await portBusy(PORTS.pg)) {
    say(
      `note: port ${PORTS.pg} is taken${legacy.out === "true" ? ` (by ${LEGACY_PG})` : ""}; this stack's database gets a free port (\`pnpm dev:stack:status\` shows it).`,
    );
    return "";
  }
  return String(PORTS.pg);
}

/** The API's host ports (two, three with voice on) must be free unless this stack holds them. */
async function checkApiPorts(env) {
  if (running(env).has("workspace")) return;
  const legacy = readPid("api");
  if (legacy && alive(legacy))
    fail(
      `a host API from the old dev-stack runs (pid ${legacy}): stop it with \`pnpm dev:stack:stop\`.`,
    );
  for (const p of [PORTS.api, PORTS.pages, ...(voice() ? [PORTS.voice] : [])])
    if (await portBusy(p))
      fail(
        `port ${p} is taken by something this script did not start (lsof -i :${p}). An installed polvo stack, or \`pnpm dev:api\`, uses it too.`,
      );
}

/**
 * As a pool uid: the mount holds only the allowlist and none of the probes planted in the checkout
 * just before (a file made after the start, one saved by rename, one in a package's src, a
 * hardlink: dev-harness review M1), no other uid's environment, node/pnpm/git run.
 */
function wallCheck(env) {
  say(`\n== as run user ${PROBE_UID}`);
  const probes = plantProbes(ROOT, randomBytes(4).toString("hex"));
  let pool;
  try {
    pool = run(
      compose([
        "exec",
        "-T",
        "-u",
        "root",
        "workspace",
        "/usr/bin/setpriv",
        `--reuid=${PROBE_UID}`,
        `--regid=${PROBE_UID}`,
        "--init-groups",
        "--no-new-privs",
        "--inh-caps=-all",
        "--bounding-set=-all",
        "--",
        "/usr/bin/env",
        "-i",
        "PATH=/usr/local/bin:/usr/bin:/bin",
        "HOME=/tmp",
        "NODE_DISABLE_COMPILE_CACHE=1",
        "node",
        `${MOUNT}/scripts/dev-stack-check.mjs`,
        MOUNT,
        ...probes.paths,
      ]),
      env,
    );
  } finally {
    probes.undo();
  }
  const binds = bindCheck(env);
  say("\n== polvo verify (the API's boot self-test of the walls, run again)");
  const verify = run(
    compose([
      "exec",
      "-T",
      "-u",
      "polvo",
      "workspace",
      "node",
      `${MOUNT}/apps/api/bin/polvo.mjs`,
      "verify",
    ]),
    env,
  );
  return pool === 0 && binds && verify === 0;
}

// ── Commands ────────────────────────────────────────────────────────────────────────────────────

async function start() {
  mkdirSync(DEV, { recursive: true });
  ensureBuilt();
  const rt = checkRuntime();
  say(`runtime: ${rt.ctx}, engine ${rt.engine}, compose ${rt.compose}`);
  ensureSecrets();
  const pgPort = await pickPgPort(composeEnv());
  const env = composeEnv(pgPort);
  await checkApiPorts(env);
  const tree = writeMounts();

  const haveImage = capture(["image", "inspect", `${IMAGE}:${TAG}`]).code === 0;
  if (!haveImage || args.includes("--build")) {
    say(`\n== image ${IMAGE}:${TAG} (target base; the first build takes a few minutes)`);
    if (run(compose(["build", "workspace"]), env) !== 0) fail("the image did not build.");
  }

  say(`\n== starting ${PROJECT} (workspace, db, test-db)`);
  // The whole project, never one service: test-db joins the workspace's namespace (spike S4).
  if (
    run(
      compose(["up", "-d", "--wait", "--wait-timeout", "240", "--remove-orphans"], {
        mounts: true,
      }),
      env,
    ) !== 0
  )
    fail(
      `the stack did not become healthy. Logs: docker compose -p ${PROJECT} logs workspace (or \`pnpm dev:stack:status\`).`,
    );

  // Trees of earlier starts: no container mounts them any more.
  for (const t of staleTrees(TREES, tree)) rmSync(t, { recursive: true, force: true });

  if (!wallCheck(env))
    fail("the wall check failed (above). The stack is up; stop it with `pnpm dev:stack:stop`.");

  say("");
  for (const s of HOST_SERVICES) await startHost(s);
  const pg = publishedPort("db", 5432);
  say("");
  say(`landing   http://localhost:${PORTS.www}`);
  say(`app       http://localhost:${PORTS.web}   (open this one; first visit runs setup)`);
  say(`api       http://127.0.0.1:${PORTS.api}   in the container, POLVO_ISOLATION=users`);
  say(`pages     http://localhost:${PORTS.pages}`);
  if (voice())
    say(`voice     http://127.0.0.1:${PORTS.voice}   ElevenLabs only; forward POLVO_VOICE_URL to it (tailscale funnel --bg ${PORTS.voice})`);
  say(`database  127.0.0.1:${pg ?? "?"} (user and password polvo)`);
  say(`setup     the code is POLVO_SETUP_TOKEN in ${path.join(STACK_DIR, "polvo.env")}`);
  say(`logs      docker compose -p ${PROJECT} logs -f workspace; .dev/{web,www}.log`);
  say("stop      pnpm dev:stack:stop");
}

async function stop() {
  for (const s of [...HOST_SERVICES].reverse()) await stopHost(s.name);
  // A host API the old dev-stack started, if one is still recorded.
  await stopHost("api");
  checkRuntime();
  if (run(compose(["down", "--remove-orphans", "--timeout", "30"]), composeEnv()) === 0)
    say(`${PROJECT}: containers removed (volumes and image kept)`);
}

async function status() {
  for (const s of HOST_SERVICES) {
    const pid = readPid(s.name);
    say(
      `${s.name.padEnd(4)} ${pid && alive(pid) ? `running (pid ${pid})` : "stopped"}  port ${s.port}`,
    );
  }
  checkRuntime();
  run(
    compose(["ps", "-a", "--format", "table {{.Service}}\t{{.Status}}\t{{.Ports}}"]),
    composeEnv(),
  );
  const pg = publishedPort("db", 5432);
  if (pg) say(`database 127.0.0.1:${pg}`);
}

async function check() {
  checkRuntime();
  const env = composeEnv();
  if (!running(env).has("workspace")) fail("the stack is not running: `pnpm dev:stack` first.");
  process.exitCode = wallCheck(env) ? 0 : 1;
}

async function restart() {
  checkRuntime();
  // `compose restart` brings test-db along (depends_on restart: true; spike S4).
  run(compose(["restart", "workspace"]), composeEnv());
}

/**
 * Back to a fresh install: stops everything, then deletes this project's three volumes. Deletes the
 * owner account and everything the agents made, so it only runs with `--yes`.
 */
async function reset() {
  const vols = ["data", "harness", "pgdata"].map((v) => `${PROJECT}_${v}`);
  if (!args.includes("--yes")) {
    say(
      `this deletes the owner account, every agent, chat, automation and page: the volumes ${vols.join(", ")}.`,
    );
    say("nothing was changed. To go ahead: pnpm dev:stack:reset --yes");
    return;
  }
  await stop();
  // `down -v` removes the volumes this project declares, and nothing else.
  if (run(compose(["down", "-v", "--remove-orphans"]), composeEnv()) !== 0)
    fail("could not remove the volumes.");
  const left = capture([
    "volume",
    "ls",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${PROJECT}`,
  ]).out;
  if (left) fail(`volumes left: ${left.split("\n").join(", ")}`);
  say(`removed ${vols.join(", ")}. Secrets in ${STACK_DIR} and the image are kept.`);
  say("fresh install ready. Start it with: pnpm dev:stack");
}

const cmd = args.find((a) => !a.startsWith("--")) ?? "start";
const commands = { start, stop, status, check, restart, reset };
if (!(cmd in commands)) fail(`unknown command "${cmd}" (${Object.keys(commands).join(", ")})`);
try {
  await commands[cmd]();
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
