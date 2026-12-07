// pnpm web:screenshot [route ...] [options]: screenshots apps/web in light and dark, wide and narrow,
// with agent-browser (issue #304). Starts the Vite dev server in mock mode on a free port of the
// run (or uses --url), forces the theme, saves PNGs, then closes the browser and stops Vite.
//
// The traps it handles:
// - Dark mode: apps/web stores its theme in localStorage (`polvo.theme`, `polvo.theme.picked`) and
//   defaults to light, which beats prefers-color-scheme (apps/web/src/state/theme.ts). So both the
//   browser's media and the stored theme are set, and each page is checked before it is shot.
// - Ports: an agent run may bind only $POLVO_PORT_BASE..+99 (packages/engine/src/runs/request.ts).
// - Memory: never `vite build` (it runs out of memory on a 2 GB box); the dev server gets a heap cap,
//   and both it and the browser are stopped at the end, on failure and on Ctrl-C too.
// - Viewport: `--color-scheme` relaunches the browser and loses the viewport; `set media` does not,
//   and the viewport is set after each page load anyway.
//
// Node built-ins only. Tests: scripts/web-screenshot.test.mjs (POLVO_WEBSHOT_ROOT points the dist
// check and the Vite start at a fake repo there).
import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const ROOT = process.env.POLVO_WEBSHOT_ROOT || path.resolve(path.dirname(SELF), "..");
const DEFAULT_OUT = "apps/web/test/screenshots";
const DEFAULT_PORT = 4410;
const RUN_PORTS = 100;
// 360 is the phone width apps/web's README and route DESIGN.md files check; 390 is kept as a shorthand.
const SHORTHAND = {
  1280: { w: 1280, h: 800 },
  390: { w: 390, h: 844 },
  360: { w: 360, h: 800 },
};
const THEMES = ["light", "dark"];
const DIST = [
  "packages/ui/dist",
  "packages/character/dist",
  "packages/shared/dist",
  "packages/base/dist",
];
const BUILD_CMD = "pnpm turbo run build --concurrency=1 --filter=@polvo/web^...";
const INSTALL_HINT =
  "install it without root with `bash deploy/agent/install-browser.sh` (it puts the command in ~/.local/bin)";
const HEAP_CAP = "--max-old-space-size=768";
const SERVE_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 15_000;

const USAGE = `Usage: pnpm web:screenshot [route ...] [options]

Screenshots apps/web with agent-browser: every route, in every theme and viewport. Starts the
Vite dev server in mock mode (signed in as the fixture owner, no API or database) unless --url is
given, and stops it and the browser when done. Routes default to /.

  --out <dir>            where the PNGs go (default ${DEFAULT_OUT}, gitignored)
                         named <route>-<theme>-<w>x<h>.png, e.g. settings-general-dark-360x800.png
  --url <origin>         shoot a server that is already running instead of starting Vite
  --port <n>             Vite's port (default: the first free one in $POLVO_PORT_BASE..+99, or ${DEFAULT_PORT}
                         when POLVO_PORT_BASE is unset; must lie in that range when it is set)
  --api <url>            run Vite against a real API (VITE_MOCK=0, VITE_DEV_API_TARGET=<url>)
  --widths <csv>         viewports, WxH (default 1280x800,360x800; 1280, 360 and 390 alone
                         also work, 390 meaning 390x844)
  --themes <csv>         light, dark or both (default light,dark)
  --full                 capture the full page, not only the viewport
  --wait-selector <css>  wait for this element after each load
  --wait-ms <n>          wait this long after each load (default 300)
  --allow-errors         report uncaught page errors without failing
  --help                 this help

Needs agent-browser on PATH: ${INSTALL_HINT}.
Never runs \`vite build\`.`;

class UsageError extends Error {}

/** Parses the command line. `env` gives POLVO_PORT_BASE and INIT_CWD (where pnpm was run). */
export function parseArgs(argv, env = process.env, root = ROOT) {
  const o = {
    routes: [],
    out: path.join(root, DEFAULT_OUT),
    url: null,
    port: null,
    api: null,
    viewports: [SHORTHAND[1280], SHORTHAND[360]],
    themes: [...THEMES],
    full: false,
    waitSelector: null,
    waitMs: 300,
    allowErrors: false,
    help: false,
  };
  const cwd = env.INIT_CWD || process.cwd();
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eq > 0) [arg, inline] = [arg.slice(0, eq), arg.slice(eq + 1)];
    const value = () => {
      if (inline !== null) return inline;
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case "--help":
      case "-h":
        o.help = true;
        break;
      case "--out":
        o.out = path.resolve(cwd, value());
        break;
      case "--url": {
        const v = value();
        let u;
        try {
          u = new URL(v);
        } catch {
          u = null;
        }
        if (!u || !/^https?:$/.test(u.protocol))
          throw new UsageError(`--url needs an http(s) origin, not "${v}"`);
        o.url = v.replace(/\/+$/, "");
        break;
      }
      case "--port": {
        const v = value();
        if (!/^\d+$/.test(v) || +v < 1 || +v > 65535)
          throw new UsageError(`--port needs a port number, not "${v}"`);
        o.port = +v;
        break;
      }
      case "--api":
        o.api = value();
        break;
      case "--widths":
        o.viewports = csv(value(), "--widths").map(viewportOf);
        break;
      case "--themes":
        o.themes = [...new Set(csv(value(), "--themes"))];
        for (const t of o.themes)
          if (!THEMES.includes(t)) throw new UsageError(`unknown theme "${t}" (light or dark)`);
        break;
      case "--full":
        o.full = true;
        break;
      case "--wait-selector":
        o.waitSelector = value();
        break;
      case "--wait-ms": {
        const v = value();
        if (!/^\d+$/.test(v))
          throw new UsageError(`--wait-ms needs a whole number of milliseconds, not "${v}"`);
        o.waitMs = +v;
        break;
      }
      case "--allow-errors":
        o.allowErrors = true;
        break;
      default:
        if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
        if (!arg.startsWith("/")) throw new UsageError(`route "${arg}" must start with /`);
        o.routes.push(arg);
    }
  }
  if (!o.routes.length) o.routes = ["/"];
  if (o.url && (o.api || o.port !== null))
    throw new UsageError("--url and --api/--port do not go together: --url uses a running server");
  const base = runPortBase(env);
  if (base !== null && o.port !== null && (o.port < base || o.port >= base + RUN_PORTS))
    throw new UsageError(
      `--port ${o.port} is outside this run's ports ${base}-${base + RUN_PORTS - 1} (POLVO_PORT_BASE)`,
    );
  return o;
}

function csv(v, flag) {
  const items = v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!items.length) throw new UsageError(`${flag} needs at least one value`);
  return items;
}

function viewportOf(v) {
  if (SHORTHAND[v]) return SHORTHAND[v];
  const m = /^(\d+)x(\d+)$/.exec(v);
  const vp = m && { w: +m[1], h: +m[2] };
  if (!vp || vp.w < 1 || vp.h < 1 || vp.w > 8192 || vp.h > 8192)
    throw new UsageError(
      `bad viewport "${v}": give WxH, e.g. 1280x800 (1280, 360 and 390 alone also work)`,
    );
  return vp;
}

function runPortBase(env) {
  const v = env.POLVO_PORT_BASE;
  return v && /^\d+$/.test(v) ? +v : null;
}

/** `/settings/general` -> `settings-general`; `/` -> `root`. */
export function slugOf(route) {
  return (
    route
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "root"
  );
}

export function shotName(route, theme, { w, h }) {
  return `${slugOf(route)}-${theme}-${w}x${h}.png`;
}

/** The port Vite gets: --port, else the first free run port, else 4410. */
async function pickPort(port, env) {
  if (port !== null) return port;
  const base = runPortBase(env);
  if (base === null) return DEFAULT_PORT;
  for (let p = base; p < base + RUN_PORTS; p++) if (await portFree(p)) return p;
  throw new Error(`no free port in this run's ports ${base}-${base + RUN_PORTS - 1}`);
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

function onPath(cmd, env) {
  for (const dir of (env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, cmd);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** Answers anything at `url` (any HTTP status counts unless `ok200`)? No keep-alive: fetch's pool
    would hold the process open for seconds after the run. */
function answers(url, ok200) {
  return new Promise((resolve) => {
    const req = (url.startsWith("https:") ? https : http).get(
      url,
      { agent: false, timeout: 2000 },
      (res) => {
        res.resume();
        resolve(ok200 ? res.statusCode === 200 : true);
      },
    );
    req.once("timeout", () => req.destroy());
    req.once("error", () => resolve(false));
  });
}

/** Starts Vite's dev server in apps/web, in its own process group, and waits for a 200. */
async function startVite(port, opts, env) {
  const missing = DIST.filter((d) => !existsSync(path.join(ROOT, d)));
  if (missing.length)
    throw new Error(
      `apps/web's dev server reads built workspace packages; missing ${missing.join(", ")}. Build them first: ${BUILD_CMD}`,
    );
  const web = path.join(ROOT, "apps/web");
  const viteJs = path.join(web, "node_modules/vite/bin/vite.js");
  if (!existsSync(viteJs))
    throw new Error(`Vite is not installed (${viteJs} is missing): run pnpm install`);
  const nodeOptions = !env.NODE_OPTIONS
    ? HEAP_CAP
    : /--max-old-space-size\b/.test(env.NODE_OPTIONS)
      ? env.NODE_OPTIONS
      : `${HEAP_CAP} ${env.NODE_OPTIONS}`;
  const viteEnv = { ...env, NODE_OPTIONS: nodeOptions, VITE_MOCK: opts.api ? "0" : "1" };
  if (opts.api) viteEnv.VITE_DEV_API_TARGET = opts.api;
  else delete viteEnv.VITE_DEV_API_TARGET;
  const child = spawn(
    process.execPath,
    [viteJs, "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      cwd: web,
      env: viteEnv,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let tail = "";
  const keep = (d) => (tail = (tail + d).slice(-4000));
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve(code ?? signal)),
  );
  const vite = { child, exited, tail: () => tail };
  let gone = null;
  void exited.then((c) => (gone = c));
  const url = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + SERVE_TIMEOUT_MS;
  for (;;) {
    if (gone !== null)
      throw Object.assign(
        new Error(`Vite exited (${gone}) before it served ${url}:\n${tail.trim()}`),
        { vite },
      );
    if (await answers(url, true)) return vite;
    if (Date.now() > deadline)
      throw Object.assign(
        new Error(`Vite did not serve ${url} within ${SERVE_TIMEOUT_MS / 1000} s:\n${tail.trim()}`),
        { vite },
      );
    await sleep(250);
  }
}

async function stopVite(vite) {
  if (!vite || vite.child.exitCode !== null || vite.child.signalCode !== null) return;
  const group = (sig) => {
    try {
      process.kill(-vite.child.pid, sig);
    } catch {
      /* already gone */
    }
  };
  group("SIGTERM");
  // The grace timer is cancelled once Vite is gone: a pending one would hold the process open.
  const grace = new AbortController();
  const done = await Promise.race([
    vite.exited.then(() => true),
    sleep(5000, false, { signal: grace.signal }).catch(() => true),
  ]);
  grace.abort();
  if (!done) {
    group("SIGKILL");
    await vite.exited;
  }
}

/** One agent-browser call in our session, with --json; throws on failure, returns `data`. Once
    `stopping()` is true it throws without spawning: a call after `close` would start a new browser
    that nothing stops. */
function browser(bin, session, stopping = () => false) {
  return (...args) =>
    new Promise((resolve, reject) => {
      if (stopping())
        return reject(new Error(`agent-browser ${args[0]}: not run, the browser is being closed`));
      const child = spawn(bin, ["--session", session, "--json", ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      child.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        const line = out.split("\n").findLast((l) => l.startsWith("{"));
        let res = null;
        try {
          res = line ? JSON.parse(line) : null;
        } catch {
          res = null;
        }
        if (code === 0 && res?.success) return resolve(res.data ?? {});
        const why = res?.error || err.trim() || out.trim() || `exit ${code}`;
        reject(
          new Error(
            `agent-browser ${args[0]}${args[1] && !args[1].includes("\n") ? ` ${args[1]}` : ""}: ${why}`,
          ),
        );
      });
    });
}

// Ready: the app mounted (when there is a #root) and none of its loaders is left: apps/web's
// full-page `Loading` is role="status" with aria-label "Loading…", and @polvo/ui's `SkeletonList`
// (QueryView's pending state) is role="status" aria-busy="true" with its label in hidden text. The
// toasts' status region is neither. A dev server mounts the loader long before the route's modules
// arrive, and mock requests resolve in the page with no network traffic to wait on.
export const LOADING_SELECTOR = `[role="status"][aria-label^="Loading"], [role="status"][aria-busy="true"]`;
const PAGE_READY = `(() => { const r = document.getElementById("root"); return (!r || r.childElementCount > 0) && !document.querySelector('${LOADING_SELECTOR}'); })()`;
const THEME_PROBE = `JSON.stringify({ dataTheme: document.documentElement.getAttribute("data-theme"), dark: matchMedia("(prefers-color-scheme: dark)").matches })`;
const NEXT_FRAME = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;

/** Shoots every theme x route x viewport; returns the saved paths. */
async function capture(ab, origin, o, log) {
  const saved = [];
  for (const theme of o.themes) {
    // Media for pages that follow the OS (apps/www); the stored theme for apps/web, which ignores
    // the OS until the owner picks "system". Stored on the origin, so every load below reads it.
    await ab("set", "media", theme);
    await ab("open", origin + o.routes[0]);
    await ab("storage", "local", "set", "polvo.theme", theme);
    await ab("storage", "local", "set", "polvo.theme.picked", "1");
    for (const route of o.routes) {
      await ab("open", origin + route);
      const timeout = String(STEP_TIMEOUT_MS);
      await ab("wait", "--load", "networkidle", "--timeout", timeout);
      await ab("wait", "--fn", PAGE_READY, "--timeout", timeout).catch((e) => {
        throw new Error(
          `${route} was still loading after ${STEP_TIMEOUT_MS / 1000} s (${e.message})`,
        );
      });
      if (o.waitSelector) await ab("wait", o.waitSelector, "--timeout", timeout);
      if (o.waitMs) await sleep(o.waitMs);
      const seen = JSON.parse((await ab("eval", THEME_PROBE)).result);
      if (seen.dark !== (theme === "dark"))
        throw new Error(`${route}: the browser did not switch its media to ${theme}`);
      if (seen.dataTheme !== null && seen.dataTheme !== theme)
        throw new Error(`${route} stayed ${seen.dataTheme} (data-theme) when ${theme} was asked`);
      for (const vp of o.viewports) {
        await ab("set", "viewport", String(vp.w), String(vp.h));
        await ab("eval", NEXT_FRAME);
        const file = path.join(o.out, shotName(route, theme, vp));
        await ab("screenshot", ...(o.full ? ["--full"] : []), file);
        saved.push(file);
        log(file);
      }
    }
  }
  return saved;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  let o;
  try {
    o = parseArgs(argv, env);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`web:screenshot: ${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    console.log(USAGE);
    return 0;
  }

  const fail = (msg) => {
    console.error(`web:screenshot: ${msg}`);
    return 1;
  };
  const bin = onPath("agent-browser", env);
  if (!bin) return fail(`agent-browser is not on PATH: ${INSTALL_HINT}, then run this again`);

  const session = `webshot-${process.pid}`;
  let vite = null;
  let opened = false;
  let cleaning = null;
  // Set before the browser is closed, so a call that was in flight cannot lead capture to reopen it.
  let stopping = false;
  const cleanup = () =>
    (cleaning ??= (async () => {
      stopping = true;
      if (opened)
        spawnSync(bin, ["--session", session, "close"], {
          stdio: "ignore",
          timeout: STEP_TIMEOUT_MS,
        });
      await stopVite(vite);
    })());
  const onSignal = (sig) => {
    console.error(`web:screenshot: ${sig}, cleaning up`);
    void cleanup().then(() => process.exit(sig === "SIGINT" ? 130 : 143));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    let origin = o.url;
    if (origin) {
      if (!(await answers(`${origin}/`, false))) return fail(`cannot reach ${origin}`);
    } else {
      const port = await pickPort(o.port, env);
      try {
        vite = await startVite(port, o, env);
      } catch (e) {
        vite = e.vite ?? null;
        return fail(e.message);
      }
      origin = `http://127.0.0.1:${port}`;
      console.error(`web:screenshot: Vite (${o.api ? `API ${o.api}` : "mock"}) on ${origin}`);
    }

    mkdirSync(o.out, { recursive: true });
    const ab = browser(bin, session, () => stopping);
    opened = true;
    const saved = await capture(ab, origin, o, (f) => console.log(f));

    const { errors = [] } = await ab("errors");
    const { messages = [] } = await ab("console");
    for (const m of messages)
      if (m.type === "error") console.error(`web:screenshot: console error: ${m.text}`);
    for (const e of errors) console.error(`web:screenshot: page error: ${e.text}`);
    const sizes = o.viewports.map((v) => `${v.w}x${v.h}`).join(", ");
    console.log(
      `I looked at: ${o.routes.join(" ")} (${sizes}; ${o.themes.join(", ")}) — ${saved.length} screenshots saved in ${o.out}`,
    );
    if (errors.length && !o.allowErrors)
      return fail(
        `${errors.length} uncaught page error(s) (pass --allow-errors to report them without failing)`,
      );
    return 0;
  } catch (e) {
    return fail(e.message);
  } finally {
    await cleanup();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) process.exitCode = await main();
