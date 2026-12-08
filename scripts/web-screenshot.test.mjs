// node --test scripts/web-screenshot.test.mjs
// `pnpm web:screenshot` (scripts/web-screenshot.mjs, issue #304) against a fake `agent-browser` on
// PATH that records every call, a loopback stub server (for --url) and a fake Vite (for the
// start-up path, through POLVO_WEBSHOT_ROOT). No real browser or Vite runs here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseArgs, shotName, slugOf } from "./web-screenshot.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "web-screenshot.mjs");
const TMP = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "webshot-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// The fake CLI: logs its argv (minus --session/--json, kept apart) and keeps the page's state in a
// file: the emulated media, localStorage and the theme `apps/web` would show on the next load.
const FAKE_AB = `#!/usr/bin/env node
import fs from "node:fs";
const argv = process.argv.slice(2);
let session = null, json = false;
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--session") session = argv[++i];
  else if (argv[i] === "--json") json = true;
  else args.push(argv[i]);
}
const env = process.env;
fs.appendFileSync(env.FAKE_AB_LOG, JSON.stringify({ session, json, args }) + "\\n");
const state = fs.existsSync(env.FAKE_AB_STATE) ? JSON.parse(fs.readFileSync(env.FAKE_AB_STATE, "utf8")) : { media: "light", ls: {} };
const save = () => fs.writeFileSync(env.FAKE_AB_STATE, JSON.stringify(state));
const ok = (data = {}) => { process.stdout.write(JSON.stringify({ success: true, data, error: null }) + "\\n"); process.exit(0); };
const fail = (error) => { process.stdout.write(JSON.stringify({ success: false, data: null, error }) + "\\n"); process.exit(1); };
const [cmd, ...rest] = args;
if (env.FAKE_AB_FAIL_ON && cmd === env.FAKE_AB_FAIL_ON) fail(cmd + " broke");
if (env.FAKE_AB_HANG_ON && cmd === env.FAKE_AB_HANG_ON) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(env.FAKE_AB_HANG_MS || 3000));
if (cmd === "set" && rest[0] === "media") { state.media = rest[1]; save(); ok(); }
if (cmd === "set" && rest[0] === "viewport") ok();
if (cmd === "storage" && rest[0] === "local" && rest[1] === "set") { state.ls[rest[2]] = rest[3]; save(); ok(); }
if (cmd === "open") {
  const stored = state.ls["polvo.theme"];
  state.dataTheme = env.FAKE_AB_NO_DATA_THEME ? null
    : env.FAKE_AB_STUCK_LIGHT ? "light"
    : stored === "light" || stored === "dark" ? stored : "light";
  save(); ok({ url: rest[0] });
}
if (cmd === "wait" && rest[0] === "--fn" && env.FAKE_AB_STILL_LOADING) fail("Wait timed out after 15000ms");
if (cmd === "wait") ok();
if (cmd === "eval") {
  if (rest[0].includes("data-theme")) ok({ result: JSON.stringify({ dataTheme: state.dataTheme, dark: state.media === "dark" }) });
  ok({ result: true });
}
if (cmd === "screenshot") { fs.writeFileSync(rest[rest.length - 1], "PNG"); ok({ path: rest[rest.length - 1] }); }
if (cmd === "errors") ok({ errors: env.FAKE_AB_ERRORS ? [{ text: "Error: boom", line: 1, column: 2, url: null }] : [] });
if (cmd === "console") ok({ messages: [{ type: "error", text: "a console error" }, { type: "info", text: "fine" }] });
if (cmd === "close") ok();
fail("fake: unknown command " + args.join(" "));
`;

// The fake Vite: serves 200 on --port and records how it was started; FAKE_VITE_CRASH exits early,
// FAKE_VITE_SLOW_EXIT takes 1.5 s to exit on SIGTERM (well inside the script's 5 s grace).
const FAKE_VITE = `import fs from "node:fs";
import http from "node:http";
const argv = process.argv.slice(2);
const port = Number(argv[argv.indexOf("--port") + 1]);
fs.writeFileSync(process.env.FAKE_VITE_RECORD, JSON.stringify({
  argv, cwd: process.cwd(), pid: process.pid,
  VITE_MOCK: process.env.VITE_MOCK ?? null,
  VITE_DEV_API_TARGET: process.env.VITE_DEV_API_TARGET ?? null,
  NODE_OPTIONS: process.env.NODE_OPTIONS ?? null,
}));
if (process.env.FAKE_VITE_CRASH) { console.error("fake vite crashed: port taken"); process.exit(1); }
if (process.env.FAKE_VITE_SLOW_EXIT) process.on("SIGTERM", () => setTimeout(() => process.exit(0), 1500));
http.createServer((req, res) => res.end("<div id=root></div>")).listen(port, "127.0.0.1");
`;

const BIN = path.join(TMP, "bin");
mkdirSync(BIN);
writeFileSync(path.join(BIN, "agent-browser"), FAKE_AB);
chmodSync(path.join(BIN, "agent-browser"), 0o755);

// A repo root for the start-up path: the four dist folders and the fake vite.js.
function fakeRoot({ dist = true } = {}) {
  const root = mkdtempSync(path.join(TMP, "root-"));
  if (dist)
    for (const p of ["ui", "character", "shared", "base"])
      mkdirSync(path.join(root, "packages", p, "dist"), { recursive: true });
  const vite = path.join(root, "apps/web/node_modules/vite/bin");
  mkdirSync(vite, { recursive: true });
  writeFileSync(path.join(vite, "vite.js"), FAKE_VITE, "utf8");
  writeFileSync(path.join(root, "apps/web/package.json"), '{ "type": "module" }');
  return root;
}

let stub;
let origin;
before(async () => {
  stub = http.createServer((req, res) => res.end("ok"));
  await new Promise((r) => stub.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${stub.address().port}`;
});
after(() => stub.close());

/** Runs the script; resolves with its exit code, output, and the fake CLI's recorded calls. */
function run(args, { env = {}, path: pathVar, signalWhen } = {}) {
  const dir = mkdtempSync(path.join(TMP, "run-"));
  const log = path.join(dir, "ab.log");
  const base = { ...process.env };
  delete base.POLVO_PORT_BASE;
  delete base.NODE_OPTIONS;
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    cwd: dir,
    env: {
      ...base,
      PATH: pathVar ?? `${BIN}${path.delimiter}${process.env.PATH}`,
      FAKE_AB_LOG: log,
      FAKE_AB_STATE: path.join(dir, "ab.state"),
      INIT_CWD: dir,
      ...env,
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  // Sends SIGTERM once the fake CLI has logged a call matching `signalWhen`.
  const poll =
    signalWhen &&
    setInterval(() => {
      if (existsSync(log) && signalWhen.test(readFileSync(log, "utf8"))) {
        clearInterval(poll);
        child.kill("SIGTERM");
      }
    }, 20);
  return new Promise((resolve) =>
    child.on("close", (code) => {
      if (poll) clearInterval(poll);
      const calls = existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
      resolve({ code, stdout, stderr, calls, dir });
    }),
  );
}

const line = (c) => c.args.join(" ");

test("--help exits 0 and documents every flag", async () => {
  const r = await run(["--help"]);
  assert.equal(r.code, 0);
  for (const flag of [
    "--out",
    "--url",
    "--port",
    "--api",
    "--widths",
    "--themes",
    "--full",
    "--wait-selector",
    "--wait-ms",
    "--allow-errors",
    "--help",
  ])
    assert.match(r.stdout, new RegExp(`${flag}\\b`), flag);
  assert.match(r.stdout, /install-browser\.sh/);
  assert.equal(r.calls.length, 0);
});

test("bad input exits 2 with a clear message and starts nothing", async () => {
  const cases = [
    [["--bogus"], /unknown option --bogus/],
    [["--themes", "light,sepia"], /unknown theme "sepia"/],
    [["--themes", ""], /--themes needs/],
    [["--widths", "800"], /bad viewport "800".*1280, 360 and 390 alone/],
    [["--widths", "1280x0"], /bad viewport "1280x0"/],
    [["--wait-ms", "-1"], /--wait-ms needs a whole number/],
    [["--port", "http"], /--port needs a port number/],
    [["--url"], /--url needs a value/],
    [["--url", "ftp://x"], /--url needs an http\(s\) origin/],
    [["--url", origin, "--api", "http://127.0.0.1:1"], /--url and --api/],
    [["settings"], /route "settings" must start with \//],
  ];
  for (const [args, msg] of cases) {
    const r = await run(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.stderr, msg, args.join(" "));
    assert.equal(r.calls.length, 0, args.join(" "));
  }
});

test("--port outside POLVO_PORT_BASE..+99 is refused", async () => {
  const r = await run(["--port", "4410"], { env: { POLVO_PORT_BASE: "20000" } });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--port 4410 is outside this run's ports 20000-20099/);
  const edge = await run(["--port", "20100"], { env: { POLVO_PORT_BASE: "20000" } });
  assert.equal(edge.code, 2);
});

test("parseArgs: defaults, shorthand widths, --flag=value", () => {
  const d = parseArgs([], {});
  assert.deepEqual(d.routes, ["/"]);
  // The narrow default is the 360 px phone width apps/web's README and DESIGN.md files check.
  assert.deepEqual(d.viewports, [
    { w: 1280, h: 800 },
    { w: 360, h: 800 },
  ]);
  assert.deepEqual(d.themes, ["light", "dark"]);
  assert.equal(d.waitMs, 300);
  assert.equal(d.full, false);
  assert.equal(d.allowErrors, false);
  const o = parseArgs(
    ["/a", "/b", "--widths=390,360,1280,800x600", "--themes=dark", "--full", "--wait-ms", "0"],
    {},
  );
  assert.deepEqual(o.routes, ["/a", "/b"]);
  assert.deepEqual(o.viewports, [
    { w: 390, h: 844 },
    { w: 360, h: 800 },
    { w: 1280, h: 800 },
    { w: 800, h: 600 },
  ]);
  assert.deepEqual(o.themes, ["dark"]);
  assert.equal(o.full, true);
  assert.equal(o.waitMs, 0);
});

test("file names: route slug, theme and viewport", () => {
  assert.equal(slugOf("/"), "root");
  assert.equal(slugOf("/settings/general"), "settings-general");
  assert.equal(slugOf("/Team/?tab=x#y"), "team-tab-x-y");
  assert.equal(
    shotName("/settings/general", "dark", { w: 360, h: 800 }),
    "settings-general-dark-360x800.png",
  );
  assert.equal(
    shotName("/settings/general", "dark", { w: 390, h: 844 }),
    "settings-general-dark-390x844.png",
  );
  assert.equal(shotName("/", "light", { w: 1280, h: 800 }), "root-light-1280x800.png");
});

test("--url: forces media and the stored theme for both themes, shoots every route and viewport, closes", async () => {
  const r = await run([
    "/",
    "/settings/general",
    "--url",
    origin,
    "--out",
    "shots",
    "--wait-ms",
    "0",
  ]);
  assert.equal(r.code, 0, r.stderr);
  const out = path.join(r.dir, "shots");
  const names = ["root", "settings-general"].flatMap((s) =>
    ["light", "dark"].flatMap((t) => ["1280x800", "360x800"].map((v) => `${s}-${t}-${v}.png`)),
  );
  for (const n of names) {
    assert.ok(existsSync(path.join(out, n)), n);
    assert.match(
      r.stdout,
      new RegExp(`${path.join(out, n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );
  }
  assert.match(
    r.stdout,
    /I looked at: \/ \/settings\/general \(1280x800, 360x800; light, dark\) — 8 screenshots saved in /,
  );

  // One session, every call in it, --json on each one whose answer is read.
  const sessions = new Set(r.calls.map((c) => c.session));
  assert.equal(sessions.size, 1);
  assert.match([...sessions][0], /^webshot-\d+$/);
  assert.ok(r.calls.filter((c) => line(c) !== "close").every((c) => c.json));

  const lines = r.calls.map(line);
  for (const theme of ["light", "dark"]) {
    const media = lines.indexOf(`set media ${theme}`);
    assert.ok(media >= 0, `set media ${theme}`);
    const ls = lines.indexOf(`storage local set polvo.theme ${theme}`, media);
    const picked = lines.indexOf("storage local set polvo.theme.picked 1", media);
    assert.ok(ls > media && picked > media, `localStorage for ${theme}`);
    // Every route opens after the theme is stored, so apps/web reads it on load.
    for (const route of ["/", "/settings/general"])
      assert.ok(lines.indexOf(`open ${origin}${route}`, Math.max(ls, picked)) > 0);
  }
  // Each screenshot follows its own viewport, which follows a page load and the theme check.
  lines.forEach((l, i) => {
    if (!l.startsWith("screenshot")) return;
    const vp = lines.slice(0, i).findLastIndex((x) => x.startsWith("set viewport"));
    const open = lines.slice(0, i).findLastIndex((x) => x.startsWith("open "));
    const check = lines
      .slice(0, i)
      .findLastIndex((x) => x.startsWith("eval") && x.includes("data-theme"));
    assert.ok(open < check && check < vp, `order before ${l}`);
    const [, w, h] = lines[vp].split(" ").slice(1);
    assert.match(l, new RegExp(`-${w}x${h}\\.png$`));
  });
  // After each load: network idle, then the app mounted with no loader left, then the theme check.
  lines.forEach((l, i) => {
    if (!l.startsWith("open ") || lines[i + 1]?.startsWith("storage")) return;
    assert.equal(lines[i + 1], "wait --load networkidle --timeout 15000");
    // Both loaders count: `Loading` (aria-label) and SkeletonList (aria-busy, label in hidden text).
    assert.match(
      lines[i + 2],
      /^wait --fn .*getElementById\("root"\).*\[role="status"\]\[aria-label\^="Loading"\].* --timeout 15000$/,
    );
    assert.match(lines[i + 2], /\[role="status"\]\[aria-busy="true"\]/);
    assert.match(lines[i + 3], /^eval .*data-theme/);
  });
  assert.equal(lines.filter((l) => l.startsWith("screenshot")).length, 8);
  assert.ok(!lines.some((l) => l.startsWith("screenshot --full")));
  assert.ok(lines.includes("errors") && lines.includes("console"));
  assert.equal(lines.at(-1), "close");
  // Console errors are shown, not fatal.
  assert.match(r.stderr, /a console error/);
});

test("--full, --wait-selector and one theme pass through", async () => {
  const r = await run([
    "/team",
    "--url",
    origin,
    "--out",
    "o",
    "--themes",
    "dark",
    "--widths",
    "390",
    "--full",
    "--wait-selector",
    "main h1",
    "--wait-ms",
    "0",
  ]);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.calls.map(line);
  assert.ok(lines.includes("wait main h1 --timeout 15000"));
  assert.ok(!lines.includes("set media light"));
  assert.deepEqual(
    lines.filter((l) => l.startsWith("screenshot")),
    [`screenshot --full ${path.join(r.dir, "o", "team-dark-390x844.png")}`],
  );
});

test("default --out is apps/web/test/screenshots under the repo root", () => {
  assert.equal(parseArgs([], {}, "/repo").out, path.join("/repo", "apps/web/test/screenshots"));
  assert.equal(
    parseArgs(["--out", "x"], { INIT_CWD: "/here" }, "/repo").out,
    path.join("/here", "x"),
  );
});

test("a page that stays light when dark was asked fails, and the session is still closed", async () => {
  const r = await run(["--url", origin, "--wait-ms", "0", "--themes", "dark"], {
    env: { FAKE_AB_STUCK_LIGHT: "1" },
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\/ stayed light \(data-theme\) when dark was asked/);
  assert.equal(r.calls.map(line).at(-1), "close");
  assert.ok(!r.calls.some((c) => line(c).startsWith("screenshot")));
});

test("a page whose loader never goes away fails with the route, and closes", async () => {
  const r = await run(["/team", "--url", origin, "--wait-ms", "0"], {
    env: { FAKE_AB_STILL_LOADING: "1" },
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /\/team was still loading after 15 s/);
  assert.ok(!r.calls.some((c) => line(c).startsWith("screenshot")));
  assert.equal(r.calls.map(line).at(-1), "close");
});

test("a page with no data-theme (OS media only) passes on media alone", async () => {
  const r = await run(["--url", origin, "--wait-ms", "0"], { env: { FAKE_AB_NO_DATA_THEME: "1" } });
  assert.equal(r.code, 0, r.stderr);
});

test("a failing agent-browser step exits 1 and still closes the session", async () => {
  const r = await run(["--url", origin, "--wait-ms", "0"], {
    env: { FAKE_AB_FAIL_ON: "screenshot" },
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /screenshot broke/);
  assert.equal(r.calls.map(line).at(-1), "close");
});

test("uncaught page errors exit 1 unless --allow-errors", async () => {
  const r = await run(["--url", origin, "--wait-ms", "0"], { env: { FAKE_AB_ERRORS: "1" } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Error: boom/);
  assert.equal(r.calls.map(line).at(-1), "close");
  const allowed = await run(["--url", origin, "--wait-ms", "0", "--allow-errors"], {
    env: { FAKE_AB_ERRORS: "1" },
  });
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.match(allowed.stderr, /Error: boom/);
});

test("--url that answers nothing fails before the browser starts", async () => {
  const r = await run(["--url", "http://127.0.0.1:9"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /cannot reach http:\/\/127\.0\.0\.1:9/);
  assert.equal(r.calls.length, 0);
});

test("agent-browser missing from PATH: one line pointing to install-browser.sh", async () => {
  const r = await run(["--url", origin], { path: path.dirname(process.execPath) });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /agent-browser is not on PATH.*deploy\/agent\/install-browser\.sh/);
});

test("missing workspace dist: fails fast with the build command", async () => {
  const root = fakeRoot({ dist: false });
  const r = await run([], {
    env: { POLVO_WEBSHOT_ROOT: root, FAKE_VITE_RECORD: path.join(root, "vite.json") },
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /packages\/ui\/dist/);
  assert.match(r.stderr, /pnpm turbo run build --concurrency=1 --filter=@polvo\/web\^\.\.\./);
  assert.ok(!existsSync(path.join(root, "vite.json")));
});

test("starts Vite in mock mode on the first free run port, then stops it", async () => {
  const root = fakeRoot();
  const record = path.join(root, "vite.json");
  // Take the first port of a free block so the script must step to the next.
  const base = await freeBlock();
  const taken = net.createServer().listen(base, "127.0.0.1");
  await new Promise((r) => taken.once("listening", r));
  try {
    const r = await run(["--wait-ms", "0"], {
      env: { POLVO_PORT_BASE: String(base), POLVO_WEBSHOT_ROOT: root, FAKE_VITE_RECORD: record },
    });
    assert.equal(r.code, 0, r.stderr);
    const v = JSON.parse(readFileSync(record, "utf8"));
    assert.deepEqual(v.argv, ["--host", "127.0.0.1", "--port", String(base + 1), "--strictPort"]);
    // macOS: the tmpdir under /var is a symlink to /private/var, and the child reports the real path.
    assert.equal(realpathSync(v.cwd), realpathSync(path.join(root, "apps/web")));
    assert.equal(v.VITE_MOCK, "1");
    assert.equal(v.VITE_DEV_API_TARGET, null);
    assert.equal(v.NODE_OPTIONS, "--max-old-space-size=768");
    assert.ok(r.calls.some((c) => line(c) === `open http://127.0.0.1:${base + 1}/`));
    assert.equal(alive(v.pid), false, "vite left running");
  } finally {
    taken.close();
  }
});

test("--api runs Vite against a real API; caller NODE_OPTIONS is kept", async () => {
  const root = fakeRoot();
  const record = path.join(root, "vite.json");
  const port = await freeBlock();
  const r = await run(
    ["--port", String(port), "--api", "http://127.0.0.1:4420", "--wait-ms", "0"],
    {
      env: {
        POLVO_WEBSHOT_ROOT: root,
        FAKE_VITE_RECORD: record,
        NODE_OPTIONS: "--max-old-space-size=512 --trace-warnings",
      },
    },
  );
  assert.equal(r.code, 0, r.stderr);
  const v = JSON.parse(readFileSync(record, "utf8"));
  assert.equal(v.VITE_MOCK, "0");
  assert.equal(v.VITE_DEV_API_TARGET, "http://127.0.0.1:4420");
  assert.equal(v.NODE_OPTIONS, "--max-old-space-size=512 --trace-warnings");
  assert.equal(alive(v.pid), false);
  // A caller NODE_OPTIONS without a heap cap gets the default cap added.
  const r2 = await run(["--port", String(port), "--wait-ms", "0"], {
    env: { POLVO_WEBSHOT_ROOT: root, FAKE_VITE_RECORD: record, NODE_OPTIONS: "--trace-warnings" },
  });
  assert.equal(r2.code, 0, r2.stderr);
  assert.equal(
    JSON.parse(readFileSync(record, "utf8")).NODE_OPTIONS,
    "--max-old-space-size=768 --trace-warnings",
  );
});

test("SIGTERM mid-run closes the browser session and stops Vite", async () => {
  const root = fakeRoot();
  const record = path.join(root, "vite.json");
  const port = await freeBlock();
  const r = await run(["--port", String(port), "--wait-ms", "0"], {
    env: { POLVO_WEBSHOT_ROOT: root, FAKE_VITE_RECORD: record, FAKE_AB_HANG_ON: "screenshot" },
    signalWhen: /"screenshot"/,
  });
  assert.equal(r.code, 143);
  assert.match(r.stderr, /SIGTERM, cleaning up/);
  assert.equal(r.calls.map(line).at(-1), "close");
  assert.equal(alive(JSON.parse(readFileSync(record, "utf8")).pid), false, "vite left running");
});

test("SIGTERM: a call in flight that returns while Vite stops does not lead to a call after close", async () => {
  const root = fakeRoot();
  const record = path.join(root, "vite.json");
  const port = await freeBlock();
  // The first screenshot returns ~300 ms after it starts, while Vite takes 1.5 s to stop: without
  // the stop, capture would go on to the next viewport and reopen the session after `close`.
  const r = await run(["--port", String(port), "--wait-ms", "0"], {
    env: {
      POLVO_WEBSHOT_ROOT: root,
      FAKE_VITE_RECORD: record,
      FAKE_VITE_SLOW_EXIT: "1",
      FAKE_AB_HANG_ON: "screenshot",
      FAKE_AB_HANG_MS: "300",
    },
    signalWhen: /"screenshot"/,
  });
  assert.equal(r.code, 143);
  assert.match(r.stderr, /SIGTERM, cleaning up/);
  const lines = r.calls.map(line);
  assert.equal(lines.filter((l) => l === "close").length, 1);
  assert.equal(lines.at(-1), "close", `calls after close: ${lines.join(" | ")}`);
  assert.equal(alive(JSON.parse(readFileSync(record, "utf8")).pid), false, "vite left running");
});

test("Vite exiting early is reported with its output, and the browser never starts", async () => {
  const root = fakeRoot();
  const port = await freeBlock();
  const r = await run(["--port", String(port)], {
    env: {
      POLVO_WEBSHOT_ROOT: root,
      FAKE_VITE_RECORD: path.join(root, "vite.json"),
      FAKE_VITE_CRASH: "1",
    },
  });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Vite exited \(1\) before it served/);
  assert.match(r.stderr, /fake vite crashed: port taken/);
  assert.equal(r.calls.length, 0);
});

/** A port whose next one is free too. */
async function freeBlock() {
  for (;;) {
    const s = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => s.once("listening", r));
    const p = s.address().port;
    s.close();
    if (p >= 65535) continue;
    const t = net.createServer().listen(p + 1, "127.0.0.1");
    const ok = await new Promise((r) => {
      t.once("listening", () => r(true));
      t.once("error", () => r(false));
    });
    t.close();
    if (ok) return p;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
