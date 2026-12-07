// `polvo sandbox check|on|off|repin|status` (deploy/workspace/polvo) and what `polvo upgrade`,
// `polvo rollback` and `polvo uninstall` do with the sandbox (issue #73), against stubs: `docker`,
// `systemctl`, `curl`, `uname`, `id`, `getconf` and `chown` are small scripts in a temp folder, and
// the Sandcrab archive the stub curl serves holds a fake `sandcrab` that pins and runs `doctor`
// against files. Host paths (/usr/local/bin, /etc/sandcrab, /var/lib/polvo, ...) live under a temp
// folder (POLVO_SANDBOX_ROOT, honoured only with POLVO_INSTALL_TEST=1). Nothing here talks to a real
// runtime, systemd or the network, and nothing runs as root.
//
//   node --test scripts/workspace-sandbox.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLVO = path.join(ROOT, "deploy/workspace/polvo");
const SANDCRAB = path.join(ROOT, "deploy/sandcrab");
const TMP = mkdtempSync(path.join(tmpdir(), "polvo-sandbox-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const IMAGE = "ghcr.io/polvera-org/polvo-isolation";
const D1 = `sha256:${"1".repeat(64)}`;
const D2 = `sha256:${"2".repeat(64)}`;
const POLVO_D1 = `sha256:${"a".repeat(64)}`;
const POLVO_D2 = `sha256:${"b".repeat(64)}`;
const TAIL = ", so each agent run will use users isolation instead: its own user inside Polvo's container.";

// ── Stubs ───────────────────────────────────────────────────────────────────────────────────

const DOCKER = String.raw`#!/bin/bash
S=$STUB_STATE
printf 'docker %s\n' "$*" >>"$S/log"
key() { printf '%s' "$*" | tr -c 'A-Za-z0-9._-' '_'; }
case $1 in
  info)
    [ -f "$S/docker-down" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
    case "$*" in
      *SecurityOptions*) if [ -f "$S/rootless" ]; then echo '["name=seccomp,profile=builtin","name=rootless","name=cgroupns"]'; else echo '["name=seccomp,profile=builtin","name=cgroupns"]'; fi ;;
      *) echo "Docker Engine" ;;
    esac
    exit 0 ;;
  ps | network) exit 0 ;;
  image) [ -f "$S/img-$(key "$3")" ]; exit ;;
  pull)
    case $2 in *polvo-isolation*) [ -f "$S/template-pull-fail" ] && { echo "denied" >&2; exit 1; } ;; esac
    touch "$S/img-$(key "$2")"; exit 0 ;;
  compose)
    shift
    dir=""
    while [ $# -gt 0 ]; do case $1 in --project-directory) dir=$2; shift 2 ;; -f | -p) shift 2 ;; *) break ;; esac; done
    iso=$(sed -n 's/^POLVO_ISOLATION=//p' "$dir/.env" | tail -n 1)
    ver=$(sed -n 's/^POLVO_VERSION=//p' "$dir/.env" | tail -n 1)
    case $1 in
      up)
        # Under sandcrab the API does not start without the server's socket.
        if [ "$iso" = sandcrab ] && [ ! -e "$STUB_ROOT/run/sandcrab-server/server.sock" ]; then exit 1; fi
        # users-up-fail, users-verify-fail: Polvo does not start, or fails its walls, on users;
        # users-up-unhealthy: its containers start but never become healthy (up --wait fails).
        if [ "$iso" != sandcrab ] && [ -f "$S/users-up-fail" ]; then exit 1; fi
        if [ "$iso" != sandcrab ] && [ -f "$S/users-up-unhealthy" ]; then printf users >"$S/up"; exit 1; fi
        # up-slow: a first start that takes a few seconds (migrations on a slow host).
        [ -f "$S/up-slow" ] && sleep "$(cat "$S/up-slow")"
        printf '%s' "${"${iso:-users}"}" >"$S/up"; exit 0 ;;
      stop | down) rm -f "$S/up"; exit 0 ;;
      exec)
        case "$*" in
          *verify*)
            [ -f "$S/up" ] || exit 2
            if [ -f "$S/verify-fail-$ver" ]; then echo "  FAIL  a pool uid reached 1.1.1.1:443"; exit 1; fi
            if [ "$(cat "$S/up")" = users ] && [ -f "$S/users-verify-fail" ]; then echo "  FAIL  a pool uid reached 1.1.1.1:443"; exit 1; fi
            echo "Isolation self-test passed, as uid 60998 at now."
            echo "  pass  every wall"
            if [ "$(cat "$S/up")" = sandcrab ]; then
              if [ -f "$S/sandcrab-verify-fail" ]; then
                echo "Sandcrab: reachable, self-test FAILED (/run/sandcrab-server/server.sock, template polvo)."
                exit 1
              fi
              echo "Sandcrab: reachable, self-test passed (docker; /run/sandcrab-server/server.sock, template polvo)."
              echo "  pass  polvo-site in a sandbox: it runs, so agents can build pages."
            fi
            exit 0 ;;
        esac
        exit 0 ;;
      *) exit 0 ;;
    esac ;;
esac
exit 0
`;

const SYSTEMCTL = String.raw`#!/bin/bash
S=$STUB_STATE
printf 'systemctl %s\n' "$*" >>"$S/log"
sock=$STUB_ROOT/run/sandcrab-server/server.sock
start() {
  [ -f "$S/svc-start-fail" ] && { echo "Job for sandcrab-server.service failed" >&2; return 1; }
  touch "$S/svc-active"
  if [ ! -f "$S/no-socket" ]; then mkdir -p "$(dirname "$sock")"; touch "$sock"; fi
}
case "$*" in
  "daemon-reload") exit 0 ;;
  "is-active --quiet sandcrab-server") [ -f "$S/svc-active" ]; exit ;;
  "is-enabled --quiet sandcrab-server") [ -f "$S/svc-enabled" ]; exit ;;
  "enable --now sandcrab-server") start || exit 1; touch "$S/svc-enabled"; exit 0 ;;
  "enable sandcrab-server") touch "$S/svc-enabled"; exit 0 ;;
  "restart sandcrab-server") start; exit ;;
  "disable --now sandcrab-server") rm -f "$S/svc-active" "$S/svc-enabled"; exit 0 ;;
esac
echo "stub systemctl: $* not expected" >&2
exit 99
`;

// The fake sandcrab inside the archive: `template pin polvo` records the template's image under
// SANDCRAB_HOME for its version; `--json doctor` reports every check, template:polvo `ok` only when
// the pin of the template's version holds its image (else `warn`, and the exit code stays 0, as
// Sandcrab 0.1.0 does), and FAIL for a check named in $STUB_STATE/doctor-fail.
const FAKE_SANDCRAB = String.raw`#!/bin/bash
S=$STUB_STATE
printf 'sandcrab %s SANDCRAB_HOME=%s SANDCRAB_CRABD=%s\n' "$*" "${"${SANDCRAB_HOME-}"}" "${"${SANDCRAB_CRABD-}"}" >>"$S/log"
tpl=$STUB_ROOT/etc/sandcrab/templates/polvo/sandcrab.toml
tv() { sed -n "s/^$1 = \"\(.*\)\"$/\1/p" "$tpl" 2>/dev/null | head -n 1; }
case "$*" in
  *"template pin polvo")
    [ -f "$S/pin-noop" ] && exit 0
    mkdir -p "$SANDCRAB_HOME/template-pins"
    printf '%s' "$(tv image)" >"$SANDCRAB_HOME/template-pins/polvo-$(tv version)"
    echo "pinned polvo $(tv version)"; exit 0 ;;
  "--json doctor --server-config "*)
    cfg=$4
    checks=""
    add() {
      local st=$2
      if [ -f "$S/doctor-fail" ] && [ "$(cat "$S/doctor-fail")" = "$1" ]; then st=FAIL; fi
      checks="$checks${"${checks:+,}"}
    {
      \"name\": \"$1\",
      \"status\": \"$st\",
      \"detail\": \"$3\"
    }"
    }
    add crabd ok "static, x86_64"
    add docker ok "Docker 29.1.3 {rootful}"
    add firecracker warn "no /dev/kvm"
    pin=$(cat "$SANDCRAB_HOME/template-pins/polvo-$(tv version)" 2>/dev/null || true)
    if [ -n "$pin" ] && [ "$pin" = "$(tv image)" ]; then add template:polvo ok "pinned"; else add template:polvo warn "present but not pinned: run \\\"sandcrab template pin polvo\\\""; fi
    add server:config ok "$cfg"
    add server:allow_uids ok "[60999]"
    for p in $(sed -n 's/^path = "\(.*\)"$/\1/p' "$cfg"); do add "server:mount_root:$p" ok "exists"; done
    add server:backend ok docker
    add server:template:polvo ok "default template"
    add server:socket_dir info "/run/sandcrab-server does not exist yet"
    ok=true
    case $checks in *'"FAIL"'*) ok=false ;; esac
    printf '{\n  "ok": %s,\n  "checks": [%s\n  ]\n}\n' "$ok" "$checks"
    [ "$ok" = true ]; exit ;;
esac
echo "stub sandcrab: $* not expected" >&2
exit 99
`;

const STUBS = {
  docker: DOCKER,
  systemctl: SYSTEMCTL,
  curl: String.raw`#!/bin/bash
printf 'curl %s\n' "$*" >>"$STUB_STATE/log"
out=""
url=""
while [ $# -gt 0 ]; do
  case $1 in -o) out=$2; shift ;; --proto | --max-time) shift ;; -*) ;; *) url=$1 ;; esac
  shift
done
case $url in
  */health) [ -f "$STUB_STATE/up" ]; exit ;;
  https://example.test/*)
    f="$STUB_STATE/www/${"${url#https://example.test/}"}"
    [ -f "$f" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
    cp "$f" "$out"; exit 0 ;;
  *) echo "curl: (6) not in these tests: $url" >&2; exit 6 ;;
esac
`,
  uname: String.raw`#!/bin/bash
case $1 in -s) cat "$STUB_STATE/os" ;; -m) cat "$STUB_STATE/arch" ;; *) cat "$STUB_STATE/os" ;; esac
`,
  id: String.raw`#!/bin/bash
[ "$1" = -u ] && { cat "$STUB_STATE/uid"; exit 0; }
exit 1
`,
  getconf: String.raw`#!/bin/bash
[ "$1" = GNU_LIBC_VERSION ] && [ -s "$STUB_STATE/libc" ] && { cat "$STUB_STATE/libc"; exit 0; }
echo "getconf: Unrecognized variable" >&2
exit 1
`,
  chown: `#!/bin/bash\nprintf 'chown %s\\n' "$*" >>"$STUB_STATE/log"\n`,
};

const REAL_TOOLS = [
  "bash", "sh", "env", "cat", "sed", "awk", "grep", "tr", "cut", "head", "tail", "mkdir",
  "mktemp", "chmod", "mv", "cp", "rm", "ls", "date", "sleep", "shasum", "sha256sum", "tar",
  "gzip", "dirname", "basename", "wc", "sort", "readlink", "cmp", "find", "touch", "printf",
  "kill",
];
let toolsDir;
function realTools() {
  if (toolsDir) return toolsDir;
  toolsDir = path.join(TMP, "tools");
  mkdirSync(toolsDir);
  for (const t of REAL_TOOLS) {
    const r = spawnSync("/bin/sh", ["-c", `command -v ${t}`], { encoding: "utf8" });
    const p = r.stdout.trim();
    if (r.status === 0 && p.startsWith("/")) symlinkSync(p, path.join(toolsDir, t));
  }
  return toolsDir;
}

const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const mode = (p) => statSync(p).mode & 0o777;
const envOf = (file) =>
  Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );

/**
 * A Sandcrab release archive as the project ships it: one top folder with sandcrab (the fake),
 * crabd, crabd.sha256 and files polvo does not use. Served by the stub curl; returns its sha256.
 */
function archive(w, version, { badCrabd = false } = {}) {
  const name = `sandcrab-${version}-x86_64-unknown-linux-gnu`;
  const src = path.join(w.base, `build-${version}`);
  const top = path.join(src, name);
  mkdirSync(top, { recursive: true });
  writeFileSync(path.join(top, "sandcrab"), FAKE_SANDCRAB, { mode: 0o755 });
  writeFileSync(path.join(top, "crabd"), `crabd ${version}\n`, { mode: 0o755 });
  const crabdSum = badCrabd ? "0".repeat(64) : sha(path.join(top, "crabd"));
  writeFileSync(path.join(top, "crabd.sha256"), `${crabdSum}  crabd\n`);
  writeFileSync(path.join(top, "crabagent"), "not used\n");
  const dest = path.join(w.state, "www/sandcrab", `v${version}`, `${name}.tar.gz`);
  mkdirSync(path.dirname(dest), { recursive: true });
  const r = spawnSync("tar", ["-czf", dest, "-C", src, name], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return sha(dest);
}

/**
 * A release's install.sh as release-assets.sh stamps it (the settings block of issue #73's S1),
 * plus what an upgrade needs from it: `--version <v> --from-upgrade` takes that release's files
 * from $STUB_STATE/releases/<v>/ (install.sh, sandcrab/) and writes its version into .env. With
 * --digest-from-release it refuses, as the real one does after its checks (workspace-install.test.mjs
 * covers that), a --digest that is not the one that release's install.sh stamps.
 */
function installSh({ version, digest, sandboxDigest, scVersion, scSha }) {
  return `#!/usr/bin/env bash
# A release's install.sh, for the sandbox tests.
DEFAULT_VERSION=${version}
DEFAULT_DIGEST=${digest}
RELEASE_SUMS=""
DEFAULT_IMAGE=ghcr.io/polvera-org/polvo
# shellcheck disable=SC2034
{
DEFAULT_SANDBOX_IMAGE=${IMAGE}
DEFAULT_SANDBOX_DIGEST=${sandboxDigest}
SANDCRAB_VERSION=${scVersion ?? ""}
SANDCRAB_ARCHIVE=${scVersion ? `sandcrab-${scVersion}-x86_64-unknown-linux-gnu.tar.gz` : ""}
SANDCRAB_SHA256=${scSha ?? ""}
}
printf 'install.sh %s\\n' "$*" >>"$STUB_STATE/log"
dir="" v="" d="" fr=0
while [ $# -gt 0 ]; do
  case $1 in --dir) dir=$2; shift ;; --version) v=$2; shift ;; --digest) d=$2; shift ;; --digest-from-release) fr=1 ;; esac
  shift
done
rel=$STUB_STATE/releases/$v
[ -d "$rel" ] || { echo "no release $v" >&2; exit 1; }
staged=$(sed -n 's/^DEFAULT_DIGEST=//p' "$rel/install.sh" | head -n 1)
[ "$fr" -eq 0 ] || [ "$staged" = "$d" ] || { echo "the image digest read from release v$v's install.sh before the upgrade ($d) is not the one in its install.sh downloaded and checked now ($staged)" >&2; exit 1; }
set_kv() { awk -v k="$1" -v v="$2" 'index($0, k "=") == 1 { if (!x) print k "=" v; x = 1; next } { print } END { if (!x) print k "=" v }' "$dir/.env" >"$dir/.env.n" && mv "$dir/.env.n" "$dir/.env"; }
old=$(sed -n 's/^POLVO_VERSION=//p' "$dir/.env" | tail -n 1)
set_kv POLVO_PREVIOUS_VERSION "$old"
set_kv POLVO_VERSION "$v"
set_kv POLVO_IMAGE_DIGEST "$d"
cp "$rel/install.sh" "$dir/install.sh.n" && mv "$dir/install.sh.n" "$dir/install.sh"
mkdir -p "$dir/sandcrab"
for f in "$rel"/sandcrab/*; do cp "$f" "$dir/sandcrab/$(basename "$f").n" && mv "$dir/sandcrab/$(basename "$f").n" "$dir/sandcrab/$(basename "$f")"; done
`;
}

/** The release's Sandcrab files under their flat asset names (S1's SANDCRAB_FILES). */
const SANDCRAB_FILES = {
  "sandcrab-server.toml": "server.toml",
  "sandcrab-server.service": "sandcrab-server.service",
  "sandcrab-polvo.conf": "polvo.conf",
  "sandcrab-template.toml": "templates/polvo/sandcrab.toml",
};

/** A release in $STUB_STATE/releases/<version>/, for an upgrade or the latest download. */
function release(w, rel) {
  const dir = path.join(w.state, "releases", rel.version);
  mkdirSync(path.join(dir, "sandcrab"), { recursive: true });
  writeFileSync(path.join(dir, "install.sh"), installSh(rel), { mode: 0o700 });
  for (const [asset, src] of Object.entries(SANDCRAB_FILES))
    copyFileSync(path.join(SANDCRAB, src), path.join(dir, "sandcrab", asset));
  return dir;
}
/** The release `latest/download/install.sh` serves. */
function latest(w, rel) {
  const f = path.join(w.state, "www/latest/install.sh");
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, installSh(rel));
}

const POLVO_DATA = ["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "runs", "untrusted"];

let n = 0;
const GiB = 1048576; // in kB, as /proc/meminfo counts
/**
 * A server install of polvo 0.2.0 on host folders, running under `users`, on a supported host
 * (Linux x86_64, root, glibc 2.39, systemd, cgroup v2, rootful Docker, 8 GiB of memory), with the
 * release's Sandcrab 0.1.0 archive served. Its run limit is the one install.sh sized for users
 * (POLVO_MEMORY 6g: 4 runs), recorded as such. Options change the host.
 */
function world({ install = {} } = {}) {
  const base = path.join(TMP, `w${++n}`);
  const bin = path.join(base, "bin");
  const state = path.join(base, "state");
  const root = path.join(base, "root");
  const dir = path.join(base, "opt-polvo");
  for (const d of [bin, state, root, path.join(dir, "bin"), path.join(dir, "sandcrab")])
    mkdirSync(d, { recursive: true });
  for (const [name, body] of Object.entries(STUBS))
    writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  for (const [f, v] of Object.entries({ os: "Linux", arch: "x86_64", uid: "0", libc: "glibc 2.39", log: "" }))
    writeFileSync(path.join(state, f), v);
  // The host.
  mkdirSync(path.join(root, "run/systemd/system"), { recursive: true });
  mkdirSync(path.join(root, "sys/fs/cgroup"), { recursive: true });
  writeFileSync(path.join(root, "sys/fs/cgroup/cgroup.controllers"), "cpu memory pids\n");
  mkdirSync(path.join(root, "usr/local/bin"), { recursive: true });
  mkdirSync(path.join(root, "etc/systemd/system"), { recursive: true });
  for (const d of POLVO_DATA) mkdirSync(path.join(root, "var/lib/polvo", d), { recursive: true });
  mkdirSync(path.join(root, "opt/polvo-harness"), { recursive: true });
  mkdirSync(path.join(root, "proc"), { recursive: true });
  writeFileSync(path.join(root, "proc/meminfo"), `MemTotal:       ${8 * GiB} kB\nMemFree:  1 kB\n`);
  // The install.
  const scSha = archive({ base, state }, "0.1.0");
  const rel = { version: "0.2.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha, ...install };
  release({ state }, rel);
  copyFileSync(POLVO, path.join(dir, "bin/polvo"));
  writeFileSync(path.join(dir, "install.sh"), installSh(rel), { mode: 0o700 });
  for (const [asset, src] of Object.entries(SANDCRAB_FILES))
    copyFileSync(path.join(SANDCRAB, src), path.join(dir, "sandcrab", asset));
  writeFileSync(path.join(dir, ".polvo-install"), "a polvo install\n");
  writeFileSync(path.join(dir, "compose.yaml"), "services: {}\n");
  writeFileSync(path.join(dir, "compose.sandcrab.yaml"), "services: {}\n");
  writeFileSync(path.join(dir, "polvo.env"), "POLVO_REQUIRE_ISOLATION=1\nPOLVO_MAX_RUNS=4\n", { mode: 0o600 });
  writeFileSync(
    path.join(dir, ".env"),
    [
      "COMPOSE_PROJECT_NAME=polvo-ws",
      `POLVO_INSTALL_ID=${"c".repeat(32)}`,
      `POLVO_VERSION=${rel.version}`,
      "POLVO_IMAGE=ghcr.io/polvera-org/polvo",
      `POLVO_IMAGE_DIGEST=${rel.digest}`,
      "POLVO_HOST_PORT=4420",
      "POLVO_HOST_PAGES_PORT=4430",
      "POLVO_RUNTIME=docker-engine",
      "POLVO_RUNTIME_CLI=docker",
      "POLVO_COMPOSE=plugin",
      "POLVO_SOURCE=release",
      "POLVO_LAYOUT=host-folders",
      "COMPOSE_FILE=compose.yaml:compose.sandcrab.yaml",
      "POLVO_ISOLATION=users",
      "POLVO_MEMORY=6g",
      "POLVO_MAX_RUNS_AUTO=4",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  writeFileSync(path.join(state, "up"), "users");
  return { base, bin, state, root, dir, scSha };
}

function polvo(w, args, { tty, extraEnv = {} } = {}) {
  const env = {
    PATH: `${w.bin}:${realTools()}`,
    HOME: w.base,
    TMPDIR: w.base,
    LANG: "C",
    STUB_STATE: w.state,
    STUB_ROOT: w.root,
    POLVO_INSTALL_TEST: "1",
    POLVO_SANDBOX_ROOT: w.root,
    POLVO_SANDCRAB_WAIT: "2",
    POLVO_SANDCRAB_BASE_URL: "https://example.test/sandcrab",
    POLVO_RELEASE_LATEST_URL: "https://example.test/latest",
    ...extraEnv,
  };
  if (tty !== undefined) {
    const f = path.join(w.base, "tty");
    writeFileSync(f, tty);
    env.POLVO_TTY = f;
  } else env.POLVO_NONINTERACTIVE = "1";
  const r = spawnSync("/bin/bash", [path.join(w.dir, "bin/polvo"), ...args], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

const log = (w) => readFileSync(path.join(w.state, "log"), "utf8");
const clearLog = (w) => writeFileSync(path.join(w.state, "log"), "");
const env = (w) => envOf(path.join(w.dir, ".env"));
const at = (w, p) => path.join(w.root, p);
const template = (w) => readFileSync(at(w, "etc/sandcrab/templates/polvo/sandcrab.toml"), "utf8");
const tplValue = (w, k) => template(w).match(new RegExp(`^${k} = "(.*)"$`, "m"))?.[1];
const lastLine = (s) => s.trim().split("\n").at(-1);
const count = (s, re) => (s.match(re) ?? []).length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A world with the sandbox turned on. */
function sandboxed(opts) {
  const w = world(opts);
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  clearLog(w);
  return w;
}

// ── The service files ───────────────────────────────────────────────────────────────────────

test("server.toml's read-write mount roots are the drop-in's ReadWritePaths=, in the same order", () => {
  const toml = readFileSync(path.join(SANDCRAB, "server.toml"), "utf8");
  const roots = [...toml.matchAll(/^\[\[mount_roots\]\]\npath = "([^"]+)"\nmode = "(rw|ro)"$/gm)];
  assert.ok(roots.length >= 2, "no [[mount_roots]] found");
  assert.equal(count(toml, /^\[\[mount_roots\]\]$/gm), roots.length, "a mount root not in the path/mode form");
  const rw = roots.filter((m) => m[2] === "rw").map((m) => m[1]);
  const dropin = readFileSync(path.join(SANDCRAB, "polvo.conf"), "utf8");
  const lines = dropin.split("\n").filter((l) => l.startsWith("ReadWritePaths="));
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].slice("ReadWritePaths=".length).trim().split(/\s+/), rw);
});

// ── check ───────────────────────────────────────────────────────────────────────────────────

test("check: a supported host exits 0 with one sentence", () => {
  const w = world();
  const r = polvo(w, ["sandbox", "check"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /^Sandboxes are supported on this server/);
  assert.doesNotMatch(log(w), /^(systemctl|curl|chown) /m);
});

test("check: each unsupported host exits 10 with its sentence and the users tail, on stdout", () => {
  const cases = [
    ["not root", (w) => writeFileSync(path.join(w.state, "uid"), "1000"), "Sandboxes need a root install (sudo)"],
    ["macOS", (w) => writeFileSync(path.join(w.state, "os"), "Darwin"), "Sandboxes need a root install (sudo)"],
    ["arm64", (w) => writeFileSync(path.join(w.state, "arch"), "aarch64"), "Sandboxes are not offered on Linux arm64 yet"],
    [
      "old glibc",
      (w) => writeFileSync(path.join(w.state, "libc"), "glibc 2.35"),
      "This system's C library is 2.35 and Sandcrab needs 2.39 or newer (Ubuntu 24.04, Debian 13 or later)",
    ],
    [
      "no glibc",
      (w) => writeFileSync(path.join(w.state, "libc"), ""),
      "This system's C library is not glibc and Sandcrab needs glibc 2.39 or newer (Ubuntu 24.04, Debian 13 or later)",
    ],
    [
      "no systemd",
      (w) => rmSync(at(w, "run/systemd"), { recursive: true }),
      "Sandcrab runs as a systemd service and this system has no systemd",
    ],
    ["rootless Docker", (w) => writeFileSync(path.join(w.state, "rootless"), ""), "Sandcrab needs rootful Docker"],
    [
      "Podman",
      (w) => writeFileSync(path.join(w.dir, ".env"), `${readFileSync(path.join(w.dir, ".env"), "utf8")}POLVO_RUNTIME=podman\n`),
      "Sandcrab needs rootful Docker",
    ],
    ["no cgroup v2", (w) => rmSync(at(w, "sys/fs/cgroup/cgroup.controllers")), "Sandcrab needs cgroup v2"],
    [
      "a Sandcrab binary polvo did not install",
      (w) => writeFileSync(at(w, "usr/local/bin/sandcrab"), "#!/bin/sh\n", { mode: 0o755 }),
      "A Sandcrab that Polvo did not install is already here; Polvo leaves it alone",
    ],
    [
      "a sandcrab-server unit polvo did not install",
      (w) => {
        mkdirSync(at(w, "usr/lib/systemd/system"), { recursive: true });
        writeFileSync(at(w, "usr/lib/systemd/system/sandcrab-server.service"), "[Service]\n");
      },
      "A Sandcrab that Polvo did not install is already here; Polvo leaves it alone",
    ],
  ];
  for (const [what, setup, sentence] of cases) {
    const w = world();
    setup(w);
    const r = polvo(w, ["sandbox", "check"]);
    assert.equal(r.code, 10, `${what}: ${r.all}`);
    assert.equal(r.out, `${sentence}${TAIL}\n`, what);
    // on refuses the same way, and changes nothing.
    const on = polvo(w, ["sandbox", "on", "--yes"]);
    assert.equal(on.code, 10, `${what}: ${on.all}`);
    assert.equal(lastLine(on.out), `${sentence}${TAIL}`, what);
    assert.doesNotMatch(log(w), /^(systemctl|curl|chown|sandcrab) |compose .* (stop|up)/m, what);
    assert.equal(env(w).POLVO_ISOLATION, "users", what);
  }
});

// ── on ──────────────────────────────────────────────────────────────────────────────────────

test("on: installs the pinned archive, writes the files, pins the template, starts the service, switches and verifies", () => {
  const w = world();
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  // 1. The archive, from Sandcrab's release, checked against the pin.
  assert.match(
    l,
    /^curl .*https:\/\/example\.test\/sandcrab\/v0\.1\.0\/sandcrab-0\.1\.0-x86_64-unknown-linux-gnu\.tar\.gz$/m,
  );
  assert.equal(mode(at(w, "usr/local/bin/sandcrab")), 0o755);
  assert.equal(mode(at(w, "usr/local/lib/sandcrab/crabd")), 0o755);
  assert.equal(readFileSync(at(w, "usr/local/lib/sandcrab/crabd"), "utf8"), "crabd 0.1.0\n");
  assert.ok(!existsSync(at(w, "usr/local/lib/sandcrab/crabagent")), "a file polvo does not need was installed");
  // 2. The configuration, from the release's files in the install dir.
  for (const [dest, src] of [
    ["etc/sandcrab/server.toml", "server.toml"],
    ["etc/systemd/system/sandcrab-server.service", "sandcrab-server.service"],
    ["etc/systemd/system/sandcrab-server.service.d/polvo.conf", "polvo.conf"],
  ]) {
    assert.equal(readFileSync(at(w, dest), "utf8"), readFileSync(path.join(SANDCRAB, src), "utf8"), dest);
    assert.equal(mode(at(w, dest)), 0o644, dest);
  }
  assert.equal(mode(at(w, "etc/sandcrab")), 0o755);
  assert.equal(mode(at(w, "srv/sandcrab-scratch")), 0o711);
  assert.match(l, new RegExp(`^chown 60999:60999 ${esc(at(w, "srv/sandcrab-scratch"))}$`, "m"));
  assert.equal(mode(at(w, "var/lib/sandcrab")), 0o700);
  // 4. The template: the release's image by digest, the shipped version, pulled and pinned.
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D1}`);
  assert.equal(tplValue(w, "version"), "0.1.0");
  assert.equal(mode(at(w, "etc/sandcrab/templates/polvo/sandcrab.toml")), 0o644);
  assert.match(l, new RegExp(`^docker pull ${esc(IMAGE)}@${D1}$`, "m"));
  assert.match(
    l,
    new RegExp(`^sandcrab --templates-dir ${esc(at(w, "etc/sandcrab/templates"))} template pin polvo SANDCRAB_HOME=${esc(at(w, "var/lib/sandcrab"))} `, "m"),
  );
  // 5. The doctor with the service's environment, then the service.
  assert.match(
    l,
    new RegExp(
      `^sandcrab --json doctor --server-config ${esc(at(w, "etc/sandcrab/server.toml"))} SANDCRAB_HOME=${esc(at(w, "var/lib/sandcrab"))} SANDCRAB_CRABD=${esc(at(w, "usr/local/lib/sandcrab/crabd"))}$`,
      "m",
    ),
  );
  assert.ok(l.indexOf("template pin polvo") < l.indexOf("--json doctor"), "doctor before the pin");
  assert.ok(l.indexOf("systemctl daemon-reload") < l.indexOf("systemctl enable --now sandcrab-server"), l);
  // 6. Polvo switched over, restarted and verified.
  const e = env(w);
  assert.equal(e.POLVO_ISOLATION, "sandcrab");
  assert.equal(e.POLVO_SANDCRAB_OWNED, "1");
  assert.equal(e.POLVO_SANDCRAB_VERSION, "0.1.0");
  assert.equal(e.POLVO_SANDCRAB_SHA256, w.scSha);
  assert.equal(e.POLVO_SANDBOX_IMAGE, IMAGE);
  assert.equal(e.POLVO_SANDBOX_DIGEST, D1);
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "sandcrab");
  assert.match(l, /compose .* stop$/m);
  assert.match(r.out, /Sandcrab: reachable, self-test passed/);
  assert.match(lastLine(r.out), /the sandbox is on/);
  assert.equal(mode(path.join(w.dir, ".env")), 0o600);
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")), "the lock was left behind");
  // Nothing left in the temp folder.
  assert.deepEqual(
    readdirSync(w.base).filter((f) => f.startsWith("tmp.") || f.startsWith("polvo-sandcrab")),
    [],
  );
  const s = polvo(w, ["sandbox", "status"]);
  assert.equal(s.code, 0, s.all);
  assert.equal(s.out, `state=on supported=yes sandcrab=0.1.0 template=${D1}\n`);
});

test("on, a second time: nothing is downloaded, pinned, restarted or switched; it verifies again", () => {
  const w = sandboxed();
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  assert.doesNotMatch(l, /^curl .*sandcrab-0\.1\.0/m);
  assert.doesNotMatch(l, /^docker pull/m);
  assert.doesNotMatch(l, /template pin/);
  assert.doesNotMatch(l, /^systemctl (enable|restart|daemon-reload|disable)/m);
  assert.doesNotMatch(l, /compose .* (stop|up)/);
  assert.match(l, /--json doctor/);
  assert.match(l, /polvo\.mjs verify/);
  assert.equal(env(w).POLVO_ISOLATION, "sandcrab");
  assert.equal(tplValue(w, "version"), "0.1.0");
});

test("on repairs: a lost pin is pinned again, a missing binary installed again, a stopped service started", () => {
  const w = sandboxed();
  rmSync(at(w, "var/lib/sandcrab/template-pins"), { recursive: true });
  rmSync(at(w, "usr/local/lib/sandcrab/crabd"));
  rmSync(path.join(w.state, "svc-active"));
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  assert.match(l, /^curl .*sandcrab-0\.1\.0-x86_64/m);
  assert.match(l, /template pin polvo/);
  assert.match(l, /^systemctl enable --now sandcrab-server$/m);
  assert.ok(existsSync(at(w, "usr/local/lib/sandcrab/crabd")));
  // The template did not change, so its version did not either.
  assert.equal(tplValue(w, "version"), "0.1.0");
});

test("on: an archive that does not match the pin is not installed; back on users, exit 11", () => {
  const w = world({ install: { scSha: "f".repeat(64) } });
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.equal(
    lastLine(r.out),
    "The sandbox could not be turned on: the Sandcrab archive does not match the sha256 this release pins; not installed. Polvo runs with users isolation. Fix that and run: sudo polvo sandbox on",
  );
  assert.ok(!existsSync(at(w, "usr/local/bin/sandcrab")));
  assert.ok(!existsSync(at(w, "etc/sandcrab")));
  const e = env(w);
  assert.equal(e.POLVO_ISOLATION, "users");
  assert.equal(e.POLVO_SANDCRAB_OWNED, undefined);
  assert.doesNotMatch(log(w), /^systemctl /m);
  // Polvo was on users and stayed: not restarted.
  assert.doesNotMatch(log(w), /compose .* (stop|up)/);
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")));
});

test("on: a crabd that does not match the archive's crabd.sha256 is not installed (exit 11)", () => {
  const w = world();
  const scSha = archive(w, "0.1.0", { badCrabd: true });
  writeFileSync(
    path.join(w.dir, "install.sh"),
    installSh({ version: "0.2.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha }),
  );
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: crabd does not match the crabd\.sha256 inside the Sandcrab archive; not installed\. Polvo runs with users isolation/);
  assert.ok(!existsSync(at(w, "usr/local/bin/sandcrab")));
});

test("on: a download that fails says so (exit 11)", () => {
  const w = world();
  rmSync(path.join(w.state, "www/sandcrab"), { recursive: true });
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: the Sandcrab archive could not be downloaded from https:\/\/example\.test\/sandcrab\/v0\.1\.0\/sandcrab-0\.1\.0-x86_64-unknown-linux-gnu\.tar\.gz\./);
});

test("on: a doctor line that FAILs stops it before the service starts (exit 11); the files are kept", () => {
  const w = world();
  writeFileSync(path.join(w.state, "doctor-fail"), "server:mount_root:/var/lib/polvo/repos");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /^The sandbox could not be turned on: sandcrab doctor: server:mount_root:\/var\/lib\/polvo\/repos is FAIL \(exists\)\. Polvo runs with users isolation/);
  assert.doesNotMatch(log(w), /^systemctl (enable|restart)/m);
  assert.ok(existsSync(at(w, "etc/sandcrab/server.toml")), "the files were removed");
  assert.equal(env(w).POLVO_ISOLATION, "users");
  // The binaries are polvo's now: a second run is not refused as someone else's Sandcrab.
  assert.equal(env(w).POLVO_SANDCRAB_OWNED, "1");
  rmSync(path.join(w.state, "doctor-fail"));
  const again = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(again.code, 0, again.all);
  assert.equal(env(w).POLVO_ISOLATION, "sandcrab");
});

test("on: the doctor's exit code is not the gate; a template that stays unpinned (warn, exit 0) fails it", () => {
  const w = world();
  writeFileSync(path.join(w.state, "pin-noop"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: sandcrab doctor: template:polvo is warn \(present but not pinned: run "sandcrab template pin polvo"\)\. Polvo runs/);
  // It pinned the new template once; pinning again in the same run would change nothing.
  assert.equal(count(log(w), /template pin polvo/g), 1);
  assert.doesNotMatch(log(w), /^systemctl enable/m);
});

test("on: a doctor that prints no checks fails it", () => {
  const w = sandboxed();
  writeFileSync(
    at(w, "usr/local/bin/sandcrab"),
    "#!/bin/bash\ncase \"$*\" in *doctor*) echo 'error: unknown flag --json' >&2; exit 2 ;; esac\nexit 0\n",
    { mode: 0o755 },
  );
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: sandcrab doctor reported no checks: error: unknown flag --json\. Polvo runs with users isolation/);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
});

test("on: a service that never makes its socket is stopped and disabled again (exit 11)", () => {
  const w = world();
  writeFileSync(path.join(w.state, "no-socket"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: sandcrab-server did not make its socket \/run\/sandcrab-server\/server\.sock within 2 s \(journalctl -u sandcrab-server\)\./);
  assert.match(log(w), /^systemctl disable --now sandcrab-server$/m);
  assert.equal(env(w).POLVO_ISOLATION, "users");
});

test("on: a service that does not start is reported (exit 11)", () => {
  const w = world();
  writeFileSync(path.join(w.state, "svc-start-fail"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: systemctl enable --now sandcrab-server failed: Job for sandcrab-server\.service failed\./);
});

test("on: a template image that cannot be pulled is reported (exit 11)", () => {
  const w = world();
  writeFileSync(path.join(w.state, "template-pull-fail"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), new RegExp(`: the template image ${esc(IMAGE)}@${D1} could not be pulled: denied\\.`));
  assert.doesNotMatch(log(w), /template pin/);
});

test("on: a failed verify under the sandbox goes back to users, restarts and verifies there (exit 11)", () => {
  const w = world();
  writeFileSync(path.join(w.state, "sandcrab-verify-fail"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /^The sandbox could not be turned on: polvo verify did not pass with the sandbox: Sandcrab: reachable, self-test FAILED .*\. Polvo runs with users isolation\. Fix that and run: sudo polvo sandbox on$/);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
  assert.match(log(w), /^systemctl disable --now sandcrab-server$/m);
  // The service files stay for the next try.
  assert.ok(existsSync(at(w, "etc/systemd/system/sandcrab-server.service")));
});

test("on: when users fails too after a fallback it is not reported as one: a restart that fails exits 1", () => {
  const w = world();
  writeFileSync(path.join(w.state, "sandcrab-verify-fail"), "");
  writeFileSync(path.join(w.state, "users-up-fail"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.out, /^The sandbox could not be turned on: polvo verify did not pass with the sandbox: .*\. Polvo did not start again on users isolation either, so the stack was stopped: polvo logs workspace; polvo doctor$/m);
  assert.doesNotMatch(r.out, /Polvo runs with users isolation/);
  assert.ok(!existsSync(path.join(w.state, "up")));
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")));
});

test("on: when users does not become healthy after a fallback, its containers are stopped (exit 1)", () => {
  const w = world();
  writeFileSync(path.join(w.state, "sandcrab-verify-fail"), "");
  writeFileSync(path.join(w.state, "users-up-unhealthy"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.out, /^The sandbox could not be turned on: polvo verify did not pass with the sandbox: .*\. Polvo did not start again on users isolation either, so the stack was stopped: polvo logs workspace; polvo doctor$/m);
  assert.doesNotMatch(r.out, /Polvo runs with users isolation/);
  assert.ok(!existsSync(path.join(w.state, "up")), "the stack still runs without verified walls");
  const l = log(w);
  const lastStop = [...l.matchAll(/compose .* stop$/gm)].at(-1)?.index ?? -1;
  assert.ok(lastStop > [...l.matchAll(/compose .* up /gm)].at(-1).index, l);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")));
});

test("on: when the wall check fails on users after a fallback, the stack is stopped and it exits 5", () => {
  const w = world();
  writeFileSync(path.join(w.state, "sandcrab-verify-fail"), "");
  writeFileSync(path.join(w.state, "users-verify-fail"), "");
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 5, r.all);
  assert.match(lastLine(r.out), /^The sandbox could not be turned on: polvo verify did not pass with the sandbox: .*\. The isolation check then failed on users isolation too, so the stack was stopped: agents would not be walled off\. polvo doctor shows more\.$/);
  assert.ok(!existsSync(path.join(w.state, "up")), "the stack still runs without verified walls");
  const l = log(w);
  // Stopped after the failed check on users.
  const lastStop = [...l.matchAll(/compose .* stop$/gm)].at(-1)?.index ?? -1;
  assert.ok(lastStop > l.lastIndexOf("polvo.mjs verify"), l);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")));
});

test("on: a missing data folder is named; nothing is written to /etc (exit 11)", () => {
  const w = world();
  rmSync(at(w, "var/lib/polvo/untrusted"), { recursive: true });
  const r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /: \/var\/lib\/polvo\/untrusted is missing: Polvo has not started on its host folders yet \(polvo start\)\./);
  assert.ok(!existsSync(at(w, "etc/sandcrab")));
});

test("on: an install without a release's Sandcrab pin, or on volumes, is refused (exit 1); nothing changes", () => {
  const w = world({ install: { scVersion: "", scSha: "", sandboxDigest: "" } });
  let r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /no Sandcrab pin/);
  const w2 = world();
  const e = readFileSync(path.join(w2.dir, ".env"), "utf8").replace(/^COMPOSE_FILE=.*\n/m, "");
  writeFileSync(path.join(w2.dir, ".env"), e);
  r = polvo(w2, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /needs polvo's data in host folders/);
  for (const x of [w, w2]) assert.doesNotMatch(log(x), /^(curl|systemctl) /m);
});

test("on asks first: no --yes and no terminal is refused; 'n' at the prompt cancels; 'y' goes on", () => {
  const w = world();
  let r = polvo(w, ["sandbox", "on"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /give --yes, or run it in a terminal/);
  r = polvo(w, ["sandbox", "on"], { tty: "n\n" });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /Install Sandcrab 0\.1\.0 .*\? \[Y\/n\]/);
  assert.match(r.err, /cancelled; nothing changed/);
  assert.doesNotMatch(log(w), /^(curl|systemctl) /m);
  r = polvo(w, ["sandbox", "on"], { tty: "\n" });
  assert.equal(r.code, 0, r.all);
});

// ── off, status, repin ──────────────────────────────────────────────────────────────────────

test("off: back on users, restarted and verified; the service stays installed", () => {
  const w = sandboxed();
  const r = polvo(w, ["sandbox", "off"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
  assert.match(log(w), /polvo\.mjs verify/);
  assert.doesNotMatch(log(w), /^systemctl /m);
  assert.ok(existsSync(at(w, "usr/local/bin/sandcrab")));
  assert.equal(polvo(w, ["sandbox", "status"]).out, `state=off supported=yes sandcrab=0.1.0 template=${D1}\n`);
  // A second off: still users, verified.
  assert.equal(polvo(w, ["sandbox", "off"]).code, 0);
});

// ── The run limit ───────────────────────────────────────────────────────────────────────────

const runs = (w) => envOf(path.join(w.dir, "polvo.env")).POLVO_MAX_RUNS;

test("the run limit follows the isolation by install.sh's formula: 8 GiB, on lowers 4 to 1, off raises it to 4 again, a fallback too", () => {
  const w = world();
  let r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  // Each sandbox takes 2 GB (the default) outside polvo's 6g: (8 - 6) / 2 = 1.
  assert.equal(runs(w), "1");
  assert.equal(env(w).POLVO_MAX_RUNS_AUTO, "1");
  assert.match(r.out, /runs at once: 4 -> 1 \(POLVO_MAX_RUNS in polvo\.env\)/);
  assert.doesNotMatch(r.all, /is kept/);
  assert.equal(mode(path.join(w.dir, "polvo.env")), 0o600);
  assert.equal(envOf(path.join(w.dir, "polvo.env")).POLVO_REQUIRE_ISOLATION, "1", "another line of polvo.env was lost");
  r = polvo(w, ["sandbox", "off"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w), "4");
  assert.equal(env(w).POLVO_MAX_RUNS_AUTO, "4");
  // A fallback to users sizes it for users again.
  writeFileSync(path.join(w.state, "sandcrab-verify-fail"), "");
  r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 11, r.all);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(runs(w), "4");
  // And a re-pin that fails during an upgrade.
  rmSync(path.join(w.state, "sandcrab-verify-fail"));
  assert.equal(polvo(w, ["sandbox", "on", "--yes"]).code, 0);
  assert.equal(runs(w), "1");
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha });
  writeFileSync(path.join(w.state, "template-pull-fail"), "");
  r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(runs(w), "4");
  // 16 GiB: (16 - 6) / 2 = 5, capped at 2 runs.
  const w16 = world();
  writeFileSync(at(w16, "proc/meminfo"), `MemTotal:       ${16 * GiB} kB\nMemFree:  1 kB\n`);
  r = polvo(w16, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w16), "2");
  assert.equal(env(w16).POLVO_MAX_RUNS_AUTO, "2");
});

// ── The sandbox memory ──────────────────────────────────────────────────────────────────────

const setEnv = (w, k, v) => {
  const e = path.join(w.dir, ".env");
  writeFileSync(e, readFileSync(e, "utf8").replace(new RegExp(`^${k}=.*\\n`, "m"), "") + `${k}=${v}\n`);
};
const setRuns = (w, n) => {
  const pe = path.join(w.dir, "polvo.env");
  writeFileSync(pe, readFileSync(pe, "utf8").replace(/^POLVO_MAX_RUNS=.*$/m, `POLVO_MAX_RUNS=${n}`));
};
const memoryMb = (w) => template(w).match(/^memory_mb = (.*)$/m)?.[1];
const at12 = () => {
  const w = world();
  writeFileSync(at(w, "proc/meminfo"), `MemTotal:       ${12 * GiB} kB\nMemFree:  1 kB\n`);
  return w;
};

test("sandbox memory: 2048 by default; POLVO_SANDBOX_MEMORY_MB is rendered into the template and kept across an upgrade, with no version raised by it", () => {
  const w = sandboxed();
  assert.equal(memoryMb(w), "2048");
  assert.equal(tplValue(w, "version"), "0.1.0");
  const w2 = world();
  setEnv(w2, "POLVO_SANDBOX_MEMORY_MB", "4096");
  let r = polvo(w2, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(memoryMb(w2), "4096");
  assert.equal(tplValue(w2, "version"), "0.1.0");
  // The release ships 2048 again: the upgrade renders 4096 first, so nothing changes or re-pins.
  clearLog(w2);
  release(w2, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w2.scSha });
  r = polvo(w2, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(memoryMb(w2), "4096");
  assert.equal(tplValue(w2, "version"), "0.1.0");
  assert.doesNotMatch(log(w2), /template pin/);
  // A value that is not a whole number of MB from 512: refused, back to users.
  setEnv(w2, "POLVO_SANDBOX_MEMORY_MB", "4g");
  r = polvo(w2, ["sandbox", "repin"]);
  assert.match(r.all, /POLVO_SANDBOX_MEMORY_MB=4g .* is not a whole number of MB from 512/);
  assert.equal(memoryMb(w2), "4096");
});

test("sandbox memory: a changed value raises the version once; upgrade sizes again a run limit polvo set, never one set by hand", () => {
  // 12 GiB, polvo 6g: 2 GB sandboxes give (12 - 6) / 2 = 3, capped at 2; 4 GB give 1.
  const w = at12();
  let r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w), "2");
  setEnv(w, "POLVO_SANDBOX_MEMORY_MB", "4096");
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(memoryMb(w), "4096");
  assert.equal(tplValue(w, "version"), "0.1.1");
  assert.equal(runs(w), "1");
  assert.equal(env(w).POLVO_MAX_RUNS_AUTO, "1");
  // A second run with the same value: no new version.
  r = polvo(w, ["sandbox", "repin"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(tplValue(w, "version"), "0.1.1");
  // Set by hand (the VPS: 4096 and 3 runs): kept across an upgrade, with one warning.
  setRuns(w, 3);
  release(w, { version: "0.4.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "0.4.0", "--digest", POLVO_D1, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w), "3");
  assert.equal(memoryMb(w), "4096");
  assert.equal(tplValue(w, "version"), "0.1.1");
  assert.match(r.err, /runs at once: POLVO_MAX_RUNS=3 \(polvo\.env\) is kept, above the 1/);
});

test("the run limit set by hand is never changed by sandbox on or off; nor one with no record of what polvo set", () => {
  const w = world();
  const pe = path.join(w.dir, "polvo.env");
  writeFileSync(pe, readFileSync(pe, "utf8").replace(/^POLVO_MAX_RUNS=.*$/m, "POLVO_MAX_RUNS=3"));
  let r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w), "3");
  assert.equal(env(w).POLVO_MAX_RUNS_AUTO, "4");
  assert.doesNotMatch(r.out, /runs at once/);
  // Above what the sandbox's formula gives (1 at 8 GiB with POLVO_MEMORY 6g): said, in one line.
  assert.equal(count(r.err, /runs at once: .* is kept/g), 1, r.err);
  assert.match(r.err, /^polvo: WARN: runs at once: POLVO_MAX_RUNS=3 \(polvo\.env\) is kept, above the 1 the sandbox's formula gives on this server; it was not set by the installer, so it is left alone$/m);
  r = polvo(w, ["sandbox", "off"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w), "3");
  assert.doesNotMatch(r.all, /is kept/);
  // An install with no POLVO_MAX_RUNS_AUTO: what polvo.env says may be anyone's; kept.
  const w2 = world();
  const e = path.join(w2.dir, ".env");
  writeFileSync(e, readFileSync(e, "utf8").replace(/^POLVO_MAX_RUNS_AUTO=.*\n/m, ""));
  r = polvo(w2, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w2), "4");
  assert.match(r.err, /^polvo: WARN: runs at once: POLVO_MAX_RUNS=4 \(polvo\.env\) is kept, above the 1 the sandbox's formula gives on this server; it was not set by the installer, so it is left alone$/m);
  // No POLVO_MAX_RUNS at all: the app's default (4) applies; it is kept, and said.
  const w3 = world();
  const pe3 = path.join(w3.dir, "polvo.env");
  writeFileSync(pe3, readFileSync(pe3, "utf8").replace(/^POLVO_MAX_RUNS=.*\n/m, ""));
  r = polvo(w3, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w3), undefined);
  assert.match(r.err, /^polvo: WARN: runs at once: the app's default of 4 \(no POLVO_MAX_RUNS in polvo\.env\) is kept, above the 1 the sandbox's formula gives on this server; it was not set by the installer, so it is left alone$/m);
  // A value set by hand within the formula: kept, nothing said.
  const w4 = world();
  const pe4 = path.join(w4.dir, "polvo.env");
  writeFileSync(pe4, readFileSync(pe4, "utf8").replace(/^POLVO_MAX_RUNS=.*$/m, "POLVO_MAX_RUNS=1"));
  r = polvo(w4, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(runs(w4), "1");
  assert.doesNotMatch(r.all, /is kept/);
});

test("status: one line before anything is installed, and on an unsupported host", () => {
  const w = world();
  assert.equal(polvo(w, ["sandbox", "status"]).out, "state=off supported=yes sandcrab=none template=none\n");
  writeFileSync(path.join(w.state, "arch"), "aarch64");
  const r = polvo(w, ["sandbox", "status"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, "state=off supported=no sandcrab=none template=none\n");
});

test("usage: an unknown subcommand is refused", () => {
  const w = world();
  const r = polvo(w, ["sandbox", "maybe"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /usage: polvo sandbox check\|on \[--yes\]\|off\|repin\|status/);
  assert.match(polvo(w, ["help"]).all, /polvo sandbox check\|on\|off\|repin\|status/);
});

test("repin: off does nothing; on with nothing changed pins nothing; a new digest in install.sh is pinned under a raised version", () => {
  const w = world();
  let r = polvo(w, ["sandbox", "repin"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /the sandbox is off; nothing to re-pin/);
  assert.doesNotMatch(log(w), /^(curl|systemctl|sandcrab) /m);
  const s = sandboxed();
  r = polvo(s, ["sandbox", "repin"]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(s), /template pin|^systemctl restart/m);
  writeFileSync(
    path.join(s.dir, "install.sh"),
    installSh({ version: "0.2.0", digest: POLVO_D1, sandboxDigest: D2, scVersion: "0.1.0", scSha: s.scSha }),
  );
  clearLog(s);
  r = polvo(s, ["sandbox", "repin"]);
  assert.equal(r.code, 0, r.all);
  const l = log(s);
  assert.equal(tplValue(s, "image"), `${IMAGE}@${D2}`);
  assert.equal(tplValue(s, "version"), "0.1.1");
  assert.match(l, /template pin polvo/);
  assert.match(l, /^systemctl restart sandcrab-server$/m);
  // Polvo stopped before the server restarted, and started after.
  assert.ok(l.search(/compose .* stop$/m) < l.indexOf("systemctl restart"), l);
  assert.ok(l.indexOf("systemctl restart") < l.search(/compose .* up /m), l);
  assert.equal(env(s).POLVO_SANDBOX_DIGEST, D2);
  assert.equal(env(s).POLVO_PREVIOUS_SANDBOX_DIGEST, D1);
});

test("repin: a failure goes back to users, exit 11", () => {
  const w = sandboxed();
  writeFileSync(
    path.join(w.dir, "install.sh"),
    installSh({ version: "0.2.0", digest: POLVO_D1, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha }),
  );
  writeFileSync(path.join(w.state, "template-pull-fail"), "");
  const r = polvo(w, ["sandbox", "repin"]);
  assert.equal(r.code, 11, r.all);
  assert.match(lastLine(r.out), /^The sandbox could not be re-pinned: the template image .* could not be pulled: denied\. Polvo runs with users isolation\. Fix that and run: sudo polvo sandbox on$/);
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
});

// ── a slow start ────────────────────────────────────────────────────────────────────────────

test("a slow start prints that it is still starting, so a long wait does not look hung; the health budget is 10 min by default and set in .env", () => {
  const w = world();
  writeFileSync(path.join(w.state, "up-slow"), "3");
  const r = polvo(w, ["restart"], { extraEnv: { POLVO_START_NOTE_EVERY: "1" } });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /^polvo: still starting \(\d+ s so far\): database migrations can take minutes on a slow host\. Compose waits up to POLVO_START_PERIOD \(\.env; 600s by default\) before it gives up\.$/m);
  assert.match(r.out, /^polvo: running at /m);
  // No note once it answered: the last line is the end.
  assert.match(lastLine(r.out), /^polvo: running at /);
  // A quick start says nothing of the kind.
  rmSync(path.join(w.state, "up-slow"));
  const q = polvo(w, ["restart"], { extraEnv: { POLVO_START_NOTE_EVERY: "1" } });
  assert.equal(q.code, 0, q.all);
  assert.doesNotMatch(q.out, /still starting/);
  // Nothing of the note outlives the start: run as install.sh runs it (its stdout also on fd 3),
  // with the real minute between notes, the output ends when polvo does, not a minute later.
  const t0 = Date.now();
  const held = spawnSync("/bin/bash", ["-c", 'exec 3>&1; exec /bin/bash "$0" restart', path.join(w.dir, "bin/polvo")], {
    env: {
      PATH: `${w.bin}:${realTools()}`,
      HOME: w.base,
      TMPDIR: w.base,
      LANG: "C",
      STUB_STATE: w.state,
      STUB_ROOT: w.root,
      POLVO_INSTALL_TEST: "1",
      POLVO_SANDBOX_ROOT: w.root,
      POLVO_NONINTERACTIVE: "1",
    },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(held.status, 0, `${held.stdout}${held.stderr}`);
  assert.ok(Date.now() - t0 < 20_000, `the output stayed open ${Date.now() - t0} ms after polvo ended`);
  // The budget itself: the workspace's start period, 600 s unless .env says otherwise.
  const compose = readFileSync(path.join(ROOT, "deploy/workspace/compose.yaml"), "utf8");
  assert.match(compose, /^ {6}start_period: \$\{POLVO_START_PERIOD:-600s\}$/m);
});

test("an interrupted start leaves no note loop behind: Ctrl-C to the group or TERM to polvo ends it, and the output closes", async () => {
  for (const how of ["SIGINT to the group", "SIGTERM to polvo"]) {
    const w = world();
    writeFileSync(path.join(w.state, "up-slow"), "4");
    // Its own process group, as a terminal runs it. Node gives the child every signal at its
    // default (SIGINT included), so the shell's own handling is what is tested.
    const child = spawn("/bin/bash", [path.join(w.dir, "bin/polvo"), "restart"], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: `${w.bin}:${realTools()}`,
        HOME: w.base,
        TMPDIR: w.base,
        LANG: "C",
        STUB_STATE: w.state,
        STUB_ROOT: w.root,
        POLVO_INSTALL_TEST: "1",
        POLVO_SANDBOX_ROOT: w.root,
        POLVO_NONINTERACTIVE: "1",
        POLVO_START_NOTE_EVERY: "1",
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const closed = new Promise((res) => child.on("close", () => res(true)));
    for (let i = 0; i < 80 && !out.includes("still starting"); i++) await delay(100);
    assert.match(out, /still starting/, `${how}: the loop never ran`);
    if (how.startsWith("SIGINT")) process.kill(-child.pid, "SIGINT");
    else process.kill(child.pid, "SIGTERM");
    // The stub's own `up` (4 s) may hold the output a little after a TERM to polvo alone.
    const ended = await Promise.race([closed, delay(6000).then(() => false)]);
    let left = true;
    for (let i = 0; i < 30 && left; i++) {
      try {
        process.kill(-child.pid, 0);
        await delay(100);
      } catch {
        left = false;
      }
    }
    // Never leave a loop running on the test host, whatever the verdict.
    if (left) process.kill(-child.pid, "SIGKILL");
    assert.ok(ended, `${how}: the output stayed open:\n${out}`);
    assert.ok(!left, `${how}: a process of polvo's group was still running 3 s after the output closed`);
  }
});

// ── upgrade and rollback ────────────────────────────────────────────────────────────────────

test("upgrade with no version reads the newest published release's install.sh", () => {
  const w = world();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  // Nothing published: says so, changes nothing.
  let r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /cannot download https:\/\/example\.test\/latest\/install\.sh/);
  // The same version: nothing to do.
  latest(w, { version: "0.2.0", digest: POLVO_D1, sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /already on 0\.2\.0/);
  // An older one (this install is ahead of what is published): nothing to do.
  latest(w, { version: "0.1.9", digest: POLVO_D2, sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /already on 0\.2\.0; the newest published release is 0\.1\.9/);
  assert.doesNotMatch(log(w), /^install\.sh /m);
  // A newer one, with its digest.
  latest(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), new RegExp(`^install\\.sh --dir \\S+ --version 0\\.3\\.0 --digest ${POLVO_D2} --digest-from-release `, "m"));
  assert.equal(env(w).POLVO_VERSION, "0.3.0");
  // A latest install.sh without a digest is refused.
  latest(w, { version: "0.4.0", digest: "", sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /pins no image digest/);
});

test("upgrade: release candidates are ordered (rc.1 < rc.2 < the release)", () => {
  const w = world({ install: { version: "0.2.0-rc.1" } });
  latest(w, { version: "0.2.0-rc.2", digest: POLVO_D2, sandboxDigest: D1 });
  release(w, { version: "0.2.0-rc.2", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  let r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_VERSION, "0.2.0-rc.2");
  latest(w, { version: "0.2.0-rc.10", digest: POLVO_D1, sandboxDigest: D1 });
  release(w, { version: "0.2.0-rc.10", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_VERSION, "0.2.0-rc.10");
  latest(w, { version: "0.2.0-rc.9", digest: POLVO_D2, sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "--no-backup"]);
  assert.match(r.out, /already on 0\.2\.0-rc\.10/);
});

/** GitHub's list of releases (newest first, pre-releases included), as POLVO_RELEASE_LIST_URL serves it. */
function releaseList(w, versions) {
  const f = path.join(w.state, "www/list.json");
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(
    f,
    JSON.stringify(versions.map((v) => ({ tag_name: `v${v}`, prerelease: v.includes("-"), draft: false })), null, 2),
  );
}
/** A release's own install.sh where POLVO_RELEASE_BASE_URL/v<version>/ serves it. */
function published(w, rel) {
  const f = path.join(w.state, "www/rel", `v${rel.version}`, "install.sh");
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, installSh(rel));
}
const LIST_ENV = {
  POLVO_RELEASE_LIST_URL: "https://example.test/list.json",
  POLVO_RELEASE_BASE_URL: "https://example.test/rel",
};

test("upgrade with no version on a release candidate looks at every published release, pre-releases included (latest skips them)", () => {
  const w = world({ install: { version: "0.2.0-rc.1" } });
  const extraEnv = LIST_ENV;
  // The list cannot be read: says so, changes nothing.
  let r = polvo(w, ["upgrade", "--no-backup"], { extraEnv });
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /cannot read the list of releases at https:\/\/example\.test\/list\.json/);
  assert.equal(env(w).POLVO_VERSION, "0.2.0-rc.1");
  // Nothing newer than this candidate: an honest no-op, exit 0.
  releaseList(w, ["0.2.0-rc.1", "0.1.0"]);
  r = polvo(w, ["upgrade", "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /already on 0\.2\.0-rc\.1; the newest published release \(pre-releases included\) is 0\.2\.0-rc\.1/);
  assert.doesNotMatch(log(w), /^install\.sh /m);
  // A newer candidate: its own install.sh gives the digest.
  releaseList(w, ["0.2.0-rc.2", "0.2.0-rc.1", "0.1.0"]);
  published(w, { version: "0.2.0-rc.2", digest: POLVO_D2, sandboxDigest: D1 });
  release(w, { version: "0.2.0-rc.2", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), new RegExp(`^install\\.sh --dir \\S+ --version 0\\.2\\.0-rc\\.2 --digest ${POLVO_D2} `, "m"));
  assert.equal(env(w).POLVO_VERSION, "0.2.0-rc.2");
  // The final release is newer than every candidate of it; the list's order does not matter.
  releaseList(w, ["0.2.0-rc.2", "0.2.0", "0.2.0-rc.1"]);
  published(w, { version: "0.2.0", digest: POLVO_D1, sandboxDigest: D1 });
  release(w, { version: "0.2.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_VERSION, "0.2.0");
  // 0.2.0 is not a candidate: latest is asked again, not the list (which would offer 0.3.0-rc.1).
  releaseList(w, ["0.3.0-rc.1", "0.2.0"]);
  latest(w, { version: "0.2.0", digest: POLVO_D1, sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /already on 0\.2\.0/);
  assert.equal(log(w).match(/^curl .*example\.test\/latest\/install\.sh$/gm)?.length, 1, log(w));
});

test("upgrade with no version on a release candidate refuses a release whose install.sh names another version", () => {
  const w = world({ install: { version: "0.2.0-rc.1" } });
  releaseList(w, ["0.2.0-rc.2", "0.2.0-rc.1"]);
  published(w, { version: "0.2.9", digest: POLVO_D2, sandboxDigest: D1 });
  mkdirSync(path.join(w.state, "www/rel/v0.2.0-rc.2"), { recursive: true });
  copyFileSync(path.join(w.state, "www/rel/v0.2.9/install.sh"), path.join(w.state, "www/rel/v0.2.0-rc.2/install.sh"));
  const r = polvo(w, ["upgrade", "--no-backup"], { extraEnv: LIST_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /names version 0\.2\.9, not 0\.2\.0-rc\.2/);
  assert.equal(env(w).POLVO_VERSION, "0.2.0-rc.1");
  assert.doesNotMatch(log(w), /^install\.sh /m);
});

test("upgrade to the installed version without --digest does nothing (rc.1 live QA, finding 6)", () => {
  const w = world();
  const r = polvo(w, ["upgrade", "0.2.0", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /already on 0\.2\.0; nothing to do/);
  assert.doesNotMatch(r.all, /upgrade 0\.2\.0 -> 0\.2\.0/);
  assert.doesNotMatch(log(w), /^install\.sh |^docker compose .* stop/m);
  assert.equal(env(w).POLVO_IMAGE_DIGEST, POLVO_D1);
});

test("upgrade <version> without --digest reads that release's own install.sh for the digest (#129)", () => {
  const w = world();
  const extraEnv = { POLVO_RELEASE_BASE_URL: "https://example.test/rel" };
  release(w, { version: "0.3.0-rc.1", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  // Not published (or offline): says so and how to give the digest by hand; nothing changes.
  let r = polvo(w, ["upgrade", "0.3.0-rc.1", "--no-backup"], { extraEnv });
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /cannot download https:\/\/example\.test\/rel\/v0\.3\.0-rc\.1\/install\.sh/);
  assert.match(r.err, /polvo upgrade 0\.3\.0-rc\.1 --digest sha256:/);
  assert.doesNotMatch(log(w), /^install\.sh /m);
  assert.equal(env(w).POLVO_VERSION, "0.2.0");
  // Its install.sh names another version: refused.
  published(w, { version: "0.2.9", digest: POLVO_D2, sandboxDigest: D1 });
  mkdirSync(path.join(w.state, "www/rel/v0.3.0-rc.1"), { recursive: true });
  copyFileSync(path.join(w.state, "www/rel/v0.2.9/install.sh"), path.join(w.state, "www/rel/v0.3.0-rc.1/install.sh"));
  r = polvo(w, ["upgrade", "0.3.0-rc.1", "--no-backup"], { extraEnv });
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /names version 0\.2\.9, not 0\.3\.0-rc\.1/);
  assert.doesNotMatch(log(w), /^install\.sh /m);
  // Its install.sh pins no digest: not upgraded to a tag alone.
  published(w, { version: "0.3.0-rc.1", digest: "", sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "0.3.0-rc.1", "--no-backup"], { extraEnv });
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /pins no image digest/);
  assert.doesNotMatch(log(w), /^install\.sh /m);
  // Published with its digest: one command, the digest taken from it.
  published(w, { version: "0.3.0-rc.1", digest: POLVO_D2, sandboxDigest: D1 });
  r = polvo(w, ["upgrade", "0.3.0-rc.1", "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), /^curl .*example\.test\/rel\/v0\.3\.0-rc\.1\/install\.sh$/m);
  // install.sh is told the digest was read, so it checks it against the release it verifies.
  assert.match(log(w), new RegExp(`^install\\.sh --dir \\S+ --version 0\\.3\\.0-rc\\.1 --digest ${POLVO_D2} --digest-from-release `, "m"));
  assert.equal(env(w).POLVO_VERSION, "0.3.0-rc.1");
  assert.equal(env(w).POLVO_IMAGE_DIGEST, POLVO_D2);
});

test("upgrade: a digest read from a release's install.sh that is not the one in the install.sh install.sh verifies is refused; .env unchanged", () => {
  // Named version: polvo reads one install.sh (POLVO_D2), the release install.sh fetches pins another.
  const w = world();
  const extraEnv = { POLVO_RELEASE_BASE_URL: "https://example.test/rel" };
  const before = env(w);
  published(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1 });
  release(w, { version: "0.3.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  let r = polvo(w, ["upgrade", "0.3.0", "--no-backup"], { extraEnv });
  assert.equal(r.code, 1, r.all);
  assert.match(log(w), new RegExp(`^install\\.sh --dir \\S+ --version 0\\.3\\.0 --digest ${POLVO_D2} --digest-from-release `, "m"));
  assert.match(r.err, new RegExp(`${POLVO_D2}.*${POLVO_D1}`));
  assert.match(r.err, /could not fetch 0\.3\.0; still on 0\.2\.0/);
  assert.deepEqual(env(w), before);
  // No version: the newest release's install.sh is read the same way, and checked the same way.
  const w2 = world();
  const before2 = env(w2);
  latest(w2, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1 });
  release(w2, { version: "0.3.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha: w2.scSha });
  r = polvo(w2, ["upgrade", "--no-backup"]);
  assert.equal(r.code, 1, r.all);
  assert.match(log(w2), /^install\.sh .* --digest-from-release /m);
  assert.match(r.err, new RegExp(`${POLVO_D2}.*${POLVO_D1}`));
  assert.deepEqual(env(w2), before2);
  // A --digest given by hand is the operator's: not marked as read, so a re-pin still works.
  r = polvo(w2, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w2), new RegExp(`^install\\.sh --dir \\S+ --version 0\\.3\\.0 --digest ${POLVO_D2} --yes `, "m"));
  assert.equal(env(w2).POLVO_IMAGE_DIGEST, POLVO_D2);
});

test("upgrade <version> with --digest or --allow-unpinned, or not like 1.2.3, reads no release's install.sh", () => {
  const w = world();
  const extraEnv = { POLVO_RELEASE_BASE_URL: "https://example.test/rel" };
  // A version that is not one is refused before anything is fetched.
  let r = polvo(w, ["upgrade", "../x", "--no-backup"], { extraEnv });
  assert.equal(r.code, 1, r.all);
  assert.match(r.err, /is not a version like 1\.2\.3/);
  assert.doesNotMatch(log(w), /^curl .*example\.test\/rel/m);
  // --digest given: the release's install.sh is not needed (none is published here).
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w), /^curl .*example\.test\/rel/m);
  assert.doesNotMatch(log(w), /--digest-from-release/);
  assert.equal(env(w).POLVO_VERSION, "0.3.0");
  // --allow-unpinned: by tag, as asked; nothing is read either.
  release(w, { version: "0.4.0", digest: POLVO_D1, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  r = polvo(w, ["upgrade", "0.4.0", "--allow-unpinned", "--no-backup"], { extraEnv });
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w), /^curl .*example\.test\/rel/m);
  assert.match(log(w), /^install\.sh --dir \S+ --version 0\.4\.0 --allow-unpinned /m);
});

test("upgrade on a sandboxed install: a new template digest is pulled and pinned under a raised version, before the start; rollback pins the old one again", () => {
  const w = sandboxed();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha });
  let r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  let l = log(w);
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D2}`);
  assert.equal(tplValue(w, "version"), "0.1.1");
  assert.match(l, new RegExp(`^docker pull ${esc(IMAGE)}@${D2}$`, "m"));
  // Order: polvo stopped, template pinned, server restarted, polvo started, verified.
  const stop = l.search(/compose .* stop$/m);
  const pin = l.indexOf("template pin polvo");
  const restart = l.indexOf("systemctl restart sandcrab-server");
  const up = l.search(/compose .* up -d --wait --no-build$/m);
  assert.ok(stop >= 0 && stop < pin && pin < restart && restart < up, l);
  assert.doesNotMatch(l, /^curl .*sandcrab-0\.1\.0/m, "the same Sandcrab pin was downloaded again");
  let e = env(w);
  assert.equal(e.POLVO_VERSION, "0.3.0");
  assert.equal(e.POLVO_ISOLATION, "sandcrab");
  assert.equal(e.POLVO_SANDBOX_DIGEST, D2);
  assert.equal(e.POLVO_PREVIOUS_SANDBOX_DIGEST, D1);
  // The snapshot holds the release's Sandcrab files of before.
  assert.ok(existsSync(path.join(w.dir, "rollback/sandcrab/sandcrab-template.toml")));
  clearLog(w);
  r = polvo(w, ["rollback"]);
  assert.equal(r.code, 0, r.all);
  l = log(w);
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D1}`);
  assert.equal(tplValue(w, "version"), "0.1.2");
  assert.match(l, /template pin polvo/);
  assert.match(l, /^systemctl restart sandcrab-server$/m);
  assert.ok(l.indexOf("template pin polvo") < l.search(/compose .* up -d --wait --no-build$/m), l);
  e = env(w);
  assert.equal(e.POLVO_VERSION, "0.2.0");
  assert.equal(e.POLVO_ISOLATION, "sandcrab");
  assert.equal(e.POLVO_SANDBOX_DIGEST, D1);
  assert.equal(e.POLVO_PREVIOUS_SANDBOX_DIGEST, D2);
});

test("upgrade on a sandboxed install with the same template digest pins nothing and leaves the server alone", () => {
  const w = sandboxed();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  const r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w), /template pin|^systemctl (restart|enable)/m);
  assert.equal(tplValue(w, "version"), "0.1.0");
  assert.equal(env(w).POLVO_ISOLATION, "sandcrab");
});

test("upgrade with a new Sandcrab pin installs that archive; rollback never downgrades Sandcrab", () => {
  const w = sandboxed();
  const sha11 = archive(w, "0.1.1");
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.1", scSha: sha11 });
  let r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), /^curl .*\/v0\.1\.1\/sandcrab-0\.1\.1-x86_64-unknown-linux-gnu\.tar\.gz$/m);
  assert.match(log(w), /^systemctl restart sandcrab-server$/m);
  assert.equal(readFileSync(at(w, "usr/local/lib/sandcrab/crabd"), "utf8"), "crabd 0.1.1\n");
  assert.equal(env(w).POLVO_SANDCRAB_VERSION, "0.1.1");
  assert.equal(env(w).POLVO_SANDCRAB_SHA256, sha11);
  clearLog(w);
  r = polvo(w, ["rollback"]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w), /^curl .*sandcrab-0\.1\.0/m);
  assert.match(r.out, /Sandcrab 0\.1\.1 stays/);
  assert.equal(readFileSync(at(w, "usr/local/lib/sandcrab/crabd"), "utf8"), "crabd 0.1.1\n");
  assert.equal(env(w).POLVO_VERSION, "0.2.0");
  assert.equal(env(w).POLVO_SANDCRAB_VERSION, "0.1.1");
  assert.equal(env(w).POLVO_SANDCRAB_SHA256, sha11);
  // And a later `on` does not downgrade it either.
  clearLog(w);
  assert.equal(polvo(w, ["sandbox", "on", "--yes"]).code, 0);
  assert.doesNotMatch(log(w), /^curl /m);
});

test("upgrade: a re-pin that fails finishes the upgrade on users and says why; a rollback keeps users, and sandbox on turns it on again", () => {
  const w = sandboxed();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha });
  writeFileSync(path.join(w.state, "template-pull-fail"), "");
  let r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /The sandbox could not be re-pinned: the template image .*@sha256:2+ could not be pulled: denied\. Polvo runs with users isolation\. Fix that and run: sudo polvo sandbox on/);
  assert.equal(env(w).POLVO_VERSION, "0.3.0");
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
  rmSync(path.join(w.state, "template-pull-fail"));
  clearLog(w);
  r = polvo(w, ["rollback"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_VERSION, "0.2.0");
  assert.equal(env(w).POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
  r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(env(w).POLVO_ISOLATION, "sandcrab");
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D1}`);
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "sandcrab");
});

test("rollback keeps the isolation of now: a sandbox turned on after the upgrade stays on, its old template pinned again", () => {
  const w = world();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha });
  let r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(readFileSync(path.join(w.dir, "rollback/.env"), "utf8").match(/^POLVO_ISOLATION=(.*)$/m)[1], "users");
  r = polvo(w, ["sandbox", "on", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D2}`);
  clearLog(w);
  r = polvo(w, ["rollback"]);
  assert.equal(r.code, 0, r.all);
  const e = env(w);
  assert.equal(e.POLVO_VERSION, "0.2.0");
  assert.equal(e.POLVO_ISOLATION, "sandcrab");
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D1}`);
  assert.match(log(w), /template pin polvo/);
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "sandcrab");
  assert.doesNotMatch(r.all, /could not be re-pinned/);
});

test("rollback keeps the isolation of now: a sandbox turned off after the upgrade stays off, and nothing is pinned", () => {
  const w = sandboxed();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha });
  let r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  r = polvo(w, ["sandbox", "off"]);
  assert.equal(r.code, 0, r.all);
  clearLog(w);
  r = polvo(w, ["rollback"]);
  assert.equal(r.code, 0, r.all);
  const e = env(w);
  assert.equal(e.POLVO_VERSION, "0.2.0");
  assert.equal(e.POLVO_ISOLATION, "users");
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "users");
  assert.doesNotMatch(log(w), /template pin|^systemctl /m);
  // The template on the host is still the one the upgrade pinned: nothing touched it.
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D2}`);
});

test("upgrade: when the new version fails its checks, the automatic rollback pins the old template again", () => {
  const w = sandboxed();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D2, scVersion: "0.1.0", scSha: w.scSha });
  writeFileSync(path.join(w.state, "verify-fail-0.3.0"), "");
  const r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /rolling back to 0\.2\.0/);
  assert.equal(env(w).POLVO_VERSION, "0.2.0");
  assert.equal(tplValue(w, "image"), `${IMAGE}@${D1}`);
  assert.equal(count(log(w), /template pin polvo/g), 2);
  assert.equal(env(w).POLVO_SANDBOX_DIGEST, D1);
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "sandcrab");
  // The old version is checked after the rollback too: polvo verify ran on 0.3.0, then on 0.2.0.
  const l = log(w);
  const lastUp = [...l.matchAll(/compose .* up /gm)].at(-1)?.index ?? Infinity;
  assert.ok(l.lastIndexOf("polvo.mjs verify") > lastUp, l);
  assert.equal(count(l, /polvo\.mjs verify/g), 2);
});

test("upgrade: when the old version fails its wall check after the automatic rollback too, the stack is stopped (exit 5)", () => {
  const w = world();
  release(w, { version: "0.3.0", digest: POLVO_D2, sandboxDigest: D1, scVersion: "0.1.0", scSha: w.scSha });
  writeFileSync(path.join(w.state, "verify-fail-0.3.0"), "");
  writeFileSync(path.join(w.state, "verify-fail-0.2.0"), "");
  const r = polvo(w, ["upgrade", "0.3.0", "--digest", POLVO_D2, "--no-backup"]);
  assert.equal(r.code, 5, r.all);
  assert.match(r.all, /rolling back to 0\.2\.0/);
  assert.match(r.err, /the isolation check failed after the rollback to 0\.2\.0, so the stack was stopped/);
  assert.doesNotMatch(r.err, /back on 0\.2\.0/);
  assert.equal(env(w).POLVO_VERSION, "0.2.0");
  assert.ok(!existsSync(path.join(w.state, "up")), "the old version runs without verified walls");
  const l = log(w);
  const lastStop = [...l.matchAll(/compose .* stop$/gm)].at(-1)?.index ?? -1;
  assert.ok(lastStop > l.lastIndexOf("polvo.mjs verify"), l);
  assert.equal(count(l, /polvo\.mjs verify/g), 2);
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")));
});

// ── uninstall ───────────────────────────────────────────────────────────────────────────────

test("uninstall on a server install asks nothing about volumes it does not have; it names the host folders and the command's link to remove by hand", () => {
  const hint =
    "the data is in the host folders /var/lib/polvo and /opt/polvo-harness, which polvo never deletes. To remove the rest by hand (cannot be undone): sudo rm -rf /var/lib/polvo /opt/polvo-harness; sudo rm /usr/local/bin/polvo";
  for (const args of [[], ["--delete-data", "--yes"]]) {
    const w = world();
    const r = polvo(w, ["uninstall", ...args], { tty: "y\ndelete\n" });
    assert.equal(r.code, 0, `${args}: ${r.all}`);
    assert.doesNotMatch(r.all, /Also delete all of polvo's data|Type "delete"|Lost for good|volume polvo-ws_\w+ does not exist|kept the volumes/, `${args}`);
    assert.ok(r.all.includes(hint), `${args}: ${r.all}`);
    assert.doesNotMatch(log(w), /^docker volume (rm|inspect)/m);
    assert.ok(existsSync(at(w, "var/lib/polvo/repos")));
    assert.match(log(w), /compose .* down --remove-orphans$/m);
  }
});

test("uninstall removes the Sandcrab service and files only when polvo installed them", () => {
  const w = sandboxed();
  const r = polvo(w, ["uninstall", "--yes"]);
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  assert.match(l, /^systemctl disable --now sandcrab-server$/m);
  assert.match(l, /^systemctl daemon-reload$/m);
  for (const p of [
    "usr/local/bin/sandcrab",
    "usr/local/lib/sandcrab",
    "etc/sandcrab",
    "var/lib/sandcrab",
    "srv/sandcrab-scratch",
    "run/sandcrab-server",
    "etc/systemd/system/sandcrab-server.service",
    "etc/systemd/system/sandcrab-server.service.d",
  ])
    assert.ok(!existsSync(at(w, p)), `${p} is still there`);
  // Polvo's data is never touched, and its settings no longer name the sandbox.
  assert.ok(existsSync(at(w, "var/lib/polvo/repos")));
  const e = env(w);
  assert.equal(e.POLVO_ISOLATION, "users");
  assert.equal(e.POLVO_SANDCRAB_OWNED, "");
  // A Sandcrab polvo did not install is left alone.
  const f = world();
  writeFileSync(at(f, "usr/local/bin/sandcrab"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(at(f, "etc/systemd/system/sandcrab-server.service"), "[Service]\n");
  const u = polvo(f, ["uninstall", "--yes"]);
  assert.equal(u.code, 0, u.all);
  assert.match(u.out, /Sandcrab on this server was not installed by polvo; it is left alone/);
  assert.ok(existsSync(at(f, "usr/local/bin/sandcrab")));
  assert.ok(existsSync(at(f, "etc/systemd/system/sandcrab-server.service")));
  assert.doesNotMatch(log(f), /^systemctl /m);
});
