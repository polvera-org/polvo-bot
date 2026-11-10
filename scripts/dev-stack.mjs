#!/usr/bin/env node
// The development stack on this Mac, in one command (docs/dev.md).
//
//   node scripts/dev-stack.mjs          start: Postgres check, .env, migrations, API, web, landing
//   node scripts/dev-stack.mjs stop     stop exactly what `start` started (by pid file)
//   node scripts/dev-stack.mjs status   what is running
//
// Run `pnpm install && pnpm build` first: the API runs from apps/api/dist.
// Idempotent: a process whose pid file points at a live process is not started again.
// Logs and pid files live in .dev/ (git-ignored). The generated apps/api/.env is never printed
// and never committed (.gitignore: `.env`).
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV = path.join(ROOT, ".dev");
const ENV_FILE = path.join(ROOT, "apps/api/.env");
const ENV_EXAMPLE = path.join(ROOT, "apps/api/.env.example");
const CONTAINER = "polvo-pg";
const DB = "polvo";
const DATA_DIR = path.join(homedir(), ".polvo-dev");

const PORTS = { api: 4420, mcp: 4421, pages: 4430, web: 4410, www: 4400 };

/** The values written into a fresh apps/api/.env; everything else keeps the example's (empty) value. */
const ENV_VALUES = () => ({
  DATABASE_URL: `postgres://polvo:polvo@127.0.0.1:5440/${DB}`,
  POLVO_DATA_DIR: DATA_DIR,
  // `localhost` everywhere, so the session cookie set by the app (4410) also reaches pages (4430).
  POLVO_PUBLIC_URL: `http://localhost:${PORTS.web}`,
  POLVO_PAGES_URL: `http://localhost:${PORTS.pages}`,
  POLVO_HOST: "127.0.0.1",
  POLVO_PORT: String(PORTS.api),
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
  CREDENTIALS_MASTER_KEY: randomBytes(32).toString("hex"),
  POLVO_ISOLATION: "none",
  POLVO_LOG_LEVEL: "info",
});

const SERVICES = [
  {
    name: "api",
    port: PORTS.api,
    url: `http://127.0.0.1:${PORTS.api}/health`,
    cwd: path.join(ROOT, "apps/api"),
    cmd: process.execPath,
    args: [`--env-file=${ENV_FILE}`, "dist/main.js"],
    env: {},
  },
  {
    name: "web",
    port: PORTS.web,
    url: `http://localhost:${PORTS.web}/`,
    cwd: path.join(ROOT, "apps/web"),
    cmd: path.join(ROOT, "apps/web/node_modules/.bin/vite"),
    args: [],
    // The real API through Vite's proxy; 127.0.0.1 because the API binds IPv4 loopback only.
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
  },
];

const say = (s) => process.stdout.write(`${s}\n`);
const fail = (s) => {
  process.stderr.write(`dev-stack: ${s}\n`);
  process.exit(1);
};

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

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function ensurePostgres() {
  let state;
  try {
    state = docker("inspect", "-f", "{{.State.Running}}", CONTAINER);
  } catch {
    fail(`the container ${CONTAINER} does not exist. This script never creates one; see docs/dev.md.`);
  }
  if (state !== "true") {
    say(`starting the existing container ${CONTAINER}`);
    docker("start", CONTAINER);
  }
  for (let i = 0; i < 30; i++) {
    try {
      docker("exec", CONTAINER, "pg_isready", "-U", "polvo", "-q");
      break;
    } catch {
      execFileSync("sleep", ["1"]);
    }
  }
  const exists = docker("exec", CONTAINER, "psql", "-U", "polvo", "-d", "postgres", "-tAc", `select 1 from pg_database where datname = '${DB}'`);
  if (exists !== "1") {
    say(`creating the database ${DB}`);
    docker("exec", CONTAINER, "createdb", "-U", "polvo", DB);
  }
}

function ensureEnv() {
  if (existsSync(ENV_FILE)) return;
  const values = ENV_VALUES();
  const lines = readFileSync(ENV_EXAMPLE, "utf8")
    .split("\n")
    .map((line) => {
      const m = /^([A-Z0-9_]+)=/.exec(line);
      return m && m[1] in values ? `${m[1]}=${values[m[1]]}` : line;
    });
  writeFileSync(ENV_FILE, lines.join("\n"), { mode: 0o600 });
  say("wrote apps/api/.env with fresh secrets (git-ignored; never printed)");
}

function ensureBuilt() {
  for (const f of ["apps/api/dist/main.js", "apps/api/dist/ops/cli.js"])
    if (!existsSync(path.join(ROOT, f))) fail(`${f} is missing: run \`pnpm install && pnpm build\` first.`);
  for (const s of SERVICES) if (!existsSync(s.cmd)) fail(`${s.cmd} is missing: run \`pnpm install\` first.`);
}

function migrate() {
  say("running migrations");
  execFileSync(process.execPath, [`--env-file=${ENV_FILE}`, path.join(ROOT, "apps/api/bin/polvo.mjs"), "migrate"], {
    cwd: ROOT,
    stdio: "inherit",
  });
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
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function portBusy(port) {
  for (const host of ["127.0.0.1", "localhost"]) {
    try {
      await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(1000) });
      return true;
    } catch (err) {
      if (err.name === "TimeoutError") return true;
    }
  }
  return false;
}

async function startOne(s) {
  const pid = readPid(s.name);
  if (pid && alive(pid)) {
    say(`${s.name.padEnd(4)} already running (pid ${pid})`);
    return;
  }
  if (await portBusy(s.port)) fail(`port ${s.port} is taken by something this script did not start (lsof -i :${s.port}).`);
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
  if (!(await waitFor(s.url, s.name === "api" ? 60_000 : 30_000)))
    fail(`${s.name} did not come up on port ${s.port}; see .dev/${s.name}.log. Stop with \`pnpm dev:stack:stop\`.`);
  say(`${s.name.padEnd(4)} started (pid ${child.pid})`);
}

async function start() {
  mkdirSync(DEV, { recursive: true });
  ensureBuilt();
  ensurePostgres();
  ensureEnv();
  mkdirSync(DATA_DIR, { recursive: true });
  migrate();
  for (const s of SERVICES) await startOne(s);
  say("");
  say(`landing   http://localhost:${PORTS.www}`);
  say(`app       http://localhost:${PORTS.web}   (open this one; first visit runs setup)`);
  say(`api       http://127.0.0.1:${PORTS.api}   MCP proxy 127.0.0.1:${PORTS.mcp}`);
  say(`pages     http://localhost:${PORTS.pages}`);
  say(`logs      .dev/{api,web,www}.log`);
  say("stop      pnpm dev:stack:stop");
}

async function stop() {
  for (const s of [...SERVICES].reverse()) {
    const pid = readPid(s.name);
    if (!pid) continue;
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
        say(`${s.name.padEnd(4)} killed (pid ${pid}) after 20 s`);
      } else say(`${s.name.padEnd(4)} stopped (pid ${pid})`);
    }
    rmSync(pidFile(s.name), { force: true });
  }
}

function status() {
  for (const s of SERVICES) {
    const pid = readPid(s.name);
    say(`${s.name.padEnd(4)} ${pid && alive(pid) ? `running (pid ${pid})` : "stopped"}  port ${s.port}`);
  }
}

/**
 * Back to a fresh install: stops the stack, empties the database and removes the data folder.
 * Deletes the owner account and everything the agents made, so it only runs with `--yes`.
 */
async function reset() {
  if (!process.argv.includes("--yes")) {
    say(`this deletes the owner account, every agent, chat, automation and page, and the folder ${DATA_DIR}.`);
    say("nothing was changed. To go ahead: pnpm dev:stack:reset --yes");
    return;
  }
  await stop();
  ensurePostgres();
  docker("exec", CONTAINER, "dropdb", "-U", "polvo", "--force", "--if-exists", DB);
  docker("exec", CONTAINER, "createdb", "-U", "polvo", DB);
  say(`emptied the database ${DB}`);
  if (existsSync(DATA_DIR)) {
    // Published page versions are stored read-only, so make the folder writable before removing it.
    execFileSync("chmod", ["-R", "u+w", DATA_DIR]);
    rmSync(DATA_DIR, { recursive: true, force: true });
    say(`removed ${DATA_DIR}`);
  }
  say("fresh install ready. Start it with: pnpm dev:stack");
}

const cmd = process.argv[2] ?? "start";
if (cmd === "start") await start();
else if (cmd === "stop") await stop();
else if (cmd === "status") status();
else if (cmd === "reset") await reset();
else fail(`unknown command "${cmd}" (start, stop, status, reset)`);
