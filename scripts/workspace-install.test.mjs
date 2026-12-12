// The container installer (deploy/workspace/install.sh), its `polvo` command and the volume mode of
// deploy/workspace/backup.sh and restore.sh, run against stubs: `docker`, `podman`, `docker-compose`,
// `brew`, `colima`, `curl`, `open`, `sudo`, `uname` and `sysctl` are small scripts in a temp
// folder, and PATH holds only them plus links to the real basic tools (so a real docker on this
// machine is never reached). Every stub logs its arguments; the tests read the log and the files.
// Nothing here talks to a real runtime, downloads, or uses sudo. HOME is a temp folder.
//
//   node --test scripts/workspace-install.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL = path.join(ROOT, "deploy/workspace/install.sh");
/**
 * This clone's version, API_VERSION in apps/api/src/compose.ts, read as install.sh reads it: what
 * an install from this clone runs and what a release built from it is. VERSION_RX is the same as
 * regular-expression text, so a version bump changes no test.
 */
const VERSION = (() => {
  const text = readFileSync(path.join(ROOT, "apps/api/src/compose.ts"), "utf8");
  const m = /^const API_VERSION = "([^"]*)";$/m.exec(text);
  if (!m) throw new Error("API_VERSION not found in apps/api/src/compose.ts");
  return m[1];
})();
const VERSION_RX = VERSION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TMP = mkdtempSync(path.join(tmpdir(), "polvo-install-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// ── Stubs ───────────────────────────────────────────────────────────────────────────────────

const ENGINE = String.raw`#!/bin/bash
# docker and podman. $S/mode: running | stopped | colima | podman | engine (Docker Engine on a
# Linux server, #73) | denied (Docker Engine runs, but this user is not in the docker group) |
# stopped-config (stopped, and ~/.docker/config.json unreadable: a "permission denied" warning)
me=$(basename "$0")
S=$STUB_STATE
printf '%s %s\n' "$me" "$*" >>"$S/log"
printf '%s %s DOCKER_HOST=%s DOCKER_CONTEXT=%s CONTAINER_HOST=%s\n' "$me" "$1" "${"${DOCKER_HOST-}"}" "${"${DOCKER_CONTEXT-}"}" "${"${CONTAINER_HOST-}"}" >>"$S/env.log"
mode=$(cat "$S/mode" 2>/dev/null || echo running)
reachable() {
  case $mode in
    running | engine) return 0 ;;
    stopped | denied | stopped-config) return 1 ;;
    colima) [ -f "$S/colima-up" ] && [ "${"${DOCKER_HOST-}"}" = "unix://$HOME/.colima/polvo/docker.sock" ] ;;
    podman) [ "${"${DOCKER_HOST-}${CONTAINER_HOST-}"}" != "" ] && [ -f "$S/podman-up" ] ;;
  esac
}
key() { printf '%s' "$*" | tr -c 'A-Za-z0-9._-' '_'; }
# Containers and networks live in $S/objects, one per line:
#   <kind> <id> <name> <project> <service> <install label or -> <running|exited|-> [<compose working dir>]
# Failure hooks (files in $S): ps-fail, netls-fail, volls-fail (the listing fails), inspect-fail
# (a container is there but inspect --format fails, as with a template a runtime does not know).
objects() { cat "$S/objects" 2>/dev/null || true; }
set_objects() { cat >"$S/objects.new"; mv "$S/objects.new" "$S/objects"; }
case $1 in
  --version) if [ "$me" = podman ]; then echo "podman version 6.2.0"; else echo "Docker version 29.1.3, build stub"; fi; exit 0 ;;
  context)
    case $2 in
      show) echo "${"${DOCKER_CONTEXT:-desktop-linux}"}" ;;
      inspect) echo "unix:///var/run/docker.sock" ;;
      *) echo "stub: docker context $2 is not allowed in these tests" >&2; exit 99 ;;
    esac
    exit 0 ;;
  machine) if [ -f "$S/podman-up" ]; then echo "running|$S/podman.sock"; else echo "stopped|$S/podman.sock"; fi; exit 0 ;;
  info)
    if [ "$mode" = denied ]; then
      echo 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/info": dial unix /var/run/docker.sock: connect: permission denied' >&2
      exit 1
    fi
    if [ "$mode" = stopped-config ]; then
      echo "WARNING: Error loading config file: open /home/u/.docker/config.json: permission denied" >&2
      echo "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /var/run/docker.sock: connect: no such file or directory" >&2
      exit 1
    fi
    reachable || { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
    case "$*" in *DockerRootDir*) echo /var/lib/docker; exit 0 ;; esac
    case $mode in
      engine) echo "Ubuntu 24.04.1 LTS|vps|29.1.3|8217731072|4|[name=seccomp,profile=builtin name=cgroupns]" ;;
      colima) echo "Ubuntu 24.04.4 LTS|colima-polvo|29.0.0|4294967296|2|[name=seccomp,profile=builtin name=cgroupns]" ;;
      podman) if [ "$me" = podman ]; then echo "fedora|localhost|6.2.0|4294967296|2|false"; else echo "fedora|localhost|6.2.0|4294967296|2|[name=seccomp,profile=default]"; fi ;;
      *) echo "Docker Desktop|docker-desktop|29.1.3|8217731072|8|[name=seccomp,profile=builtin name=cgroupns]" ;;
    esac
    exit 0 ;;
  version) echo "Docker Engine"; exit 0 ;;
  compose)
    shift
    proj=""
    wd=""
    while [ $# -gt 0 ]; do case $1 in --project-directory) wd=$2; shift 2 ;; -f) shift 2 ;; -p) proj=$2; shift 2 ;; *) break ;; esac; done
    case $1 in
      version) if [ "$mode" = colima ] || [ "$mode" = podman ]; then exit 1; fi; echo "2.40.3-desktop.1"; exit 0 ;;
      ps) [ -f "$S/up" ] && echo "abc123"; exit 0 ;;
      up)
        [ -f "$S/up-fail" ] && exit 1
        if [ -f "$S/boot-isolation-fail" ]; then touch "$S/crash-loop"; exit 1; fi
        touch "$S/up"
        id=$(sed -n 's/^POLVO_INSTALL_ID=//p' "$STUB_DIR_ENV" 2>/dev/null | tail -n 1)
        { objects | awk -v p="$proj" '$4 != p'
          for svc in workspace db test-db; do echo "container $proj-$svc-1 $proj-$svc-1 $proj $svc ${"${id:--}"} running $wd"; done
          echo "network ${"${proj}"}_polvo_net ${"${proj}"}_polvo_net $proj - ${"${id:--}"} -"
        } | set_objects
        exit 0 ;;
      stop) rm -f "$S/up" "$S/crash-loop"; objects | awk -v p="$proj" '$1 == "container" && $4 == p { $7 = "exited" } { print }' | set_objects; exit 0 ;;
      down) rm -f "$S/up" "$S/crash-loop"; objects | awk -v p="$proj" '$4 != p' | set_objects; exit 0 ;;
      run)
        # A one-off container of the workspace image (SQLite backup and restore, stack stopped).
        # Its entrypoint first removes the data volume's old tmp/ (entrypoint.sh, section 2).
        rm -rf "$S/volume/tmp"
        case "$*" in
          *db-user-count*)
            if [ -f "$S/accounts-fail" ]; then cat "$S/accounts-fail" >&2; exit 2; fi
            cat "$S/accounts" 2>/dev/null || echo 0; exit 0 ;;
          *db-restore*)
            # The copy is read from the volume, where restore.sh staged it. What of it the group or
            # others could read is noted in $S/staged-readable (it holds password hashes).
            for a in "$@"; do src=$a; done
            [ ! -d "$S/volume${"${src#/var/lib/polvo}"}" ] || find "$S/volume${"${src#/var/lib/polvo}"}" \( -perm -g+r -o -perm -o+r \) >>"$S/staged-readable"
            if [ -f "$S/restore-interrupt" ]; then
              # TERM to restore.sh while db-restore runs: the topmost restore.sh up the parents (the
              # nearer ones are its command-substitution subshells).
              p=$PPID; top=""
              while [ "$p" -gt 1 ]; do
                case $(ps -o args= -p "$p") in *restore.sh*) top=$p ;; *) [ -z "$top" ] || break ;; esac
                p=$(ps -o ppid= -p "$p" | tr -d ' ')
              done
              [ -n "$top" ] && kill -TERM "$top"
              exit 1
            fi
            if [ -f "$S/db-restore-fail" ] || [ ! -f "$S/volume${"${src#/var/lib/polvo}"}/manifest.json" ]; then
              echo "$src has no plain manifest.json: not a polvo SQLite backup" >&2; exit 1
            fi
            echo "Restored 2 database files from x (backup of 2026-11-25T00:00:00.000Z) into /var/lib/polvo/db."
            echo "The database as it was is in /var/lib/polvo/db.before-restore-20261125T000000Z; delete it once you are satisfied."
            exit 0 ;;
          *) exit 0 ;;
        esac ;;
      logs) [ -f "$S/boot-isolation-fail" ] && echo "workspace-1  | Error: POLVO_REQUIRE_ISOLATION=1 and the isolation self-test did not pass, so the API does not start."; exit 0 ;;
      exec)
        case "$*" in
          *verify*) if [ -f "$S/verify-fail" ] && [ "$(grep -c '^POLVO_VERSION=0.9.0' "$STUB_DIR_ENV" 2>/dev/null)" != 0 ]; then echo "FAIL a pool uid reached 1.1.1.1:443"; exit 1; fi; echo "ok  every wall"; exit 0 ;;
          *pg_dump*) printf 'PGDMP-stub'; exit 0 ;;
          # The dump's table of contents: $S/pg-list, when a test writes one (its space schemas).
          *"pg_restore --list"*) cat >/dev/null; cat "$S/pg-list" 2>/dev/null; exit 0 ;;
          *db-backup*) exit 0 ;;
          *"select count"* | *db-user-count*)
            if [ -f "$S/accounts-fail" ]; then cat "$S/accounts-fail" >&2; exit 2; fi
            cat "$S/accounts" 2>/dev/null || echo 0; exit 0 ;;
          *) cat >/dev/null; exit 0 ;;
        esac ;;
      *) exit 0 ;;
    esac ;;
  volume)
    case $2 in
      inspect)
        f="$S/vol-$(key "$3")"; [ -f "$f" ] || exit 1
        case "$*" in
          *org.polvera.polvo.dir*) cat "$S/voldir-$(key "$3")" 2>/dev/null || printf '<no value>' ;;
          *--format*) cat "$f" ;;
        esac
        exit 0 ;;
      create)
        shift 2; label=""; dir=""
        while [ $# -gt 1 ]; do
          case $1 in
            --label)
              case $2 in org.polvera.polvo.dir=*) dir=${"${2#*=}"} ;; *) label=${"${2#*=}"} ;; esac
              shift ;;
          esac
          shift
        done
        printf '%s' "$label" >"$S/vol-$(key "$1")"
        [ -z "$dir" ] || printf '%s' "$dir" >"$S/voldir-$(key "$1")"
        echo "$1"; exit 0 ;;
      rm) rm -f "$S/vol-$(key "$3")" "$S/voldir-$(key "$3")"; exit 0 ;;
      ls)
        [ -f "$S/volls-fail" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
        for f in "$S"/vol-*; do [ -e "$f" ] && echo "${"${f##*/vol-}"}"; done
        exit 0 ;;
    esac ;;
  container)
    [ "$2" = inspect ] || exit 0
    case "$*" in *--format*) [ -f "$S/inspect-fail" ] && { echo "template: :1: function \"index\" not defined" >&2; exit 1; } ;; esac
    objects | awk -v i="$3" '$1 == "container" && $2 == i { l = $6 == "-" ? "" : $6; wd = $8; for (k = 9; k <= NF; k++) wd = wd " " $k; print "/" $3 "|" l "|" wd; f = 1 } END { exit !f }'
    exit ;;
  image) [ -f "$S/img-$(key "$3")" ]; exit ;;
  pull)
    if [ -f "$S/pull-interrupt" ]; then kill -TERM "$(cat "$(dirname "$STUB_DIR_ENV")/.polvo.lock/pid")"; exit 1; fi
    if [ -f "$S/pull-fail" ]; then echo "denied" >&2; exit 1; fi
    touch "$S/img-$(key "$2")"; exit 0 ;;
  network)
    case $2 in
      ls)
        [ -f "$S/netls-fail" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
        case "$*" in
          *label=com.docker.compose.project=*) p=${"${*##*label=com.docker.compose.project=}"}; objects | awk -v p="${"${p%% *}"}" '$1 == "network" && $4 == p { print $2 }' ;;
          *) cat "$S/networks" 2>/dev/null ;;
        esac
        exit 0 ;;
      inspect)
        case "$*" in
          *org.polvera.polvo.install*) objects | awk -v i="$3" '$1 == "network" && $2 == i { l = $6 == "-" ? "" : $6; print $3 "|" l }' ;;
          *) grep "^$3 " "$S/networks-inspect" 2>/dev/null | cut -d' ' -f2- ;;
        esac
        exit 0 ;;
    esac ;;
  ps)
    [ -f "$S/ps-fail" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }
    shift; all=0; filters=""
    while [ $# -gt 0 ]; do case $1 in -a) all=1 ;; --filter) filters="$filters $2"; shift ;; esac; shift; done
    objects | while read -r kind id name proj svc inst state wd; do
      [ "$kind" = container ] || continue
      [ "$all" = 1 ] || [ "$state" = running ] || continue
      ok=1
      for f in $filters; do
        case $f in
          label=com.docker.compose.project=*) [ "$proj" = "${"${f#label=com.docker.compose.project=}"}" ] || ok=0 ;;
          label=com.docker.compose.service=*) [ "$svc" = "${"${f#label=com.docker.compose.service=}"}" ] || ok=0 ;;
          label=org.polvera.polvo.install=*) [ "$inst" = "${"${f#label=org.polvera.polvo.install=}"}" ] || ok=0 ;;
        esac
      done
      [ "$ok" = 1 ] && echo "$id"
    done
    exit 0 ;;
  run)
    case "$*" in
      *vapid-keys*)
        # The image's polvo.mjs vapid-keys (a server install with an https URL, #73).
        echo "POLVO_VAPID_PUBLIC_KEY=BStubPublicKeyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        echo "POLVO_VAPID_PRIVATE_KEY=StubPrivateKeyBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
        echo "POLVO_VAPID_SUBJECT=mailto:you@example.com"
        exit 0 ;;
      *"-C /var/lib/polvo/tmp/db-backup."*)
        # What polvo db-backup leaves in the volume's tmp/, as tar streams it out.
        # $S/sqlite-no-spaces: a copy without spaces/ (a database with no space, or a format change).
        d="$S/sqlite-copy"; rm -rf "$d"; mkdir -p "$d"
        echo '{}' >"$d/manifest.json"; printf 'SQLite format 3' >"$d/polvo.db"
        if [ ! -f "$S/sqlite-no-spaces" ]; then
          mkdir -p "$d/spaces"; printf 'SQLite format 3' >"$d/spaces/space_0123456789abcdef0123456789abcdef.db"
        fi
        COPYFILE_DISABLE=1 tar -cf - -C "$d" .; exit 0 ;;
      *"--entrypoint sh"*"tar --extract --file - --no-same-owner"*)
        # restore.sh staging the SQLite copy: its own script, run for real over $S/volume with the
        # container's umask (022); only the owner lookup is this machine's (stat -c is GNU's).
        script=""; prev=""
        for a in "$@"; do [ "$prev" = -c ] && [ -z "$script" ] && script=$a; prev=$a; d=$a; done
        case $d in /var/lib/polvo/?*) ;; *) echo "stub: staging outside the volume: $d" >&2; exit 99 ;; esac
        mkdir -p "$S/volume"
        script=$(printf '%s' "$script" | sed -e 's|\$(stat -c %u:%g /var/lib/polvo)|$(id -u):$(id -g)|')
        case $script in *"stat -c"*) echo "stub: the staging script's owner lookup changed" >&2; exit 99 ;; esac
        umask 022
        sh -c "$script" sh "$S/volume${"${d#/var/lib/polvo}"}"; exit ;;
      *"--entrypoint sh"*"find /var/lib/polvo -mindepth 1"* | *"--entrypoint sh"*"tar --create"*)
        # restore.sh replacing the volume's contents, or backup.sh archiving the user data: its own
        # script and arguments, run for real over $S/volume.
        script=""; prev=""; args=()
        for a in "$@"; do
          if [ -n "$script" ]; then args+=("$a"); elif [ "$prev" = -c ]; then script=$a; fi
          prev=$a
        done
        mkdir -p "$S/volume"
        # Only root may give a folder to root: here it stays this user's.
        script=$(printf '%s' "$script" | sed -e "s|/var/lib/polvo|$S/volume|g" -e 's|chown 0:0 |: chown 0:0 |g')
        # The container's tar is GNU tar, and the archive step uses its options. Where this
        # machine's tar is another (bsdtar on a Mac), its GNU tar (gtar) runs that step (#475).
        case $script in *"tar --create"*)
          if ! tar --version 2>/dev/null | grep -q 'GNU tar'; then
            command -v gtar >/dev/null || { echo "stub: the archive step needs GNU tar, as in the container; this machine has neither GNU tar nor gtar" >&2; exit 99; }
            PATH=$S/gnu-tar:$PATH
          fi ;;
        esac
        sh -c "$script" "${"${args[@]}"}"; exit ;;
      *"--entrypoint rm"*)
        for a in "$@"; do d=$a; done
        # stage-rm-fail-once: the first removal of a staged copy fails (cut short, say).
        case $d in /var/lib/polvo/db-restore-copy.*) if [ -f "$S/stage-rm-fail-once" ]; then rm -f "$S/stage-rm-fail-once"; exit 1; fi ;; esac
        case $d in /var/lib/polvo/?*) rm -rf "$S/volume${"${d#/var/lib/polvo}"}" ;; esac
        exit 0 ;;
      *--create*)
        # The real tar of this machine, with the excludes it was given, over $S/volume.
        excl=(); for a in "$@"; do case $a in --exclude=*) excl+=("$a") ;; esac; done
        mkdir -p "$S/volume"; tar -czf - "${"${excl[@]}"}" -C "$S/volume" .; exit 0 ;;
      *) cat >/dev/null; exit 0 ;;
    esac ;;
esac
exit 0
`;

const STUBS = {
  "docker-compose": String.raw`#!/bin/bash
printf 'docker-compose %s\n' "$*" >>"$STUB_STATE/log"
if [ "$1" = version ]; then echo "2.30.3"; exit 0; fi
exec -a docker "$STUB_ENGINE" compose "$@"
`,
  curl: String.raw`#!/bin/bash
printf 'curl %s\n' "$*" >>"$STUB_STATE/log"
out=""
url=""
while [ $# -gt 0 ]; do
  case $1 in -o) out=$2; shift ;; --proto | --max-time) shift ;; -*) ;; *) url=$1 ;; esac
  shift
done
case $url in
  */health) [ -f "$STUB_STATE/health-fail" ] && exit 7; exit 0 ;;
  */api/setup) if [ -f "$STUB_STATE/claimed" ]; then echo '{"needed":false}'; else echo '{"needed":true}'; fi; exit 0 ;;
  # A server install's reachability check (#73): any answer counts; $STUB_STATE/unreachable-<host> is none.
  https://ghcr.io/ | https://example.test/ | https://github.com/)
    h=$(printf '%s' "$url" | sed -e 's|^https://||' -e 's|/$||')
    [ -f "$STUB_STATE/unreachable-$h" ] && { echo "curl: (6) Could not resolve host: $h" >&2; exit 6; }
    exit 0 ;;
  # The script, when it runs, "installs" Docker: the engine stub joins the PATH.
  https://get.docker.com) printf '#!/bin/sh\necho "get-docker $*" >>"%s/getdocker.log"\nln -sf "$STUB_ENGINE" "$STUB_BIN/docker"\n' "$STUB_STATE" >"$out"; exit 0 ;;
  https://example.test/rel/*)
    f="$STUB_STATE/release/${"${url#https://example.test/rel/}"}"
    [ -f "$f" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
    cp "$f" "$out"; exit 0 ;;
  *) echo "curl: (22) The requested URL returned error: 404" >&2; exit 22 ;;
esac
`,
  brew: String.raw`#!/bin/bash
printf 'brew %s\n' "$*" >>"$STUB_STATE/log"
if [ "$1 $2" = "install colima" ]; then
  ln -sf "$STUB_ENGINE" "$STUB_BIN/docker"
  ln -sf "$STUB_BREWABLE/colima" "$STUB_BIN/colima"
  ln -sf "$STUB_BREWABLE/docker-compose" "$STUB_BIN/docker-compose"
fi
exit 0
`,
  colima: String.raw`#!/bin/bash
printf 'colima %s\n' "$*" >>"$STUB_STATE/log"
if [ "$1" = start ] && [ "$2" = --help ]; then
  echo "      --activate     set as active Docker/Kubernetes context on startup (default true)"
  [ -f "$STUB_STATE/colima-old" ] || echo "      --ssh-config   generate SSH config in ~/.ssh/config (default true)"
  exit 0
fi
if [ "$1" = start ]; then
  touch "$STUB_STATE/colima-up"
  case "$*" in
    *--ssh-config=false*) ;;
    *) if [ -f "$HOME/.ssh/config" ]; then { printf 'Include ~/.colima/ssh_config\n\n'; cat "$HOME/.ssh/config"; } >"$HOME/.ssh/config.x" && mv "$HOME/.ssh/config.x" "$HOME/.ssh/config"; fi ;;
  esac
fi
exit 0
`,
  open: `#!/bin/bash\nprintf 'open %s\\n' "$*" >>"$STUB_STATE/log"\n`,
  "xdg-open": `#!/bin/bash\nprintf 'xdg-open %s\\n' "$*" >>"$STUB_STATE/log"\n`,
  sudo: `#!/bin/bash\nprintf 'sudo %s\\n' "$*" >>"$STUB_STATE/log"\n`,
  uname: String.raw`#!/bin/bash
case $1 in -s) cat "$STUB_STATE/os" 2>/dev/null || echo Darwin ;; -m) cat "$STUB_STATE/arch" 2>/dev/null || echo arm64 ;; *) echo Darwin ;; esac
`,
  sysctl: String.raw`#!/bin/bash
case $2 in hw.memsize) echo 17179869184 ;; hw.ncpu) echo 8 ;; esac
`,
};

/**
 * `tar` for the archive step where this machine's tar is not GNU tar (#475): gtar, Homebrew's GNU
 * tar on a Mac. That build has no xattr support (it needs Linux's lgetxattr; the container's has
 * it) and says so once: that notice is about this machine, so it is dropped. Its other messages
 * and its exit code are the script's to read.
 */
const GNU_TAR = String.raw`#!/bin/bash
exec 3>&1
gtar "$@" 2>&1 >&3 3>&- | grep -vE '^[^ :]*tar: (XATTR|POSIX ACL) support is not available$' >&2
s=("${"${PIPESTATUS[@]}"}")
exit "${"${s[0]}"}"
`;

const REAL_TOOLS = [
  "bash",
  "sh",
  "env",
  "cat",
  "sed",
  "awk",
  "grep",
  "tr",
  "cut",
  "head",
  "tail",
  "mkdir",
  "mktemp",
  "chmod",
  "mv",
  "cp",
  "rm",
  "ls",
  "date",
  "sleep",
  "openssl",
  "shasum",
  "sha256sum",
  "tar",
  // GNU tar on a Mac (Homebrew), for the archive step (#475).
  "gtar",
  "df",
  "id",
  "dirname",
  "basename",
  "wc",
  "sort",
  "readlink",
  "cmp",
  "find",
  "touch",
  "tee",
  "xargs",
  "gzip",
  "ln",
  "du",
  "expr",
  "printf",
  "chown",
  "ps",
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

let n = 0;
/**
 * A fresh world: HOME, a stub bin folder with the given commands, a state folder.
 * runtime: "docker" (a docker CLI), "podman" (podman CLI only), "none".
 */
function world({
  runtime = "docker",
  mode = "running",
  brew = false,
  os = "Darwin",
  compose = false,
} = {}) {
  const base = path.join(TMP, `w${++n}`);
  const home = path.join(base, "home");
  const bin = path.join(base, "bin");
  const state = path.join(base, "state");
  const brewable = path.join(base, "brewable");
  for (const d of [home, bin, state, brewable]) mkdirSync(d, { recursive: true });
  const engine = path.join(base, "engine");
  writeFileSync(engine, ENGINE, { mode: 0o755 });
  for (const [name, body] of Object.entries(STUBS)) {
    const target = name === "colima" || name === "docker-compose" ? brewable : bin;
    writeFileSync(path.join(target, name), body, { mode: 0o755 });
  }
  if (runtime === "docker") symlinkSync(engine, path.join(bin, "docker"));
  if (runtime === "podman") {
    symlinkSync(engine, path.join(bin, "podman"));
    writeFileSync(path.join(state, "podman-up"), "");
  }
  if (compose || runtime === "podman")
    symlinkSync(path.join(brewable, "docker-compose"), path.join(bin, "docker-compose"));
  if (!brew) rmSync(path.join(bin, "brew"));
  mkdirSync(path.join(state, "gnu-tar"));
  writeFileSync(path.join(state, "gnu-tar", "tar"), GNU_TAR, { mode: 0o755 });
  writeFileSync(path.join(state, "mode"), mode);
  writeFileSync(path.join(state, "os"), os);
  writeFileSync(path.join(state, "log"), "");
  const dir = path.join(home, ".polvo");
  return { base, home, bin, state, dir, engine, brewable };
}

/** piped: the script is fed on stdin (`curl … | bash -s -- <args>`), from the folder `cwd`. */
function run(w, args, { tty, extraEnv = {}, cmd = INSTALL, cwd, piped = false } = {}) {
  const env = {
    PATH: `${w.bin}:${realTools()}`,
    HOME: w.home,
    TMPDIR: w.base,
    STUB_STATE: w.state,
    STUB_ENGINE: w.engine,
    STUB_BIN: w.bin,
    STUB_BREWABLE: w.brewable,
    STUB_DIR_ENV: path.join(w.dir, ".env"),
    LANG: "C",
    // POLVO_TTY counts only under this (m12).
    POLVO_INSTALL_TEST: "1",
    ...extraEnv,
  };
  if (tty !== undefined) {
    const f = path.join(w.base, "tty");
    writeFileSync(f, tty);
    env.POLVO_TTY = f;
    // A terminal session: its output on the terminal too, unless the test says it is redirected
    // (POLVO_TTY_OUT: "").
    env.POLVO_TTY_OUT ??= "1";
  }
  const r = piped
    ? spawnSync("/bin/bash", ["-s", "--", ...args], {
        env,
        cwd,
        input: readFileSync(cmd),
        encoding: "utf8",
        timeout: 60_000,
      })
    : spawnSync("/bin/bash", [cmd, ...args], { env, cwd, encoding: "utf8", timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

const log = (w) => readFileSync(path.join(w.state, "log"), "utf8");
const clearLog = (w) => writeFileSync(path.join(w.state, "log"), "");
const envOf = (file) =>
  Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
const mode = (p) => statSync(p).mode & 0o777;
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

/** A listener on a port the system picked; `close` frees it. */
async function holdPort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => resolve({ port: s.address().port, close: () => new Promise((r) => s.close(r)) }));
  });
}
async function freePort() {
  const h = await holdPort();
  await h.close();
  return h.port;
}
/** Two free ports, always different: both are held while the second is picked. */
async function ports() {
  const held = [await holdPort(), await holdPort()];
  await Promise.all(held.map((h) => h.close()));
  return held.map((h) => h.port);
}
/** `--port` and `--pages-port` on free ports: the defaults (4420, 4430) may be a running Polvo's. */
async function portArgs() {
  const [p1, p2] = await ports();
  return ["--port", String(p1), "--pages-port", String(p2)];
}

/** Calls that change a runtime or the machine; none may appear in a dry run. */
const MUTATING =
  /^(docker|podman) (volume create|volume rm|pull|run|context use)|compose .*\b(up|stop|down|exec)\b|^(brew|colima|sudo|open|xdg-open) /m;

// ── The installer's decisions ───────────────────────────────────────────────────────────────

test("runtime present: uses it as it is, scoped to its own processes, and installs", async () => {
  const w = world();
  const [p1, p2] = await ports();
  const r = run(
    w,
    ["--yes", "--no-open", "--port", p1, "--pages-port", p2, "--project", "t1"].map(String),
  );
  assert.equal(r.code, 0, r.all);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_DOCKER_CONTEXT, "desktop-linux");
  assert.equal(env.POLVO_RUNTIME, "docker-desktop");
  assert.equal(env.POLVO_COMPOSE, "plugin");
  assert.equal(env.COMPOSE_PROJECT_NAME, "t1");
  assert.equal(env.POLVO_DATA_VOLUME, "t1_data");
  // SQLite, the default: in the data volume, no Postgres overlay, no database volume.
  assert.equal(env.COMPOSE_FILE, undefined);
  assert.equal(env.POLVO_PG_VOLUME, undefined);
  assert.equal(env.POLVO_HOST_PORT, String(p1));
  assert.equal(env.POLVO_MEMORY, "5g");
  const l = log(w);
  assert.match(env.POLVO_INSTALL_ID, /^[0-9a-f]{32}$/);
  const label = `--label org.polvera.polvo.install=${env.POLVO_INSTALL_ID} --label org.polvera.polvo.dir=${w.dir}`;
  assert.ok(l.includes(`docker volume create ${label} t1_data`), l);
  assert.ok(l.includes(`docker volume create ${label} t1_harness`), l);
  assert.doesNotMatch(l, /volume create .*t1_pgdata/);
  assert.match(l, new RegExp(String.raw`docker pull ghcr\.io\/polvera-org\/polvo:${VERSION_RX}`));
  assert.match(
    l,
    /docker compose --project-directory \S+ -f \S+compose\.yaml -p t1 up -d --wait --no-build/,
  );
  assert.doesNotMatch(l, /compose\.postgres\.yaml/);
  assert.match(
    l,
    /exec -T -u polvo workspace node \/opt\/polvo\/current\/apps\/api\/bin\/polvo\.mjs verify/,
  );
  assert.doesNotMatch(l, /context use|^brew|^colima|^sudo|^open /m);
  // Every engine call carried the endpoint in its own environment.
  const calls = readFileSync(path.join(w.state, "env.log"), "utf8").trim().split("\n");
  const scoped = calls.filter((c) => !/ (--version|context) /.test(`${c} `));
  assert.ok(scoped.length > 5);
  for (const c of scoped) assert.match(c, /DOCKER_CONTEXT=desktop-linux/, c);
  // Secrets: 0600 in a 0700 dir, isolation required, never printed.
  assert.equal(mode(w.dir), 0o700);
  for (const f of ["polvo.env", "test-postgres.env", ".env"])
    assert.equal(mode(path.join(w.dir, f)), 0o600, f);
  assert.ok(!existsSync(path.join(w.dir, "postgres.env")), "postgres.env on a SQLite install");
  const pe = envOf(path.join(w.dir, "polvo.env"));
  assert.match(pe.CREDENTIALS_MASTER_KEY, /^[0-9a-f]{64}$/);
  assert.match(pe.BETTER_AUTH_SECRET, /^[0-9a-f]{64}$/);
  assert.match(pe.POLVO_SETUP_TOKEN, /^[0-9a-f]{32}$/);
  assert.equal(pe.POLVO_REQUIRE_ISOLATION, "1");
  assert.equal(pe.POLVO_PUBLIC_URL, `http://localhost:${p1}`);
  assert.equal(pe.POLVO_MAX_RUNS, "2");
  assert.equal(pe.DATABASE_URL, undefined);
  assert.equal(pe.POLVO_DB, undefined);
  const tpg = envOf(path.join(w.dir, "test-postgres.env")).POSTGRES_PASSWORD;
  assert.match(pe.POLVO_TEST_PG_URL, new RegExp(`^postgres://postgres:${tpg}@127\\.0\\.0\\.1:5442/postgres$`));
  for (const secret of [
    pe.CREDENTIALS_MASTER_KEY,
    pe.BETTER_AUTH_SECRET,
    pe.POLVO_SETUP_TOKEN,
    tpg,
  ]) {
    assert.ok(!r.all.includes(secret), "a secret was printed");
    assert.ok(!l.includes(secret), "a secret reached a command line");
  }
  assert.ok(existsSync(path.join(w.dir, "bin/polvo")));
  assert.match(r.out, /POLVO_SETUP_TOKEN/);
});

test("--postgres: postgres.env, DATABASE_URL, the overlay and the database volume; an existing install keeps its database", async () => {
  const w = world();
  const [p1, p2] = await ports();
  const args = ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)];
  const r = run(w, [...args, "--postgres", "--project", "t2"]);
  assert.equal(r.code, 0, r.all);
  const env = envOf(path.join(w.dir, ".env"));
  // By hand, `docker compose` names both files too.
  assert.equal(env.COMPOSE_FILE, "compose.yaml:compose.postgres.yaml");
  assert.equal(env.POLVO_PG_VOLUME, "t2_pgdata");
  const l = log(w);
  assert.match(l, /docker volume create .* t2_pgdata$/m);
  assert.match(
    l,
    /docker compose --project-directory \S+ -f \S+compose\.yaml -f \S+compose\.postgres\.yaml -p t2 up -d --wait --no-build/,
  );
  for (const f of ["polvo.env", "postgres.env", "test-postgres.env"])
    assert.equal(mode(path.join(w.dir, f)), 0o600, f);
  const pe = envOf(path.join(w.dir, "polvo.env"));
  const pg = envOf(path.join(w.dir, "postgres.env")).POSTGRES_PASSWORD;
  assert.match(pg, /^[0-9a-f]{48}$/);
  assert.equal(pe.DATABASE_URL, `postgres://polvo:${pg}@db:5432/polvo`);
  assert.ok(!r.all.includes(pg) && !l.includes(pg), "the database password was printed");
  // A re-run without the flag stays on Postgres (postgres.env decides).
  assert.equal(run(w, ["--yes", "--no-open"]).code, 0);
  assert.equal(envOf(path.join(w.dir, ".env")).COMPOSE_FILE, "compose.yaml:compose.postgres.yaml");
  // A SQLite install is not moved by the flag: refused, nothing written.
  const w2 = world();
  const [q1, q2] = await ports();
  assert.equal(run(w2, ["--yes", "--no-open", "--port", String(q1), "--pages-port", String(q2)]).code, 0);
  const before = sha(path.join(w2.dir, "polvo.env"));
  const r2 = run(w2, ["--yes", "--no-open", "--postgres"]);
  assert.equal(r2.code, 1, r2.all);
  assert.match(r2.all, /this install runs on SQLite .* --postgres is for a new install/);
  assert.ok(!existsSync(path.join(w2.dir, "postgres.env")));
  assert.equal(sha(path.join(w2.dir, "polvo.env")), before);
});

test("runtime present but stopped: says how to start it, changes nothing, exits 3", async () => {
  const w = world({ mode: "stopped" });
  const r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /Docker Desktop is installed but not running: open it/);
  assert.ok(!existsSync(w.dir));
  assert.doesNotMatch(log(w), MUTATING);
});

test("Linux, Docker runs but this user may not reach it: says so, not that it is stopped; changes nothing, exits 3", () => {
  const w = world({ os: "Linux", mode: "denied" });
  const r = run(w, ["--yes", "--no-open", "--wait-runtime=3"], { extraEnv: { DOCKER_CONTEXT: "default" } });
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /Docker runs, but this user cannot reach it \(permission denied on its socket\): you are not in the docker group/);
  assert.match(r.all, /sudo usermod -aG docker "\$USER", then log out and in again/);
  // Waiting cannot help: no wait, no "not running", no "start docker".
  assert.doesNotMatch(r.all, /not running|did not start in time|systemctl start docker/);
  assert.ok(!existsSync(w.dir));
  assert.doesNotMatch(log(w), MUTATING);
  // A stopped daemon whose client config is unreadable also prints "permission denied" (a
  // warning): that is the stopped path, with its wait, not the docker group.
  const s = world({ os: "Linux", mode: "stopped-config" });
  const q = run(s, ["--yes", "--no-open", "--wait-runtime=3"], { extraEnv: { DOCKER_CONTEXT: "default" } });
  assert.equal(q.code, 3, q.all);
  assert.match(q.all, /did not start in time/);
  assert.doesNotMatch(q.all, /cannot reach it|usermod/);
});

test("runtime present but stopped, --wait-runtime: waits, then gives up with the same hint", () => {
  const w = world({ mode: "stopped" });
  const r = run(w, ["--yes", "--no-open", "--wait-runtime=3"]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /did not start in time/);
});

test("no runtime, no consent: explains both options, installs nothing (no terminal, and --yes is not consent)", () => {
  const w = world({ runtime: "none", brew: true });
  const r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /colima {10}Colima/);
  assert.match(r.all, /docker-desktop {2}Docker Desktop/);
  assert.match(r.all, /--install-runtime=colima/);
  assert.doesNotMatch(log(w), /^brew/m);
});

test("no runtime, declined at the prompt: installs nothing", () => {
  const w = world({ runtime: "none", brew: true });
  const r = run(w, ["--no-open"], { tty: "none\n" });
  assert.equal(r.code, 3, r.all);
  assert.doesNotMatch(log(w), /^brew/m);
  assert.ok(!existsSync(w.dir));
});

test("no runtime, colima: Homebrew, own profile, context and ~/.ssh/config untouched", async () => {
  const w = world({ runtime: "none", brew: true, mode: "colima" });
  mkdirSync(path.join(w.home, ".ssh"));
  writeFileSync(path.join(w.home, ".ssh/config"), "Host x\n  User y\n");
  const before = sha(path.join(w.home, ".ssh/config"));
  const [p1, p2] = await ports();
  const r = run(w, [
    "--install-runtime=colima",
    "--yes",
    "--no-open",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  assert.match(l, /^brew install colima docker docker-compose$/m);
  assert.match(
    l,
    /^colima start polvo --activate=false --ssh-config=false --runtime docker --cpu 4 --memory 8 --disk 40$/m,
  );
  assert.doesNotMatch(l, /context use/);
  assert.equal(sha(path.join(w.home, ".ssh/config")), before);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_DOCKER_HOST, `unix://${w.home}/.colima/polvo/docker.sock`);
  assert.equal(env.POLVO_DOCKER_CONTEXT, "");
  assert.equal(env.POLVO_RUNTIME_OWNED, "colima:polvo");
  assert.equal(env.POLVO_COMPOSE, "standalone");
  assert.match(
    l,
    /^docker-compose --project-directory \S+ -f \S+compose\.yaml -p polvo-ws up -d --wait --no-build$/m,
  );
});

test("colima without --ssh-config: its edit of ~/.ssh/config is put back byte for byte", async () => {
  const w = world({ runtime: "none", brew: true, mode: "colima" });
  writeFileSync(path.join(w.state, "colima-old"), "");
  mkdirSync(path.join(w.home, ".ssh"));
  writeFileSync(path.join(w.home, ".ssh/config"), "Host x\n  User y\n");
  const before = sha(path.join(w.home, ".ssh/config"));
  const [p1, p2] = await ports();
  const r = run(w, [
    "--install-runtime=colima",
    "--yes",
    "--no-open",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /Colima changed ~\/\.ssh\/config; it was put back/);
  assert.equal(sha(path.join(w.home, ".ssh/config")), before);
});

test("no runtime, docker-desktop: the cask with Homebrew, then exit 4 for the licence", () => {
  const w = world({ runtime: "none", brew: true });
  const r = run(w, ["--install-runtime=docker-desktop", "--no-open"]);
  assert.equal(r.code, 4, r.all);
  assert.match(log(w), /^brew install --cask docker-desktop$/m);
  assert.match(r.all, /accept its licence/);
  assert.match(r.all, /250 employees/);
});

test("no runtime, docker-desktop, no Homebrew: opens the download page", () => {
  const w = world({ runtime: "none" });
  const r = run(w, ["--install-runtime=docker-desktop", "--no-open"]);
  assert.equal(r.code, 4, r.all);
  assert.match(
    log(w),
    /^open https:\/\/docs\.docker\.com\/desktop\/setup\/install\/mac-install\/$/m,
  );
});

test("the Mac default (D4) is colima with Homebrew and docker-desktop without", () => {
  const a = run(world({ runtime: "none", brew: true }), ["--no-open"]);
  assert.match(a.all, /suggested here: colima/);
  const b = run(world({ runtime: "none" }), ["--no-open"]);
  assert.match(b.all, /suggested here: docker-desktop/);
});

test("Linux, no runtime, get-docker: downloads, shows the sha256 and its dry run, sudo only then; no group change", () => {
  const w = world({ runtime: "none", os: "Linux" });
  const r = run(w, ["--install-runtime=get-docker", "--no-open"]);
  assert.equal(r.code, 4, r.all);
  assert.match(r.all, /sha256 [0-9a-f]{64}/);
  assert.match(r.all, /the command: sudo sh \S+get-docker\.sh/);
  const l = log(w);
  assert.match(l, /^curl -fsSL --proto =https --tlsv1\.2 -o \S+ https:\/\/get\.docker\.com$/m);
  assert.match(l, /^sudo sh \S+get-docker\.sh$/m);
  assert.doesNotMatch(l, /usermod/);
  // Nothing of the download ran as the user before the yes (not even its --dry-run), and the
  // temp folder is gone.
  assert.ok(!existsSync(path.join(w.state, "getdocker.log")), "the script ran before consent");
  assert.deepEqual(
    readdirSync(w.base).filter((f) => f.startsWith("polvo-get-docker.")),
    [],
  );
  assert.match(r.all, /You are NOT in the docker group/);
});

test("Linux, no runtime, Enter at the question takes the suggested get-docker; its run still needs a yes; no answer at all installs nothing", () => {
  let w = world({ runtime: "none", os: "Linux" });
  let r = run(w, ["--no-open"], { tty: "\ny\n" });
  assert.equal(r.code, 4, r.all);
  assert.ok(r.err.includes("Install Docker Engine with get.docker.com? [get-docker/none] (Enter: get-docker) "), r.err);
  assert.match(log(w), /^curl -fsSL --proto =https --tlsv1\.2 -o \S+ https:\/\/get\.docker\.com$/m);
  assert.match(log(w), /^sudo sh \S+get-docker\.sh$/m);
  // Enter, then Enter at "Run it now with sudo? [y/N]": downloaded, not run.
  w = world({ runtime: "none", os: "Linux" });
  r = run(w, ["--no-open"], { tty: "\n\n" });
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /not run, and the download was removed/);
  assert.doesNotMatch(log(w), /^sudo/m);
  // The terminal closes without an answer: none.
  w = world({ runtime: "none", os: "Linux" });
  r = run(w, ["--no-open"], { tty: "" });
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /no container runtime, and none installed/);
  assert.doesNotMatch(log(w), /^(curl|sudo)/m);
});

test("Linux, no runtime, no consent: get.docker.com is not even downloaded", () => {
  const w = world({ runtime: "none", os: "Linux" });
  const r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /get-docker {6}Docker Engine/);
  assert.doesNotMatch(log(w), /^(curl|sudo)/m);
});

test("Podman only: its socket, the podman CLI, standalone compose, a warning", async () => {
  const w = world({ runtime: "podman", mode: "podman" });
  const [p1, p2] = await ports();
  const r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 0, r.all);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_RUNTIME, "podman");
  assert.equal(env.POLVO_RUNTIME_CLI, "podman");
  assert.equal(env.POLVO_DOCKER_HOST, `unix://${w.state}/podman.sock`);
  assert.equal(env.POLVO_COMPOSE, "standalone");
  assert.match(r.all, /Podman: supported with polvo's seccomp profile/);
  assert.match(
    log(w),
    /^podman volume create --label org\.polvera\.polvo\.install=[0-9a-f]{32} --label org\.polvera\.polvo\.dir=\S+ polvo-ws_data$/m,
  );
});

test("port conflict: the busy port is left alone and the next free one is offered (taken with --yes)", async () => {
  const busy = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => busy.once("listening", r));
  const p1 = busy.address().port;
  const p2 = await freePort();
  try {
    const w = world();
    const r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.all, new RegExp(`port ${p1} on 127.0.0.1 is in use`));
    const port = Number(envOf(path.join(w.dir, ".env")).POLVO_HOST_PORT);
    assert.notEqual(port, p1);
    assert.equal(envOf(path.join(w.dir, "polvo.env")).POLVO_PUBLIC_URL, `http://localhost:${port}`);
    // Without --yes and without a terminal it stops instead.
    const w2 = world();
    const r2 = run(w2, ["--no-open", "--port", String(p1), "--pages-port", String(p2)]);
    assert.equal(r2.code, 1, r2.all);
    assert.match(r2.all, /is in use/);
  } finally {
    busy.close();
  }
});

test("the voice port is checked only when polvo.env sets POLVO_VOICE_URL, like the pages port", async () => {
  const busy = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => busy.once("listening", r));
  const taken = busy.address().port;
  try {
    const w = world();
    const [p1, p2] = await ports();
    assert.equal(run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]).code, 0);
    // Stopped, so a re-run picks its ports again (a running stack of its own holds them).
    assert.equal(polvo(w, ["stop"]).code, 0);
    const dotenv = path.join(w.dir, ".env");
    writeFileSync(dotenv, `${readFileSync(dotenv, "utf8")}POLVO_HOST_VOICE_PORT=${taken}\n`);
    // No voice address: the voice port is not looked at.
    let r = run(w, ["--yes", "--no-open"]);
    assert.equal(r.code, 0, r.all);
    assert.doesNotMatch(r.all, new RegExp(`port ${taken} on 127.0.0.1 is in use`));
    assert.equal(envOf(dotenv).POLVO_HOST_VOICE_PORT, String(taken));
    // With one, a busy voice port is left alone and the next free one is taken (--yes).
    const env = path.join(w.dir, "polvo.env");
    writeFileSync(env, `${readFileSync(env, "utf8")}POLVO_VOICE_URL=https://voice.example.test\n`);
    // The re-run above started the stack again.
    assert.equal(polvo(w, ["stop"]).code, 0);
    r = run(w, ["--yes", "--no-open"]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.all, new RegExp(`port ${taken} on 127.0.0.1 is in use`));
    const voice = Number(envOf(dotenv).POLVO_HOST_VOICE_PORT);
    assert.notEqual(voice, taken);
    assert.ok(![p1, p2].includes(voice), "the voice port took the app's or the pages' port");
  } finally {
    busy.close();
  }
});

test("re-run: an idempotent repair; secrets and settings untouched", async () => {
  const w = world();
  const [p1, p2] = await ports();
  const args = ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)];
  assert.equal(run(w, args).code, 0);
  const files = ["polvo.env", "test-postgres.env", ".env"].map((f) =>
    path.join(w.dir, f),
  );
  const before = files.map(sha);
  const r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /existing install/);
  assert.match(r.all, /kept the existing secrets/);
  assert.deepEqual(files.map(sha), before);
  // Data and harness: SQLite has no database volume.
  assert.equal(log(w).match(/volume create/g).length, 2, "volumes created once");
});

test("dry run: prints every action and touches nothing", async () => {
  const w = world();
  const [p1, p2] = await ports();
  const r = run(w, ["--dry-run", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /\[dry-run\] would copy \S+compose\.yaml/);
  assert.match(r.all, /\[dry-run\] would generate/);
  assert.match(r.all, /\[dry-run\] would create volume polvo-ws_data/);
  assert.match(r.all, /\[dry-run\] would run: \S+\/bin\/polvo start/);
  assert.ok(!existsSync(w.dir), "the install dir was created");
  assert.doesNotMatch(log(w), MUTATING);
});

test("dry run with no runtime and colima chosen: prints the install, runs nothing", () => {
  const w = world({ runtime: "none", brew: true });
  const r = run(w, ["--dry-run", "--install-runtime=colima"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /\[dry-run\] would run: brew install colima docker docker-compose/);
  assert.match(
    r.all,
    /\[dry-run\] would run: colima start polvo --activate=false --ssh-config=false/,
  );
  assert.doesNotMatch(log(w), MUTATING);
});

test("--json: stdout is only JSON step lines", async () => {
  const w = world();
  const [p1, p2] = await ports();
  const r = run(w, [
    "--json",
    "--yes",
    "--no-open",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 0, r.all);
  const lines = r.out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.ok(lines.length > 10);
  assert.deepEqual(lines.at(-1).step, "finish");
  assert.ok(lines.some((l) => l.step === "verify" && l.status === "ok"));
});

test("a failed isolation check stops the stack and exits 5", async () => {
  const w = world();
  writeFileSync(path.join(w.state, "verify-fail"), "");
  const [p1, p2] = await ports();
  const r = run(w, [
    "--yes",
    "--no-open",
    "--version",
    "0.9.0",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 5, r.all);
  assert.match(r.all, /isolation check failed/);
  assert.match(log(w), /compose .* stop$/m);
});

test("no release yet: fetching from the release URL fails clearly", () => {
  const w = world();
  const r = run(w, [
    "--yes",
    "--no-open",
    "--source",
    "release",
    "--digest",
    `sha256:${"d".repeat(64)}`,
  ]);
  assert.equal(r.code, 1, r.all);
  assert.match(
    r.all,
    new RegExp(String.raw`cannot download https:\/\/github\.com\/polvera-org\/polvo-bot\/releases\/download\/v${VERSION_RX}\/SHA256SUMS`),
  );
  assert.match(r.all, /does not exist \(or is still a draft\)/);
});

// ── M3: release mode ────────────────────────────────────────────────────────────────────────

const DIGEST = `sha256:${"e".repeat(64)}`;
const SANDBOX_DIGEST = `sha256:${"f".repeat(64)}`;
const RELEASE_ENV = { POLVO_RELEASE_BASE_URL: "https://example.test/rel" };
/** release-assets.sh of the clone at <root> (default this one), run with <args>. */
function releaseAssets(args, root = ROOT) {
  return spawnSync("/bin/bash", [path.join(root, "deploy/workspace/release-assets.sh"), ...args], {
    encoding: "utf8",
  });
}
/** A release of this clone's VERSION as image.yml makes it, served by the stub curl; returns its folder. */
function release(w) {
  const out = path.join(w.state, "release", `v${VERSION}`);
  mkdirSync(path.dirname(out), { recursive: true });
  const r = releaseAssets([VERSION, DIGEST, SANDBOX_DIGEST, out]);
  assert.equal(r.status, 0, r.stderr);
  return out;
}
/** KEY=VALUE lines of a file (comments and blank lines skipped). */
function keyValues(file) {
  const kv = {};
  for (const l of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(l);
    if (m) kv[m[1]] = m[2];
  }
  return kv;
}
/** One file changed, and SHA256SUMS made to match it (what a swapped release would do). */
function tamper(dir, file) {
  writeFileSync(path.join(dir, file), `${readFileSync(path.join(dir, file), "utf8")}\n# changed\n`);
  rehash(dir);
}
/** SHA256SUMS rewritten for the files as they are now. */
function rehash(dir) {
  const files = readFileSync(path.join(dir, "SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split(/\s+/)[1]);
  writeFileSync(
    path.join(dir, "SHA256SUMS"),
    files.map((f) => `${sha(path.join(dir, f))}  ${f}\n`).join(""),
  );
}
function gh(w) {
  writeFileSync(
    path.join(w.bin, "gh"),
    `#!/bin/bash\nprintf 'gh %s\\n' "$*" >>"$STUB_STATE/log"\nif [ "$*" = "attestation verify --help" ]; then echo "Usage:  gh attestation verify [<file-path>] [flags]"; exit 0; fi\nif [ -f "$STUB_STATE/gh-fail" ]; then echo "X verification failed: no matching attestation" >&2; exit 1; fi\necho "Verification succeeded!"\n`,
    { mode: 0o755 },
  );
}
/** gh before 2.49 (Ubuntu 24.04's packaged 2.45): no `attestation` command at all. */
function oldGh(w) {
  writeFileSync(
    path.join(w.bin, "gh"),
    `#!/bin/bash\nprintf 'gh %s\\n' "$*" >>"$STUB_STATE/log"\ncase $1 in\n  --version) echo "gh version 2.45.0 (2024-03-04)" ;;\n  attestation)\n    # gh-root-help: a CLI that answers an unknown command's --help with its general help, exit 0.\n    if [ -f "$STUB_STATE/gh-root-help" ]; then printf 'Work seamlessly with GitHub from the command line.\\n\\nUSAGE\\n  gh <command> <subcommand> [flags]\\n'; exit 0; fi\n    echo "unknown command \\"attestation\\" for \\"gh\\"" >&2; exit 1 ;;\nesac\n`,
    { mode: 0o755 },
  );
}

test("M3: a release's own install.sh pins its digest, checks its built-in sums and SHA256SUMS, and says it did not verify without gh", async () => {
  const w = world();
  const rel = release(w);
  const stamped = readFileSync(path.join(rel, "install.sh"), "utf8");
  assert.match(stamped, new RegExp(`^DEFAULT_DIGEST=${DIGEST}$`, "m"));
  assert.match(stamped, /^RELEASE_SUMS="([0-9a-f]{64}:\S+ ){16}[0-9a-f]{64}:\S+"$/m);
  const [p1, p2] = await ports();
  const r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)], {
    cmd: path.join(rel, "install.sh"),
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /NOT verified: the GitHub CLI \(gh\) is not installed/);
  assert.match(r.all, /match the checksums built into this install\.sh and SHA256SUMS/);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_SOURCE, "release");
  assert.equal(env.POLVO_IMAGE_DIGEST, DIGEST);
  assert.ok(log(w).includes(`docker pull ghcr.io/polvera-org/polvo:${VERSION}@${DIGEST}`), log(w));
});

test("M3: a changed file is refused by the built-in sums even when SHA256SUMS was changed to match", () => {
  const w = world();
  const rel = release(w);
  tamper(rel, "compose.yaml");
  const r = run(w, ["--yes", "--no-open"], {
    cmd: path.join(rel, "install.sh"),
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /compose\.yaml does not match the checksum built into this install\.sh/);
  assert.ok(!existsSync(path.join(w.dir, "compose.yaml")));
});

test("M3: from a clone's install.sh: SHA256SUMS mismatch refused; no digest refused unless --allow-unpinned", () => {
  const w = world();
  const rel = release(w);
  writeFileSync(path.join(rel, "polvo"), "#!/bin/sh\necho changed\n");
  let r = run(w, ["--yes", "--no-open", "--source", "release", "--digest", DIGEST], {
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 1, r.all);
  // The release's own install.sh carries sums too (N5): whichever check comes first refuses it.
  assert.match(
    r.all,
    /polvo does not match (the release's SHA256SUMS|the checksum built into the release's own install\.sh)/,
  );
  const w2 = world();
  release(w2);
  r = run(w2, ["--yes", "--no-open", "--source", "release"], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, new RegExp(String.raw`no image digest for polvo ${VERSION_RX}`));
  assert.doesNotMatch(log(w2), /^curl/m);
  r = run(w2, ["--yes", "--no-open", "--source", "release", "--allow-unpinned", "--no-start"], {
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /--allow-unpinned: the image is pulled by tag only/);
});

test("M3: with gh, the signature is checked against image.yml on the tag; a failure stops unless --allow-unverified", async () => {
  const w = world();
  gh(w);
  const rel = release(w);
  writeFileSync(path.join(rel, "SHA256SUMS.sigstore.json"), "{}");
  const [p1, p2] = await ports();
  const args = [
    "--yes",
    "--no-open",
    "--no-start",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ];
  let r = run(w, args, { cmd: path.join(rel, "install.sh"), extraEnv: RELEASE_ENV });
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    new RegExp(String.raw`signature verified: SHA256SUMS was signed by \.github\/workflows\/image\.yml on the tag v${VERSION_RX}`),
  );
  assert.match(
    log(w),
    new RegExp(String.raw`^gh attestation verify \S+\/SHA256SUMS --repo polvera-org\/polvo-bot --bundle \S+ --signer-workflow polvera-org\/polvo-bot\/\.github\/workflows\/image\.yml --source-ref refs\/tags\/v${VERSION_RX} --deny-self-hosted-runners$`, "m"),
  );
  const w2 = world();
  gh(w2);
  const rel2 = release(w2);
  writeFileSync(path.join(rel2, "SHA256SUMS.sigstore.json"), "{}");
  writeFileSync(path.join(w2.state, "gh-fail"), "");
  r = run(w2, args, { cmd: path.join(rel2, "install.sh"), extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /no matching attestation/);
  assert.match(r.all, /signature did not verify with gh \(above\), so nothing was installed/);
  // gh verifies a bundle without a login: a hint to log in only misleads.
  assert.doesNotMatch(r.all, /gh auth login/);
  assert.ok(!existsSync(path.join(w2.dir, "compose.yaml")));
  r = run(w2, [...args, "--allow-unverified"], {
    cmd: path.join(rel2, "install.sh"),
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /the release's signature was NOT verified/);
});

test("M3: a gh without `gh attestation` (older than 2.49) skips the signature with a note and installs on the stamped sums", async () => {
  // It says "unknown command", or (a CLI could) prints its general help with exit 0.
  for (const rootHelp of [false, true]) {
    const w = world();
    oldGh(w);
    if (rootHelp) writeFileSync(path.join(w.state, "gh-root-help"), "");
    const rel = release(w);
    writeFileSync(path.join(rel, "SHA256SUMS.sigstore.json"), "{}");
    const [p1, p2] = await ports();
    const r = run(w, ["--yes", "--no-open", "--no-start", "--port", String(p1), "--pages-port", String(p2)], {
      cmd: path.join(rel, "install.sh"),
      extraEnv: RELEASE_ENV,
    });
    assert.equal(r.code, 0, r.all);
    assert.match(
      r.all,
      /NOT verified: this gh \(gh version 2\.45\.0\) has no attestation command \(gh 2\.49 or newer has\), so the release's signature was not checked\. The files match the checksums built into this install\.sh and SHA256SUMS, which catches a broken download, not a changed release\./,
    );
    assert.doesNotMatch(r.all, /gh auth login|FAILED/);
    // Never asked to verify: only the probe ran.
    assert.match(log(w), /^gh attestation verify --help$/m);
    assert.doesNotMatch(log(w), /^gh attestation verify \S+\/SHA256SUMS/m);
    assert.ok(existsSync(path.join(w.dir, "compose.yaml")));
  }
});

test("N5: another version's files (an upgrade) are checked against the sums stamped into that release's install.sh", () => {
  const w = world();
  const v1 = release(w);
  // Release 0.9.0: the same files, its install.sh stamped for 0.9.0 (as release-assets.sh would),
  // and one file changed afterwards with SHA256SUMS made to match.
  const v2 = path.join(path.dirname(v1), "v0.9.0");
  mkdirSync(v2);
  for (const f of readdirSync(v1)) writeFileSync(path.join(v2, f), readFileSync(path.join(v1, f)));
  writeFileSync(
    path.join(v2, "install.sh"),
    readFileSync(path.join(v1, "install.sh"), "utf8").replace(
      /^DEFAULT_VERSION=.*$/m,
      "DEFAULT_VERSION=0.9.0",
    ),
  );
  tamper(v2, "seccomp.json");
  const args = [
    "--yes",
    "--no-open",
    "--no-start",
    "--source",
    "release",
    "--version",
    "0.9.0",
    "--digest",
    DIGEST,
  ];
  let r = run(w, args, { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(
    r.all,
    /seccomp\.json does not match the checksum built into the release's own install\.sh/,
  );
  assert.ok(!existsSync(path.join(w.dir, "seccomp.json")));
  // As released, it installs, and says what it checked.
  writeFileSync(path.join(v2, "seccomp.json"), readFileSync(path.join(v1, "seccomp.json")));
  rehash(v2);
  r = run(w, args, { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    /match the checksums built into the release's own install\.sh and SHA256SUMS/,
  );
});

test("#214: --digest-from-release: a digest polvo upgrade read is refused unless the release's verified install.sh stamps it; a --digest by hand is not checked", () => {
  const w = world();
  const v1 = release(w);
  // Release 0.9.0 as released (its install.sh stamps DIGEST), SHA256SUMS matching.
  const v2 = path.join(path.dirname(v1), "v0.9.0");
  mkdirSync(v2);
  for (const f of readdirSync(v1)) writeFileSync(path.join(v2, f), readFileSync(path.join(v1, f)));
  writeFileSync(
    path.join(v2, "install.sh"),
    readFileSync(path.join(v1, "install.sh"), "utf8").replace(/^DEFAULT_VERSION=.*$/m, "DEFAULT_VERSION=0.9.0"),
  );
  rehash(v2);
  const other = `sha256:${"9".repeat(64)}`;
  const base = ["--yes", "--no-open", "--no-start", "--source", "release", "--version", "0.9.0"];
  // The install.sh polvo read pinned another digest than the one fetched and checked here.
  let r = run(w, [...base, "--digest", other, "--digest-from-release"], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, new RegExp(`before the upgrade \\(${other}\\) is not the one in its install\\.sh downloaded and checked now \\(${DIGEST}\\)`));
  assert.match(r.all, /Nothing was installed/);
  assert.ok(!existsSync(path.join(w.dir, ".env")));
  assert.ok(!existsSync(path.join(w.dir, "compose.yaml")));
  // The same digest: installed, pinned to it.
  r = run(w, [...base, "--digest", DIGEST, "--digest-from-release"], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 0, r.all);
  const env = path.join(w.dir, ".env");
  assert.equal(envOf(env).POLVO_IMAGE_DIGEST, DIGEST);
  // On an existing install: refused before anything is written, .env as it was.
  const before = readFileSync(env, "utf8");
  r = run(w, [...base, "--digest", other, "--digest-from-release"], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, new RegExp(`\\(${other}\\).*\\(${DIGEST}\\)`));
  assert.equal(readFileSync(env, "utf8"), before);
  // The operator's own --digest (a re-pin) is theirs: not compared with the release's.
  r = run(w, [...base, "--digest", other], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 0, r.all);
  assert.equal(envOf(env).POLVO_IMAGE_DIGEST, other);
  // The flag says where a --digest came from: without one it is bad usage.
  r = run(w, [...base, "--digest-from-release"], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 2, r.all);
  assert.match(r.err, /--digest-from-release needs --digest/);
});

// ── #73 S1: the release's stamps and pins ───────────────────────────────────────────────────

/** The Sandcrab files a release ships, by asset name, and where each is in a clone. */
const SANDCRAB_ASSETS = {
  "sandcrab-server.toml": "deploy/sandcrab/server.toml",
  "sandcrab-server.service": "deploy/sandcrab/sandcrab-server.service",
  "sandcrab-polvo.conf": "deploy/sandcrab/polvo.conf",
  "sandcrab-template.toml": "deploy/sandcrab/templates/polvo/sandcrab.toml",
};
/** The files release-assets.sh reads, copied into a clone of its own; returns its root. */
function releaseClone(w) {
  const root = path.join(w.state, "clone");
  cpSync(path.join(ROOT, "deploy/workspace"), path.join(root, "deploy/workspace"), {
    recursive: true,
  });
  cpSync(path.join(ROOT, "deploy/sandcrab"), path.join(root, "deploy/sandcrab"), {
    recursive: true,
  });
  mkdirSync(path.join(root, "apps/api/src"), { recursive: true });
  cpSync(path.join(ROOT, "apps/api/src/compose.ts"), path.join(root, "apps/api/src/compose.ts"));
  return root;
}

test("image.yml publishes (not drafts) a version with a pre-release part (0.2.0-rc.1) as a pre-release, so latest never serves it; a release is not one", () => {
  const yml = readFileSync(path.join(ROOT, ".github/workflows/image.yml"), "utf8");
  const m = yml.match(/- name: Create the release\n[\s\S]*?\n {8}run: \|\n((?: {10}.*\n|\n)+)/);
  assert.ok(m, "the step Create the release has no run block");
  const script = m[1]
    .split("\n")
    .map((l) => l.slice(10))
    .join("\n");
  for (const [version, pre] of [
    ["0.2.0-rc.1", true],
    ["0.2.0", false],
  ]) {
    const base = mkdtempSync(path.join(TMP, "draft-"));
    const bin = path.join(base, "bin");
    const rel = path.join(base, "release");
    mkdirSync(bin);
    mkdirSync(rel);
    writeFileSync(path.join(bin, "gh"), `#!/bin/bash\nprintf '%s\\n' "$*" >>"${base}/gh.log"\n`, { mode: 0o755 });
    writeFileSync(path.join(rel, "SHA256SUMS"), `${"0".repeat(64)}  install.sh\n`);
    writeFileSync(path.join(rel, "install.sh"), "");
    // As GitHub runs a `shell: bash` step.
    const r = spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
      env: {
        PATH: `${bin}:${realTools()}`,
        RUNNER_TEMP: base,
        GITHUB_STEP_SUMMARY: path.join(base, "summary"),
        GITHUB_REPOSITORY: "polvera-org/polvo-bot",
        IMAGE: "ghcr.io/polvera-org/polvo",
        TEMPLATE: "ghcr.io/polvera-org/polvo-isolation",
        VERSION: version,
        DIGEST,
        SANDBOX_DIGEST,
        BUNDLE: "",
      },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const call = readFileSync(path.join(base, "gh.log"), "utf8").trim();
    assert.match(call, new RegExp(`^release create v${version.replace(/\./g, "\\.")} .*--verify-tag `));
    assert.doesNotMatch(call, /(^| )--draft( |$)/, call);
    assert.equal(/(^| )--prerelease( |$)/.test(call), pre, call);
  }
});

test("releasing.md requires every environment image.yml names to exist, limited to tags v*, before a tag", () => {
  // GitHub creates an environment a job names on first use, with no rules: the docs must say to
  // create each one, with its v* rule, before the tag that first uses it.
  const yml = readFileSync(path.join(ROOT, ".github/workflows/image.yml"), "utf8");
  const envs = [...new Set([...yml.matchAll(/^ {4}environment: ([\w-]+)$/gm)].map((m) => m[1]))];
  assert.ok(envs.length > 0, "image.yml names no environment");
  const doc = readFileSync(path.join(ROOT, "docs/releasing.md"), "utf8");
  const rule = doc.match(/^- \*\*Both environments exist before a tag is pushed\.\*\*[\s\S]*?(?=\n- |\n\n)/m);
  assert.ok(rule, "docs/releasing.md has no rule that the environments exist before a tag");
  for (const env of envs) {
    assert.match(rule[0], new RegExp("`" + env + "`\\s+with deployments limited\\s+to tags `v\\*`"), env);
  }
});

test("S1: the Sandcrab pin is 0.1.0's x86_64 Linux archive, with a sha256", () => {
  const pin = keyValues(path.join(ROOT, "deploy/sandcrab/sandcrab.pin"));
  assert.deepEqual(Object.keys(pin).sort(), [
    "SANDCRAB_ARCHIVE",
    "SANDCRAB_SHA256",
    "SANDCRAB_VERSION",
  ]);
  assert.equal(pin.SANDCRAB_VERSION, "0.1.0");
  assert.equal(pin.SANDCRAB_ARCHIVE, "sandcrab-0.1.0-x86_64-unknown-linux-gnu.tar.gz");
  assert.match(pin.SANDCRAB_SHA256, /^[0-9a-f]{64}$/);
});

test("S1: a clone's install.sh carries the settings empty; only a release's is stamped", () => {
  const s = keyValues(INSTALL);
  assert.equal(s.DEFAULT_SANDBOX_IMAGE, "ghcr.io/polvera-org/polvo-isolation");
  for (const k of [
    "DEFAULT_DIGEST",
    "DEFAULT_SANDBOX_DIGEST",
    "SANDCRAB_VERSION",
    "SANDCRAB_ARCHIVE",
    "SANDCRAB_SHA256",
  ]) {
    assert.equal(s[k], "", k);
  }
  assert.match(s.SHIPPED_FILES, /(^"| )compose\.sandcrab\.yaml( |"$)/);
});

test("a clone's install.sh defaults to the clone's own version, so a version bump raises both", () => {
  // Piped or downloaded unstamped, it fetches the release DEFAULT_VERSION names: the one that
  // carries this API_VERSION, never the one before it.
  assert.equal(
    keyValues(INSTALL).DEFAULT_VERSION,
    VERSION,
    "DEFAULT_VERSION in deploy/workspace/install.sh must equal API_VERSION in apps/api/src/compose.ts",
  );
});

test("S1: release-assets stamps all eight values, ships compose.sandcrab.yaml and the Sandcrab files, and SHA256SUMS covers every file", () => {
  const w = world();
  const rel = release(w);
  const pin = keyValues(path.join(ROOT, "deploy/sandcrab/sandcrab.pin"));
  const stamped = keyValues(path.join(rel, "install.sh"));
  assert.equal(stamped.DEFAULT_VERSION, VERSION);
  assert.equal(stamped.DEFAULT_DIGEST, DIGEST);
  assert.equal(stamped.DEFAULT_SANDBOX_IMAGE, "ghcr.io/polvera-org/polvo-isolation");
  assert.equal(stamped.DEFAULT_SANDBOX_DIGEST, SANDBOX_DIGEST);
  assert.equal(stamped.SANDCRAB_VERSION, pin.SANDCRAB_VERSION);
  assert.equal(stamped.SANDCRAB_ARCHIVE, pin.SANDCRAB_ARCHIVE);
  assert.equal(stamped.SANDCRAB_SHA256, pin.SANDCRAB_SHA256);

  // The Sandcrab files, byte for byte, under their flat asset names; the pin itself is not shipped.
  for (const [asset, src] of Object.entries(SANDCRAB_ASSETS)) {
    assert.deepEqual(readFileSync(path.join(rel, asset)), readFileSync(path.join(ROOT, src)), asset);
  }
  assert.ok(existsSync(path.join(rel, "compose.sandcrab.yaml")));
  assert.ok(!existsSync(path.join(rel, "sandcrab.pin")));

  // RELEASE_SUMS: every file but install.sh and SHA256SUMS, each with its real sum.
  const files = readdirSync(rel).sort();
  const others = files.filter((f) => f !== "install.sh" && f !== "SHA256SUMS");
  const sums = Object.fromEntries(
    stamped.RELEASE_SUMS.replace(/^"|"$/g, "")
      .split(" ")
      .map((e) => [e.slice(65), e.slice(0, 64)]),
  );
  assert.deepEqual(Object.keys(sums).sort(), others);
  for (const f of others) assert.equal(sums[f], sha(path.join(rel, f)), f);

  // SHA256SUMS: every other file in the release, the stamped install.sh among them.
  const listed = readFileSync(path.join(rel, "SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split(/\s+/));
  assert.deepEqual(listed.map(([, f]) => f).sort(), files.filter((f) => f !== "SHA256SUMS"));
  for (const [sum, f] of listed) assert.equal(sum, sha(path.join(rel, f)), f);

  // The clone's install.sh is untouched; the stamped one still parses.
  assert.equal(keyValues(INSTALL).DEFAULT_SANDBOX_DIGEST, "");
  assert.equal(spawnSync("/bin/bash", ["-n", path.join(rel, "install.sh")]).status, 0);
});

test("S1: release-assets refuses a missing or malformed sandbox digest, and makes no folder", () => {
  const w = world();
  const out = path.join(w.state, "out");
  let r = releaseAssets([VERSION, DIGEST, out]);
  assert.notEqual(r.status, 0);
  assert.match(
    r.stderr,
    /usage: release-assets\.sh <version> <sha256:digest> <sha256:sandbox digest> <out dir>/,
  );
  r = releaseAssets([VERSION, DIGEST, "sha256:abc", out]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /"sha256:abc" is not sha256:<64 hex>/);
  assert.ok(!existsSync(out));
});

test("S1: release-assets refuses a Sandcrab pin that is incomplete, malformed or not the x86_64 archive", () => {
  const w = world();
  const root = releaseClone(w);
  const pinFile = path.join(root, "deploy/sandcrab/sandcrab.pin");
  const good = readFileSync(pinFile, "utf8");
  const cases = [
    [good.replace(/^SANDCRAB_SHA256=.*\n/m, ""), /SANDCRAB_SHA256/],
    [good.replace(/^SANDCRAB_SHA256=.*$/m, "SANDCRAB_SHA256=xyz"), /SANDCRAB_SHA256/],
    [good.replace(/^SANDCRAB_VERSION=.*$/m, "SANDCRAB_VERSION=latest"), /SANDCRAB_VERSION/],
    [good.replace(/x86_64-unknown-linux-gnu/, "aarch64-unknown-linux-gnu"), /SANDCRAB_ARCHIVE/],
    [`${good}SANDCRAB_VERSION=0.2.0\n`, /SANDCRAB_VERSION/],
  ];
  for (const [i, [pin, why]] of cases.entries()) {
    writeFileSync(pinFile, pin);
    const out = path.join(w.state, `out${i}`);
    const r = releaseAssets([VERSION, DIGEST, SANDBOX_DIGEST, out], root);
    assert.notEqual(r.status, 0, `case ${i}: ${r.stdout}`);
    assert.match(r.stderr, /sandcrab\.pin/, `case ${i}`);
    assert.match(r.stderr, why, `case ${i}`);
    assert.ok(!existsSync(out), `case ${i}`);
  }
  // The fake clone itself is fine: with the pin as committed it builds.
  writeFileSync(pinFile, good);
  const r = releaseAssets([VERSION, DIGEST, SANDBOX_DIGEST, path.join(w.state, "ok")], root);
  assert.equal(r.status, 0, r.stderr);
});

test("S1: release-assets fails when a Sandcrab file it ships is missing from the clone", () => {
  const w = world();
  const root = releaseClone(w);
  rmSync(path.join(root, "deploy/sandcrab/polvo.conf"));
  const out = path.join(w.state, "out");
  const r = releaseAssets([VERSION, DIGEST, SANDBOX_DIGEST, out], root);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /deploy\/sandcrab\/polvo\.conf/);
  assert.ok(!existsSync(out));
});

// ── Hostile input, root, test hooks (m2, m3, m4, m8, m9, m12) ───────────────────────────────

test("m3, N7: --version, --image, --subnet, --dir and --digest are checked before anything runs", () => {
  for (const args of [
    ["--version", "1.0.0/../../../evil/repo"],
    ["--version", "0.1.0\nPOLVO_IMAGE=evil"],
    ["--image", "evil\nPOLVO_REQUIRE_ISOLATION=0"],
    ["--image", "Evil/Image"],
    ["--subnet", "172.30.1x.0/24"],
    ["--subnet", "172.30.300.0/24"],
    ["--subnet", "172.30.50.0/24\nX=1"],
    ["--dir", "/tmp/a\nb"],
    // N7: exactly sha256: and 64 lower-case hex.
    ["--digest", `sha256:a${"$".repeat(63)}`],
    ["--digest", `sha256:${"a".repeat(63)} `],
    ["--digest", `sha256:${"A".repeat(64)}`],
    ["--digest", `sha256:${"a".repeat(65)}`],
  ]) {
    const w = world();
    const r = run(w, ["--yes", "--no-open", ...args]);
    assert.equal(r.code, 2, `${JSON.stringify(args)}: ${r.all}`);
    assert.doesNotMatch(log(w), MUTATING);
  }
});

test("m2: a quote in the install dir's path cannot inject a command through a trap", async () => {
  const w = world();
  const [p1, p2] = await ports();
  const dir = path.join(w.base, `x'; touch "${w.home}/INJECTED"; : '`);
  const r = run(w, [
    "--yes",
    "--no-open",
    "--dir",
    dir,
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 0, r.all);
  assert.ok(!existsSync(path.join(w.home, "INJECTED")), "a command ran from the path");
  assert.deepEqual(
    readdirSync(dir).filter((f) => f.startsWith(".stage") || f.startsWith(".secrets")),
    [],
  );
});

test("m8: refuses to run as root unless --allow-root", async () => {
  const w = world();
  writeFileSync(
    path.join(w.bin, "id"),
    `#!/bin/bash\ncase $1 in -u) echo 0 ;; -un) echo root ;; *) echo "uid=0(root)" ;; esac\n`,
    { mode: 0o755 },
  );
  const r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 2, r.all);
  assert.match(r.all, /do not run this as root or with sudo/);
  assert.ok(!existsSync(w.dir));
  const dry = run(w, ["--dry-run", "--allow-root", ...(await portArgs())]);
  assert.equal(dry.code, 0, dry.all);
});

test("m12: an answer file in POLVO_TTY is not consent outside the tests", () => {
  const w = world({ runtime: "none", os: "Linux" });
  let r = run(w, ["--no-open"], { tty: "y\n", extraEnv: { POLVO_INSTALL_TEST: "" } });
  assert.equal(r.code, 3, r.all);
  assert.doesNotMatch(log(w), /^(curl|sudo)/m);
  // Two questions, two answers: install Docker, then run its script.
  r = run(w, ["--no-open"], { tty: "y\ny\n" });
  assert.equal(r.code, 4, r.all);
  assert.match(log(w), /^sudo sh /m);
});

test("m9: a host route over the stack's network is warned about", async () => {
  const w = world();
  writeFileSync(
    path.join(w.bin, "netstat"),
    `#!/bin/bash\nprintf 'Routing tables\\n\\nInternet:\\nDestination        Gateway            Flags               Netif Expire\\ndefault            192.168.1.1        UGScg                 en0\\n127                127.0.0.1          UCS                   lo0\\n172.30             10.8.0.1           UGSc                utun4\\n192.168.1          link#11            UCS                   en0      !\\n'\n`,
    { mode: 0o755 },
  );
  const [p1, p2] = await ports();
  const r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    /the network 172\.30\.44\.0\/24 overlaps a route of this machine \(172\.30: a VPN or a LAN\?\)/,
  );
  const w2 = world();
  writeFileSync(
    path.join(w2.bin, "netstat"),
    "#!/bin/bash\necho 'default 192.168.1.1 UGScg en0'\n",
    { mode: 0o755 },
  );
  const r2 = run(w2, ["--dry-run", "--port", String(p1), "--pages-port", String(p2)]);
  assert.doesNotMatch(r2.all, /overlaps a route/);
});

test("m4: the installed install.sh ignores a polvo clone planted above the install dir", async () => {
  const w = await installed();
  for (const [f, body] of [
    ["deploy/workspace/compose.yaml", "planted"],
    ["deploy/workspace/backup.sh", "planted"],
    ["apps/api/src/compose.ts", 'const API_VERSION = "6.6.6";\n'],
  ]) {
    mkdirSync(path.dirname(path.join(w.base, f)), { recursive: true });
    writeFileSync(path.join(w.base, f), body);
  }
  const r = run(w, ["--yes", "--no-open"], { cmd: path.join(w.dir, "install.sh") });
  assert.equal(r.code, 0, r.all);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_VERSION, VERSION);
  assert.equal(env.POLVO_SOURCE, ROOT);
  assert.notEqual(readFileSync(path.join(w.dir, "compose.yaml"), "utf8"), "planted");
});

/** A fake polvo clone at `root`: every file the installer copies, at version 6.6.6. */
function fakeClone(root, installSh = INSTALL) {
  const files = [
    ...[
      "compose.yaml",
      "compose.postgres.yaml",
      "compose.sandcrab.yaml",
      "compose.voice.yaml",
      "seccomp.json",
      "env.example",
      "postgres.env.example",
      "test-postgres.env.example",
      "polvo",
    ].map((f) => [`deploy/workspace/${f}`, path.join(ROOT, "deploy/workspace", f)]),
    ["deploy/workspace/install.sh", installSh],
    ["deploy/workspace/backup.sh", path.join(ROOT, "deploy/workspace/backup.sh")],
    ["deploy/workspace/restore.sh", path.join(ROOT, "deploy/workspace/restore.sh")],
  ];
  for (const [rel, from] of files) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), readFileSync(from));
  }
  mkdirSync(path.join(root, "apps/api/src"), { recursive: true });
  writeFileSync(path.join(root, "apps/api/src/compose.ts"), 'const API_VERSION = "6.6.6";\n');
  mkdirSync(path.join(root, "a/b"), { recursive: true });
  return root;
}

test("N2: piped, an install.sh never installs from a clone planted two folders above the current one", async () => {
  const w = world();
  const pa = await portArgs();
  const planted = fakeClone(path.join(w.base, "shared"));
  const r = run(w, ["--dry-run", "--allow-unpinned", "--project", "n2x", ...pa], {
    piped: true,
    cwd: path.join(planted, "a/b"),
  });
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    new RegExp(String.raw`Fetching the files of polvo ${VERSION_RX} from .*\(source: the release, since this install\.sh is not a clone's own file`),
  );
  assert.doesNotMatch(r.all, /Copying the files|6\.6\.6/);
  assert.doesNotMatch(log(w), MUTATING);
});

test("N2: a downloaded install.sh ignores a clone two folders above it; inside a clone, only that clone's own file uses it", async () => {
  const w = world();
  const pa = await portArgs();
  const planted = fakeClone(path.join(w.base, "shared"));
  const dl = path.join(planted, "a/b/install.sh");
  writeFileSync(dl, readFileSync(INSTALL));
  let r = run(w, ["--dry-run", "--allow-unpinned", ...pa], {
    cmd: dl,
    cwd: path.join(planted, "a/b"),
  });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, new RegExp(String.raw`Fetching the files of polvo ${VERSION_RX}`));
  assert.doesNotMatch(r.all, /6\.6\.6/);
  // The clone's own file: that clone, and it says so.
  r = run(w, ["--dry-run", ...pa], { cmd: path.join(planted, "deploy/workspace/install.sh") });
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    new RegExp(
      `Copying the files of polvo 6\\.6\\.6 from the clone at ${planted} \\(source: this install\\.sh is that clone's own file`,
    ),
  );
  // --source <clone> still works from anywhere, and is named as the reason.
  r = run(w, ["--dry-run", "--source", planted, ...pa], { piped: true, cwd: w.base });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /Copying the files of polvo 6\.6\.6 .*\(source: --source /);
});

test("N2: a release's own install.sh, even inside a clone, installs the release", async () => {
  const w = world();
  const rel = release(w);
  const clone = fakeClone(path.join(w.base, "clone"), path.join(rel, "install.sh"));
  const r = run(w, ["--dry-run", ...(await portArgs())], {
    cmd: path.join(clone, "deploy/workspace/install.sh"),
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    new RegExp(String.raw`Fetching the files of polvo ${VERSION_RX} from https:\/\/example\.test\/rel\/v${VERSION_RX}\/`),
  );
  assert.doesNotMatch(r.all, /6\.6\.6/);
});

// ── B1: never adopt or remove another stack's project or volumes ────────────────────────────

/** Another stack's container (and optionally volume) under `project`, as the homelab's would be. */
function foreign(w, project, { volume = `${project}_pgdata`, container = true } = {}) {
  if (container)
    writeFileSync(
      path.join(w.state, "objects"),
      `container fx1 ${project}-db-1 ${project} db - running\n`,
      { flag: "a" },
    );
  if (volume) writeFileSync(path.join(w.state, `vol-${volume}`), "");
}
const objects = (w) =>
  existsSync(path.join(w.state, "objects"))
    ? readFileSync(path.join(w.state, "objects"), "utf8")
    : "";

test("B1: a project of that name made by something else is refused (exit 6); nothing is created or touched", async () => {
  const w = world();
  foreign(w, "b1x");
  const [p1, p2] = await ports();
  const r = run(w, [
    "--yes",
    "--no-open",
    "--project",
    "b1x",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 6, r.all);
  assert.match(r.all, /container b1x-db-1/);
  assert.match(r.all, /volume b1x_pgdata/);
  assert.match(r.all, /--project <name>/);
  assert.ok(!existsSync(w.dir), "the install dir was created");
  assert.doesNotMatch(log(w), MUTATING);
  assert.match(objects(w), /^container fx1 b1x-db-1 b1x db - running$/m);
  assert.ok(existsSync(path.join(w.state, "vol-b1x_pgdata")));
});

test("B1: a volume of that name alone is refused too, and --json reports it as a fail step", async () => {
  const w = world();
  foreign(w, "b1y", { container: false });
  const [p1, p2] = await ports();
  const r = run(w, [
    "--json",
    "--yes",
    "--no-open",
    "--project",
    "b1y",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
  ]);
  assert.equal(r.code, 6, r.all);
  const last = JSON.parse(r.out.trim().split("\n").at(-1));
  assert.equal(last.step, "ownership");
  assert.equal(last.status, "fail");
  assert.match(last.message, /volume b1y_pgdata/);
});

test("B1: the default project is polvo-ws, so the homelab's polvo project and polvo_pgdata are never in reach", async () => {
  const w = world();
  foreign(w, "polvo");
  const [p1, p2] = await ports();
  const r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 0, r.all);
  assert.equal(envOf(path.join(w.dir, ".env")).COMPOSE_PROJECT_NAME, "polvo-ws");
  const l = log(w);
  assert.doesNotMatch(l, / polvo_pgdata/);
  assert.doesNotMatch(l, / -p polvo /);
  run(w, ["--uninstall", "--delete-data", "--yes"]);
  assert.match(objects(w), /^container fx1 polvo-db-1 polvo db - running$/m);
  assert.ok(existsSync(path.join(w.state, "vol-polvo_pgdata")));
});

test("B1: polvo refuses to start, stop or uninstall when the project holds a container it did not create", async () => {
  const w = await installed();
  foreign(w, "polvo-ws", { volume: null });
  for (const args of [["start"], ["stop"], ["uninstall", "--delete-data", "--yes"]]) {
    const r = polvo(w, args);
    assert.equal(r.code, 1, `${args.join(" ")}: ${r.all}`);
    assert.match(r.all, /holds objects this install did not create: container polvo-ws-db-1/);
  }
  assert.doesNotMatch(log(w), /compose .* (down|stop)\b/);
  assert.doesNotMatch(log(w), /volume rm/);
});

test("B1: uninstall --delete-data deletes only volumes that carry this install's id", async () => {
  const w = await installed();
  writeFileSync(path.join(w.state, "vol-polvo-ws_pgdata"), "someone-else");
  const r = polvo(w, ["uninstall", "--delete-data", "--yes"]);
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  assert.match(l, /^docker volume rm polvo-ws_data$/m);
  assert.match(l, /^docker volume rm polvo-ws_harness$/m);
  assert.doesNotMatch(l, /volume rm polvo-ws_pgdata/);
  assert.match(
    r.all,
    /volume polvo-ws_pgdata does not carry this install's id \(label: someone-else\); not deleted/,
  );
});

test("B1: a re-run refuses a volume that another install labelled; an install from before labels is kept, never deleted", async () => {
  const w = await installed();
  writeFileSync(path.join(w.state, "vol-polvo-ws_data"), "0123456789abcdef0123456789abcdef");
  let r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 6, r.all);
  assert.match(
    r.all,
    /the volumes polvo-ws_data \(install 0123456789abcdef0123456789abcdef\) were made by another polvo install/,
  );
  // An install made before labels: no POLVO_INSTALL_ID, unlabelled volumes and containers.
  const w2 = await legacyInstall();
  const envFile = path.join(w2.dir, ".env");
  r = run(w2, ["--yes", "--no-open"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /made before install labels/);
  const env = envOf(envFile);
  assert.equal(env.POLVO_INSTALL_LEGACY, "1");
  assert.match(env.POLVO_INSTALL_ID, /^[0-9a-f]{32}$/);
  r = polvo(w2, ["uninstall", "--delete-data", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w2), /volume rm/);
  assert.match(
    r.all,
    /delete them yourself: docker volume rm polvo-ws_data polvo-ws_pgdata polvo-ws_harness/,
  );
});

/** An install made before labels: no POLVO_INSTALL_ID, unlabelled volumes and containers. */
async function legacyInstall() {
  const w = await installed();
  const envFile = path.join(w.dir, ".env");
  writeFileSync(envFile, readFileSync(envFile, "utf8").replace(/^POLVO_INSTALL_ID=.*\n/m, ""));
  for (const v of ["data", "harness", "pgdata"])
    writeFileSync(path.join(w.state, `vol-polvo-ws_${v}`), "");
  writeFileSync(path.join(w.state, "objects"), objects(w).replace(/ [0-9a-f]{32} /g, " - "));
  return w;
}

test("N1: an install from before labels claims an unlabelled container only when Compose made it from its own dir", async () => {
  const w = await legacyInstall();
  // Its own unlabelled containers (made from this dir) still count as its own.
  let r = polvo(w, ["stop"]);
  assert.equal(r.code, 0, r.all);
  // Another stack's unlabelled container in the same project, made from elsewhere.
  writeFileSync(
    path.join(w.state, "objects"),
    "container fx9 polvo-ws-other-1 polvo-ws other - running /srv/homelab\n",
    { flag: "a" },
  );
  for (const args of [["start"], ["stop"], ["uninstall", "--yes"]]) {
    r = polvo(w, args);
    assert.equal(r.code, 1, `${args.join(" ")}: ${r.all}`);
    assert.match(r.all, /holds objects this install did not create: container polvo-ws-other-1/);
    assert.match(
      r.all,
      /made before install labels: an unlabelled container counts as its own only when Compose made it from /,
    );
  }
  r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 6, r.all);
  assert.match(r.all, /container polvo-ws-other-1 \(no install label\)/);
  assert.match(r.all, /remove them yourself \(docker rm -f <name>/);
  assert.doesNotMatch(log(w), /compose .* down\b/);
  assert.match(
    objects(w),
    /^container fx9 polvo-ws-other-1 polvo-ws other - running \/srv\/homelab$/m,
  );
});

test("N3: a runtime that cannot list containers, networks or volumes stops the installer and polvo (fail closed)", async () => {
  for (const hook of ["ps-fail", "netls-fail", "volls-fail"]) {
    const w = world();
    writeFileSync(path.join(w.state, hook), "");
    const r = run(w, ["--yes", "--no-open"]);
    assert.equal(r.code, 1, `${hook}: ${r.all}`);
    assert.match(r.all, /cannot list the containers, networks or volumes on the runtime/);
    assert.ok(!existsSync(w.dir), `${hook}: the install dir was created`);
    assert.doesNotMatch(log(w), MUTATING);
  }
  const w = await installed();
  for (const hook of ["ps-fail", "netls-fail"]) {
    writeFileSync(path.join(w.state, hook), "");
    for (const args of [["stop"], ["uninstall", "--yes"]]) {
      const r = polvo(w, args);
      assert.equal(r.code, 1, `${hook} ${args.join(" ")}: ${r.all}`);
      assert.match(r.all, /cannot list the containers and networks of project polvo-ws/);
    }
    rmSync(path.join(w.state, hook));
  }
  assert.doesNotMatch(log(w), /compose .* (down|stop)\b/);
});

test("N3: a container that is there but cannot be read counts as not this install's", async () => {
  const w = await installed();
  writeFileSync(path.join(w.state, "inspect-fail"), "");
  let r = polvo(w, ["uninstall", "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /container polvo-ws-workspace-1 \(cannot be read\)/);
  r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 6, r.all);
  assert.match(r.all, /container polvo-ws-workspace-1 \(cannot be read\)/);
  assert.doesNotMatch(log(w), /compose .* down\b/);
});

test("N4: after uninstall and rm -rf of the folder, a reinstall names the left volumes and --delete-orphan-volumes removes only them", async () => {
  const w = await installed();
  let r = polvo(w, ["uninstall", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    /if you remove .* without that, the volumes stay, and only you can delete them/,
  );
  assert.match(r.all, /install\.sh --project polvo-ws --delete-orphan-volumes/);
  const oldId = envOf(path.join(w.dir, ".env")).POLVO_INSTALL_ID;
  rmSync(w.dir, { recursive: true, force: true });
  // Beside them, another project's unlabelled volume, which must survive.
  writeFileSync(path.join(w.state, "vol-other_pgdata"), "");
  r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 6, r.all);
  assert.match(r.all, new RegExp(`polvo-ws_data \\(install ${oldId}\\)`));
  assert.match(r.all, /were made by another polvo install/);
  assert.match(r.all, /--delete-orphan-volumes/);
  assert.ok(!existsSync(w.dir));
  // No terminal and no --yes: nothing deleted.
  r = run(w, ["--delete-orphan-volumes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(
    r.all,
    /Deleting these volumes cannot be undone: polvo-ws_data polvo-ws_harness polvo-ws_pgdata/,
  );
  assert.match(r.all, /needs a terminal to type "delete", or --yes; nothing was deleted/);
  // The wrong word: nothing deleted.
  r = run(w, ["--delete-orphan-volumes"], { tty: "yes\n" });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /cancelled; nothing was deleted/);
  assert.doesNotMatch(log(w), /volume rm/);
  // Dry run: nothing deleted.
  r = run(w, ["--delete-orphan-volumes", "--dry-run", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w), /volume rm/);
  r = run(w, ["--delete-orphan-volumes"], { tty: "delete\n" });
  assert.equal(r.code, 0, r.all);
  for (const v of ["polvo-ws_data", "polvo-ws_harness", "polvo-ws_pgdata"])
    assert.match(log(w), new RegExp(`^docker volume rm ${v}$`, "m"));
  assert.ok(existsSync(path.join(w.state, "vol-other_pgdata")));
  const [p1, p2] = await ports();
  r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 0, r.all);
});

test("N4: --delete-orphan-volumes never deletes an unlabelled volume, a live install's, or one whose containers remain", async () => {
  // Unlabelled and foreign-labelled volumes under the default names.
  const w = world();
  writeFileSync(path.join(w.state, "vol-polvo-ws_data"), "");
  writeFileSync(path.join(w.state, "vol-polvo-ws_pgdata"), "homelab");
  let r = run(w, ["--delete-orphan-volumes", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /polvo-ws_data: no polvo install label/);
  assert.match(r.all, /polvo-ws_pgdata: its label \(homelab\) is not a polvo install id; kept/);
  assert.match(r.all, /no volume to delete/);
  assert.doesNotMatch(log(w), /volume rm/);
  // A live install elsewhere made these (its folder still holds its id): kept.
  const a = await installed();
  const other = path.join(a.base, "other");
  r = run(a, ["--delete-orphan-volumes", "--yes", "--dir", other]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /the install at .* is still there; kept/);
  // Its folder gone, but its containers are still there: kept.
  rmSync(a.dir, { recursive: true, force: true });
  r = run(a, ["--delete-orphan-volumes", "--yes", "--dir", other]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /containers of install [0-9a-f]{32} still exist/);
  assert.doesNotMatch(log(a), /volume rm/);
  // This install's own: kept, pointing at polvo uninstall --delete-data.
  const b = await installed();
  r = run(b, ["--delete-orphan-volumes", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /this install's own .*polvo uninstall --delete-data/);
  assert.doesNotMatch(log(b), /volume rm/);
  assert.equal(run(b, ["--uninstall", "--delete-orphan-volumes"]).code, 2);
});

// ── The polvo command: backup, restore, upgrade, uninstall ──────────────────────────────────

/** An installed world; on Postgres unless `postgres: false` (SQLite, the installer's default). */
async function installed({ postgres = true } = {}) {
  const w = world();
  const [p1, p2] = await ports();
  const r = run(w, [
    "--yes",
    "--no-open",
    "--port",
    String(p1),
    "--pages-port",
    String(p2),
    ...(postgres ? ["--postgres"] : []),
  ]);
  assert.equal(r.code, 0, r.all);
  return w;
}
const polvo = (w, args, opts) => run(w, args, { ...opts, cmd: path.join(w.dir, "bin/polvo") });
const members = (file) =>
  spawnSync("tar", ["-tf", file], { encoding: "utf8" }).stdout.trim().split("\n").sort();

test("the voice listener's port: compose.voice.yaml is named only while polvo.env sets POLVO_VOICE_URL", async () => {
  const w = await installed({ postgres: false });
  assert.ok(existsSync(path.join(w.dir, "compose.voice.yaml")), "the installer ships compose.voice.yaml");
  assert.doesNotMatch(log(w), /compose\.voice\.yaml/);
  const pe = path.join(w.dir, "polvo.env");
  writeFileSync(pe, `${readFileSync(pe, "utf8")}POLVO_VOICE_URL=https://my-mac.tail1234.ts.net\n`);
  let before = log(w).length;
  let r = polvo(w, ["restart"]);
  assert.equal(r.code, 0, r.all);
  assert.match(
    log(w).slice(before),
    /docker compose --project-directory \S+ -f \S+compose\.yaml -f \S+compose\.voice\.yaml -p \S+ up -d --wait --no-build/,
  );
  // Emptied again: the port is not published, so a host where 4440 is taken is unaffected.
  writeFileSync(pe, readFileSync(pe, "utf8").replace(/^POLVO_VOICE_URL=.*$/m, "POLVO_VOICE_URL="));
  before = log(w).length;
  r = polvo(w, ["restart"]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w).slice(before), /compose\.voice\.yaml/);
});

test("backup: one 0600 archive, no secrets by default; --include-secrets adds exactly two keys", async () => {
  const w = await installed();
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a]);
  assert.equal(r.code, 0, r.all);
  assert.equal(mode(a), 0o600);
  assert.deepEqual(members(a), ["data.tar.gz", "db.dump", "manifest"]);
  const manifest = spawnSync("tar", ["-xOf", a, "manifest"], { encoding: "utf8" }).stdout;
  assert.match(manifest, /^includes_secrets=no$/m);
  assert.match(manifest, /^master_key_fingerprint=[0-9a-f]{16}$/m);
  // #342: the user data only, named one by one, read-only.
  assert.match(
    log(w),
    /^docker run --rm --network none --entrypoint sh -v polvo-ws_data:\/var\/lib\/polvo:ro pgvector\/pgvector:0\.8\.0-pg17 -c /m,
  );
  assert.match(log(w), / sh memory pages policy harness-state known_hosts scratch$/m);
  assert.doesNotMatch(log(w), /--entrypoint tar .*--create/);
  // --full: the whole volume, as before #342.
  clearLog(w);
  r = polvo(w, ["backup", path.join(w.base, "full.tar"), "--full"]);
  assert.equal(r.code, 0, r.all);
  assert.match(
    log(w),
    /^docker run --rm --network none --entrypoint tar -v polvo-ws_data:\/var\/lib\/polvo:ro pgvector\/pgvector:0\.8\.0-pg17 --create --gzip --file - --numeric-owner --acls --xattrs --exclude=\.\/runs --exclude=\.\/tmp /m,
  );
  r = polvo(w, ["backup", "--bogus"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /usage: polvo backup \[file\] \[--include-secrets\] \[--full\]/);
  const b = path.join(w.base, "b.tar");
  r = polvo(w, ["backup", b, "--include-secrets"]);
  assert.equal(r.code, 0, r.all);
  const secrets = spawnSync("tar", ["-xOf", b, "secrets.env"], { encoding: "utf8" }).stdout;
  assert.deepEqual(
    secrets
      .trim()
      .split("\n")
      .map((l) => l.split("=")[0])
      .sort(),
    ["BETTER_AUTH_SECRET", "CREDENTIALS_MASTER_KEY"],
  );
  assert.match(r.all, /holds CREDENTIALS_MASTER_KEY/);
});

test("M2: a full backup leaves out the agents' sign-in files; --include-secrets keeps them", async () => {
  const w = await installed();
  const vol = path.join(w.state, "volume");
  const signIns = [
    "agent-home/a1/.config/cursor/auth.json",
    "agent-home/a1/.cursor/auth.json",
    "agent-home/a1/.claude/.credentials.json",
    "agent-home/a1/.git-credentials",
    "agent-home/a1/.config/gh/hosts.yml",
    "agent-home/a1/.ssh/id_ed25519",
    "agent-home/a1/.npmrc",
    "agent-home/a1/.netrc",
    "agent-home/a1/.docker/config.json",
    "untrusted/r1/home/.git-credentials",
    // N6
    "agent-home/a1/.config/gcloud/credentials.db",
    "agent-home/a1/.kube/config",
    "agent-home/a1/.aws/sso/cache/token.json",
    "agent-home/a1/.gnupg/private-keys-v1.d/k.key",
    "agent-home/a1/.config/containers/auth.json",
    "agent-home/a1/.cargo/credentials.toml",
    "agent-home/a1/.codex/auth.json",
    "untrusted/r1/home/.gemini/oauth_creds.json",
  ];
  // Tool homes (agent's computer design 3.2): reinstallable, left out with or without secrets.
  const toolHomes = [
    "agent-home/a1/.local/bin/tsx",
    "agent-home/a1/.local/share/mise/installs/node/x",
    "agent-home/a1/.cargo/bin/rg",
    "agent-home/a1/go/bin/gopls",
    "agent-home/a1/tool-cache/npm/x",
  ];
  const kept = [
    "agent-home/a1/.localrc",
    "agent-home/a1/.claude/projects/x.jsonl",
    "agent-home/a1/notes.txt",
    "repos/s/w.git/HEAD",
  ];
  for (const f of [...signIns, ...toolHomes, ...kept]) {
    mkdirSync(path.dirname(path.join(vol, f)), { recursive: true });
    writeFileSync(path.join(vol, f), "x");
  }
  const inside = (file) =>
    spawnSync("/bin/sh", ["-c", `tar -xOf "$1" data.tar.gz | tar -tzf -`, "sh", file], {
      encoding: "utf8",
    })
      .stdout.split("\n")
      .map((l) => l.replace(/^\.\//, "").replace(/\/$/, ""));
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a, "--full"]);
  assert.equal(r.code, 0, r.all);
  let names = inside(a);
  for (const f of [...signIns, ...toolHomes])
    assert.ok(!names.includes(f), `${f} is in a full backup without --include-secrets`);
  for (const f of kept) assert.ok(names.includes(f), `${f} is missing`);
  const manifest = spawnSync("tar", ["-xOf", a, "manifest"], { encoding: "utf8" }).stdout;
  assert.match(manifest, /^agent_sign_ins=left-out$/m);
  // A full backup keeps the format restore.sh has always read (#342).
  assert.match(manifest, /^format=polvo-volume-backup\/1$/m);
  assert.match(manifest, /^scope=full$/m);
  assert.match(r.all, /treat it as sensitive/);
  const b = path.join(w.base, "b.tar");
  r = polvo(w, ["backup", b, "--include-secrets", "--full"]);
  assert.equal(r.code, 0, r.all);
  names = inside(b);
  for (const f of signIns) assert.ok(names.includes(f), `${f} is missing with --include-secrets`);
  for (const f of toolHomes)
    assert.ok(!names.includes(f), `${f} is in a backup with --include-secrets`);
  // No predictable file beside the target, and the temp dir is gone.
  assert.deepEqual(
    spawnSync("/bin/sh", ["-c", `ls -A "$1"`, "sh", w.base], { encoding: "utf8" })
      .stdout.split("\n")
      .filter((f) => /partial|\.polvo-backup/.test(f)),
    [],
  );
});

test("#130: full backups leave out the pull-request review caches; a restore works without them", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  const cache = "untrusted-cache/0a1b2c/turbo/entry";
  const kept = ["repos/s/w.git/HEAD", "untrusted/r1/home/notes.txt", "agent-home/a1/notes.txt"];
  for (const f of [cache, "untrusted-cache/3d4e5f/pnpm-store/x", ...kept]) {
    mkdirSync(path.dirname(path.join(vol, f)), { recursive: true });
    writeFileSync(path.join(vol, f), "x");
  }
  const inside = (file) =>
    spawnSync("/bin/sh", ["-c", `tar -xOf "$1" data.tar.gz | tar -tzf -`, "sh", file], {
      encoding: "utf8",
    })
      .stdout.split("\n")
      .map((l) => l.replace(/^\.\//, "").replace(/\/$/, ""));
  const a = path.join(w.base, "a.tar");
  const b = path.join(w.base, "b.tar");
  assert.equal(polvo(w, ["backup", a, "--full"]).code, 0);
  assert.equal(polvo(w, ["backup", b, "--include-secrets", "--full"]).code, 0);
  for (const file of [a, b]) {
    const names = inside(file);
    assert.deepEqual(
      names.filter((n) => n.startsWith("untrusted-cache")),
      [],
      `${path.basename(file)} holds the review caches`,
    );
    for (const f of kept) assert.ok(names.includes(f), `${f} is missing from ${path.basename(file)}`);
  }
  // Restored: the rest of the data is back, and the caches are gone (the next review builds its
  // own: the engine makes untrusted-cache/ again when a batch needs it).
  rmSync(path.join(vol, "repos"), { recursive: true });
  const r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /data volume restored/);
  for (const f of kept) assert.ok(existsSync(path.join(vol, f)), `${f} was not restored`);
  assert.ok(!existsSync(path.join(vol, "untrusted-cache")), "a review cache outlived the restore");
});

/** The files (not folders) in a backup's data archive, without the leading ./, sorted. */
const dataFiles = (file) =>
  spawnSync("/bin/sh", ["-c", `tar -xOf "$1" data.tar.gz | tar -tzf -`, "sh", file], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((l) => l && !l.endsWith("/"))
    .map((l) => l.replace(/^\.\//, ""))
    .sort();
const manifestOf = (file) => spawnSync("tar", ["-xOf", file, "manifest"], { encoding: "utf8" }).stdout;
/** Writes each file into the stub's data volume, its own path as its content. */
function plant(w, files) {
  for (const f of files) {
    const p = path.join(w.state, "volume", f);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, f);
  }
}
/** The space the stub's SQLite copy holds (spaces/space_<LIVE>.db), and one it does not. */
const LIVE = "0123456789abcdef0123456789abcdef";
const GONE = "fedcba9876543210fedcba9876543210";
/** #342: what a default backup keeps (the user data that cannot be rebuilt)... */
const USER_DATA_FILES = [
  `memory/${LIVE}/ori/notes.md`,
  `memory/${LIVE}/shared/team.md`,
  `pages/spaces/${LIVE}/site/v1/index.html`,
  `policy/${LIVE}/permission-rules.json`,
  `harness-state/${LIVE}/cursor/chats.json`,
  "known_hosts",
  `scratch/${LIVE}/s2/report.md`,
  `scratch/${LIVE}/s2/app/src/main.rs`,
  `checkouts/${LIVE}/s1/.polvo/attachments/m1/a.png`,
];
/** ...the build output and caches in scratch folders it leaves out... */
const SCRATCH_BUILD_FILES = [
  `scratch/${LIVE}/s2/app/node_modules/x/index.js`,
  `scratch/${LIVE}/s2/app/target/debug/app`,
  `scratch/${LIVE}/s2/.cache/pip/x`,
  `scratch/${LIVE}/s2/.npm/_cacache/x`,
  `scratch/${LIVE}/s2/.venv/bin/python`,
  `scratch/${LIVE}/s2/py/__pycache__/m.pyc`,
];
/** ...and the rest it leaves out: rebuilt, fetched again, or about this disk only. */
const LEFT_OUT_FILES = [
  `agent-home/${LIVE}/agents/ori/app/target/debug/app`,
  `agent-home/${LIVE}/agents/ori/app/node_modules/x/index.js`,
  `agent-home/${LIVE}/agents/ori/download.zip`,
  `agent-home/${LIVE}/.cache/pip/x`,
  `agent-home/${LIVE}/.npm/_cacache/x`,
  `agent-home/${LIVE}/.rustup/toolchains/x`,
  `agent-home/${LIVE}/.claude/projects/x.jsonl`,
  `checkouts/${LIVE}/s1/README.md`,
  `repos/${LIVE}/w.git/HEAD`,
  "untrusted-cache/0a1b2c/turbo/x",
  "untrusted/r1/home/x",
  "runs/r1/x",
  "tools/polvo-site/bin/polvo-site",
  "harness-login/l1/x",
  "ops/upgrade/request.json",
  "pages/staging/u1/x",
  "held-uids.jsonl",
];
const orphanedDirs = (w) => readdirSync(path.join(w.state, "volume")).filter((f) => f.startsWith("orphaned-before-restore-"));

test("#342: a default backup holds the database and the user data only; build output, caches, agent homes, checkouts and mirrors are left out", async () => {
  const w = await installed();
  plant(w, [...USER_DATA_FILES, ...SCRATCH_BUILD_FILES, ...LEFT_OUT_FILES]);
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a]);
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(members(a), ["data.tar.gz", "db.dump", "manifest"]);
  assert.deepEqual(dataFiles(a), [...USER_DATA_FILES].sort());
  const manifest = manifestOf(a);
  assert.match(manifest, /^format=polvo-volume-backup\/2$/m);
  assert.match(manifest, /^scope=data$/m);
  // Hard links are stored as the files they are (a restore refuses a link entry).
  assert.match(log(w), /--hard-dereference/);
  // An attachments folder reached through a link is not followed.
  const vol = path.join(w.state, "volume");
  mkdirSync(path.join(vol, "elsewhere/attachments"), { recursive: true });
  writeFileSync(path.join(vol, "elsewhere/attachments/secret"), "x");
  mkdirSync(path.join(vol, `checkouts/${LIVE}/s4`), { recursive: true });
  symlinkSync(path.join(vol, "elsewhere"), path.join(vol, `checkouts/${LIVE}/s4/.polvo`));
  const linked = path.join(w.base, "linked.tar");
  assert.equal(polvo(w, ["backup", linked]).code, 0);
  assert.deepEqual(dataFiles(linked), [...USER_DATA_FILES].sort());
  // --full keeps the rest, as before #342, but never a restore's leftovers.
  plant(w, [`orphaned-before-restore-20260101T000000Z/agent-home/${GONE}/x`, "restore-stage.20260101T000000Z.1/memory/x"]);
  const full = path.join(w.base, "full.tar");
  assert.equal(polvo(w, ["backup", full, "--full"]).code, 0);
  const inFull = dataFiles(full);
  for (const f of [...USER_DATA_FILES, `agent-home/${LIVE}/agents/ori/app/target/debug/app`, `checkouts/${LIVE}/s1/README.md`, `repos/${LIVE}/w.git/HEAD`, "held-uids.jsonl"])
    assert.ok(inFull.includes(f), `${f} is missing from a full backup`);
  assert.deepEqual(inFull.filter((f) => /^(orphaned-before-restore-|restore-stage\.)/.test(f)), []);
  // A new install has none of the user data yet: the backup works, its data archive empty.
  for (const top of ["memory", "pages", "policy", "harness-state", "known_hosts", "scratch", "checkouts"])
    rmSync(path.join(vol, top), { recursive: true });
  const empty = path.join(w.base, "empty.tar");
  r = polvo(w, ["backup", empty]);
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(dataFiles(empty), []);
});

test("#342: restoring a default backup puts the database and the user data back and leaves agent homes, checkouts and mirrors as they are", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  const extra = [`checkouts/${LIVE}/s3/.polvo/attachments/m/c.png`, `checkouts/${LIVE}/s9/.polvo/attachments/m/d.png`];
  plant(w, [...USER_DATA_FILES, ...SCRATCH_BUILD_FILES, ...LEFT_OUT_FILES, ...extra]);
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  // After the backup: memory changed and added to, a new page version, a new attachment, new
  // build output, a new checkout, known_hosts gone, the checkout s9 removed, and in s3 an agent
  // swapped .polvo for a link to a folder outside it.
  writeFileSync(path.join(vol, `memory/${LIVE}/ori/notes.md`), "changed");
  writeFileSync(path.join(vol, `checkouts/${LIVE}/s1/README.md`), "changed");
  const laterData = [`memory/${LIVE}/ori/later.md`, `pages/spaces/${LIVE}/site/v2/index.html`, `checkouts/${LIVE}/s1/.polvo/attachments/m2/b.png`];
  const laterRest = [`agent-home/${LIVE}/agents/ori/app/target/debug/app2`, `checkouts/${LIVE}/s5/x`];
  plant(w, [...laterData, ...laterRest]);
  rmSync(path.join(vol, "known_hosts"));
  rmSync(path.join(vol, `checkouts/${LIVE}/s9`), { recursive: true });
  rmSync(path.join(vol, `checkouts/${LIVE}/s3/.polvo`), { recursive: true });
  mkdirSync(path.join(vol, "elsewhere"));
  symlinkSync(path.join(vol, "elsewhere"), path.join(vol, `checkouts/${LIVE}/s3/.polvo`));
  writeFileSync(path.join(w.state, "accounts"), "1\n");
  const r = polvo(w, ["restore", a, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /Restored 2 database files/);
  assert.match(r.all, /agent homes, checkouts, mirrors and the rest of the volume stay as they are/);
  assert.doesNotMatch(r.all, /must be signed in again/);
  // The user data is as it was at the backup, the attachments in their checkout included.
  for (const f of USER_DATA_FILES)
    assert.equal(readFileSync(path.join(vol, f), "utf8"), f, `${f} is not as it was at the backup`);
  for (const f of laterData) assert.ok(!existsSync(path.join(vol, f)), `${f} outlived the restore`);
  // Scratch folders are replaced like the rest of the user data: their build output goes.
  for (const f of SCRATCH_BUILD_FILES) assert.ok(!existsSync(path.join(vol, f)), `${f} outlived the restore`);
  // The rest of the volume is as it was before the restore, what came after the backup included
  // (unfinished page uploads go with pages/).
  for (const f of [...LEFT_OUT_FILES.filter((f) => !f.startsWith("pages/")), ...laterRest])
    assert.ok(existsSync(path.join(vol, f)), `${f} was removed by the restore`);
  assert.equal(readFileSync(path.join(vol, `checkouts/${LIVE}/s1/README.md`), "utf8"), "changed");
  // Attachments whose checkout is gone, or reached through a link, are not written there: they
  // are kept in the orphaned folder, root's alone.
  assert.deepEqual(readdirSync(path.join(vol, "elsewhere")), []);
  assert.ok(!existsSync(path.join(vol, `checkouts/${LIVE}/s9`)), "a removed checkout came back");
  const [orph] = orphanedDirs(w);
  assert.ok(orph, "no orphaned folder");
  assert.equal(mode(path.join(vol, orph)), 0o700);
  assert.ok(existsSync(path.join(vol, orph, `attachments/${LIVE}/s3/m/c.png`)));
  assert.ok(existsSync(path.join(vol, orph, `attachments/${LIVE}/s9/m/d.png`)));
  assert.match(r.all, new RegExp(`kept: attachments/${LIVE}/s9`));
  assert.ok(!readdirSync(vol).some((f) => f.startsWith("restore-stage.")), "the staging folder was left");
  // The safety backup taken first is of the same scope: it holds what the restore replaces.
  const safety = spawnSync("/bin/sh", ["-c", `ls "$1"/backups/pre-restore-*.tar`, "sh", w.dir], { encoding: "utf8" }).stdout.trim();
  assert.ok(safety, "no safety backup");
  assert.match(manifestOf(safety), /^scope=data$/m);
});

test("#342: a default restore moves the folders of spaces the restored database does not have out of reach", async () => {
  for (const postgres of [false, true]) {
    const w = await installed({ postgres });
    const vol = path.join(w.state, "volume");
    // On Postgres the spaces are the dump's schemas (pg_restore --list).
    writeFileSync(path.join(w.state, "pg-list"), `;\n; Archive created at x\n212; 2615 16386 SCHEMA - space_${LIVE} polvo\n`);
    const gone = [`agent-home/${GONE}/.ssh/id_ed25519`, `repos/${GONE}/w.git/HEAD`, `checkouts/${GONE}/s/a.txt`];
    const kept = [`agent-home/${LIVE}/notes.txt`, `repos/${LIVE}/w.git/HEAD`, `checkouts/${LIVE}/s/a.txt`, "agent-home/not-a-space/x"];
    plant(w, [...gone, ...kept]);
    const a = path.join(w.base, "a.tar");
    assert.equal(polvo(w, ["backup", a]).code, 0);
    const r = polvo(w, ["restore", a, "--yes"]);
    assert.equal(r.code, 0, `${postgres}: ${r.all}`);
    assert.match(r.all, /folders in repos\/, checkouts\/ and agent-home\/ of spaces the backup's database does not have/);
    const [orph] = orphanedDirs(w);
    assert.ok(orph, `${postgres}: no orphaned folder`);
    assert.equal(mode(path.join(vol, orph)), 0o700);
    for (const f of gone) {
      assert.ok(!existsSync(path.join(vol, f)), `${postgres}: ${f} stayed in place`);
      assert.ok(existsSync(path.join(vol, orph, f)), `${postgres}: ${f} is not in ${orph}`);
    }
    for (const f of kept) assert.ok(existsSync(path.join(vol, f)), `${postgres}: ${f} was moved`);
    assert.match(r.all, new RegExp(`folders of spaces the restored database does not have, /var/lib/polvo/${orph}`));
  }
});

test("#342: when the restored database lists no space, a default restore moves nothing aside and names what it left; a killed restore's stage folder goes", async () => {
  for (const postgres of [false, true]) {
    const w = await installed({ postgres });
    const vol = path.join(w.state, "volume");
    // Postgres: a table of contents without SCHEMA lines. SQLite: a copy without spaces/.
    writeFileSync(path.join(w.state, "pg-list"), ";\n; Archive created at x\n3; 2615 16386 TABLE public user polvo\n");
    writeFileSync(path.join(w.state, "sqlite-no-spaces"), "");
    const left = [`agent-home/${GONE}/notes.txt`, `repos/${LIVE}/w.git/HEAD`, `checkouts/${GONE}/s/a.txt`];
    plant(w, [...left, "restore-stage.20200101T000000Z.1/memory/x"]);
    const a = path.join(w.base, "a.tar");
    assert.equal(polvo(w, ["backup", a]).code, 0);
    const r = polvo(w, ["restore", a, "--yes"]);
    assert.equal(r.code, 0, `${postgres}: ${r.all}`);
    for (const f of left) assert.ok(existsSync(path.join(vol, f)), `${postgres}: ${f} was moved`);
    assert.deepEqual(orphanedDirs(w), [], `${postgres}: something was moved aside`);
    assert.match(r.all, /the restored database lists no space, so nothing was moved aside/);
    assert.match(r.all, /move them out of the volume by hand before you create a space/);
    for (const f of [`agent-home/${GONE}`, `repos/${LIVE}`, `checkouts/${GONE}`])
      assert.ok(r.all.includes(`left in place: ${f}`), `${postgres}: ${f} not named\n${r.all}`);
    assert.ok(!readdirSync(vol).some((f) => f.startsWith("restore-stage.")), `${postgres}: a stage folder was left`);
  }
});

test("#342: a default backup leaves out what a restore refuses (a fifo, a link in attachments or at the top) and says so; it still restores", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  plant(w, USER_DATA_FILES);
  // What an agent can leave: a fifo in its memory, a link in a chat's attachments, a link at the
  // top of the user data; a link inside memory is fine and kept.
  assert.equal(spawnSync("mkfifo", [path.join(vol, `memory/${LIVE}/ori/pipe`)]).status, 0);
  symlinkSync("/etc/passwd", path.join(vol, `checkouts/${LIVE}/s1/.polvo/attachments/m1/link`));
  symlinkSync("notes.md", path.join(vol, `memory/${LIVE}/ori/alias.md`));
  mkdirSync(path.join(vol, "elsewhere"));
  rmSync(path.join(vol, "policy"), { recursive: true });
  symlinkSync(path.join(vol, "elsewhere"), path.join(vol, "policy"), "dir");
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a]);
  assert.equal(r.code, 0, r.all);
  for (const f of [`memory/${LIVE}/ori/pipe`, `checkouts/${LIVE}/s1/.polvo/attachments/m1/link`, "policy"])
    assert.ok(r.all.includes(`left out ./${f}`), `${f} not named\n${r.all}`);
  const names = spawnSync("/bin/sh", ["-c", `tar -xOf "$1" data.tar.gz | tar -tvzf -`, "sh", a], { encoding: "utf8" }).stdout;
  assert.match(names, /^l.* \.\/memory\/0123456789abcdef0123456789abcdef\/ori\/alias\.md -> notes\.md$/m);
  assert.doesNotMatch(names, /pipe|attachments\/m1\/link|\.\/policy/);
  r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 0, r.all);
  for (const f of USER_DATA_FILES.filter((f) => !f.startsWith("policy/")))
    assert.equal(readFileSync(path.join(vol, f), "utf8"), f, `${f} not restored`);
  assert.equal(readlinkSync(path.join(vol, `memory/${LIVE}/ori/alias.md`)), "notes.md");
});

test("#342: a left-out name is printed on one line without control bytes; a file that cannot be read makes the backup say it is incomplete", async (t) => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  plant(w, USER_DATA_FILES);
  // An agent's fifo whose name would move the cursor, set the title and forge a line.
  const evil = "bad\u001b[2K\u001b]0;pwned\u0007\npolvo-backup: backup ok";
  assert.equal(spawnSync("mkfifo", [path.join(vol, `memory/${LIVE}/ori`, evil)]).status, 0);
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a]);
  assert.equal(r.code, 0, r.all);
  const lines = r.all.split("\n");
  const named = lines.filter((l) => l.includes("WARN: left out"));
  assert.equal(named.length, 1, r.all);
  assert.equal(named[0], `polvo-backup: WARN: left out ./memory/${LIVE}/ori/bad[2K]0;pwned?polvo-backup: backup ok`);
  const control = [...r.all].filter((c) => {
    const n = c.codePointAt(0);
    return (n < 0x20 && n !== 0x09 && n !== 0x0a) || n === 0x7f;
  });
  assert.deepEqual(control, [], "a control byte reached the terminal");
  assert.ok(!lines.some((l) => l.trim() === "polvo-backup: backup ok"), "a line was forged");
  assert.match(r.all, /^polvo-backup: backup ok: /m);
  // A file tar cannot open (a run user's, unreadable here): the backup still ends with 0, so an
  // upgrade goes on, but says it is incomplete and names the file. Root reads it anyway.
  if (process.getuid?.() === 0) return t.skip("root reads a mode 000 file");
  const locked = path.join(vol, `memory/${LIVE}/ori/locked.md`);
  writeFileSync(locked, "x");
  chmodSync(locked, 0o000);
  r = polvo(w, ["backup", path.join(w.base, "b.tar")]);
  chmodSync(locked, 0o600);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, new RegExp(`^polvo-backup: WARN: could not read: .*memory/${LIVE}/ori/locked\\.md: (Warning: )?Cannot open`, "m"));
  assert.match(r.all, /^polvo-backup: WARN: backup INCOMPLETE: /m);
  assert.doesNotMatch(r.all, /^polvo-backup: backup ok/m);
  // A folder find cannot read (a run user's, unreadable here) loses all it holds: it is named the
  // same way, on its own makes the backup incomplete, and the file inside is not in the archive.
  const sealed = path.join(vol, `memory/${LIVE}/ori/sealed`);
  mkdirSync(sealed);
  writeFileSync(path.join(sealed, "inside.md"), "x");
  chmodSync(sealed, 0o000);
  const c = path.join(w.base, "c.tar");
  r = polvo(w, ["backup", c]);
  chmodSync(sealed, 0o700);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, new RegExp(`^polvo-backup: WARN: could not read: .*memory/${LIVE}/ori/sealed.*Permission denied`, "m"));
  assert.doesNotMatch(r.all, /locked\.md/);
  assert.match(r.all, /^polvo-backup: WARN: backup INCOMPLETE: /m);
  assert.doesNotMatch(r.all, /^polvo-backup: backup ok/m);
  assert.ok(!r.all.split("\n").some((l) => /Permission denied/.test(l) && !l.startsWith("polvo-backup: WARN: could not read: ")), r.all);
  assert.ok(!dataFiles(c).includes(`memory/${LIVE}/ori/sealed/inside.md`), "the unreadable folder's file is in the archive");
});

/** This machine's GNU tar: `tar` on Linux, Homebrew's `gtar` on a Mac. */
function gnuTar() {
  for (const t of ["tar", "gtar"]) {
    const p = path.join(realTools(), t);
    if (/GNU tar/.test(spawnSync(p, ["--version"], { encoding: "utf8" }).stdout ?? "")) return p;
  }
  throw new Error("no GNU tar on this machine (tar or gtar)");
}

/**
 * #475: a Mac's tools in the world's bin, ahead of the real ones. `tar` answers as bsdtar does and
 * refuses the long options bsdtar 3.5 lacks (GNU tar's own); `find` refuses GNU find's own
 * primaries; `gtar` is GNU tar as Homebrew builds it for macOS, without xattr support (it needs
 * Linux's lgetxattr), which it says once. Anything else reaches this machine's tools.
 */
function asMac(w) {
  const real = realTools();
  const bin = (name, body) => writeFileSync(path.join(w.bin, name), body, { mode: 0o755 });
  bin(
    "tar",
    String.raw`#!/bin/bash
for a; do
  case $a in
    --version) echo "bsdtar 3.5.3 - libarchive 3.7.4 zlib/1.2.12 liblzma/5.4.3 bz2lib/1.0.8"; exit 0 ;;
    --acls | --create | --exclude=* | --extract | --file | --files-from | --gzip | --list | --no-recursion | --no-same-owner | --no-same-permissions | --null | --numeric-owner | --same-permissions | --to-stdout | --verbose | --xattrs) ;;
    --*) echo "tar: Option $a is not supported" >&2; exit 1 ;;
  esac
done
exec "${real}/tar" "$@"
`,
  );
  bin(
    "find",
    String.raw`#!/bin/bash
for a; do
  case $a in
    -fprint | -fprint0 | -fprintf | -fls | -printf | -readable | -writable | -executable | -regextype | -ignore_readdir_race | -noignore_readdir_race | -warn | -nowarn | -files0-from | -wholename | -iwholename | -context)
      echo "find: $a: unknown primary or operator" >&2; exit 1 ;;
  esac
done
exec "${real}/find" "$@"
`,
  );
  bin(
    "gtar",
    String.raw`#!/bin/bash
for a; do [ "$a" = --xattrs ] && { echo "gtar: XATTR support is not available" >&2; break; }; done
exec "${gnuTar()}" "$@"
`,
  );
}

test("#475: on a Mac (bsdtar and BSD find on the host) the default backup's archive step runs with GNU tar, as in the container, and holds what it holds on Linux", async () => {
  const w = await installed({ postgres: false });
  asMac(w);
  const vol = path.join(w.state, "volume");
  plant(w, [...USER_DATA_FILES, ...SCRATCH_BUILD_FILES, ...LEFT_OUT_FILES]);
  assert.equal(spawnSync("mkfifo", [path.join(vol, `memory/${LIVE}/ori/pipe`)]).status, 0);
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(r.all, /not supported|unknown primary|XATTR support/);
  assert.match(r.all, new RegExp(`^polvo-backup: WARN: left out \\./memory/${LIVE}/ori/pipe$`, "m"));
  assert.match(r.all, /^polvo-backup: backup ok: /m);
  assert.deepEqual(members(a), ["data.tar.gz", "manifest", "sqlite.tar"]);
  assert.deepEqual(dataFiles(a), [...USER_DATA_FILES].sort());
  // The host's own tar reads it back.
  writeFileSync(path.join(vol, `memory/${LIVE}/ori/notes.md`), "changed");
  r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 0, r.all);
  for (const f of USER_DATA_FILES) assert.equal(readFileSync(path.join(vol, f), "utf8"), f, `${f} not restored`);
});

test("#342: a full backup restores the whole volume as before, and its safety backup is full too", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  plant(w, [...USER_DATA_FILES, `agent-home/${LIVE}/agents/ori/notes.txt`, `checkouts/${LIVE}/s1/README.md`]);
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a, "--full"]).code, 0);
  plant(w, [`agent-home/${LIVE}/agents/ori/later.txt`]);
  rmSync(path.join(vol, "checkouts"), { recursive: true });
  writeFileSync(path.join(w.state, "accounts"), "1\n");
  const r = polvo(w, ["restore", a, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /EMPTY the volume/);
  for (const f of [...USER_DATA_FILES, `agent-home/${LIVE}/agents/ori/notes.txt`, `checkouts/${LIVE}/s1/README.md`])
    assert.ok(existsSync(path.join(vol, f)), `${f} was not restored`);
  assert.ok(!existsSync(path.join(vol, `agent-home/${LIVE}/agents/ori/later.txt`)), "a full restore kept a file the backup does not have");
  const safety = spawnSync("/bin/sh", ["-c", `ls "$1"/backups/pre-restore-*.tar`, "sh", w.dir], { encoding: "utf8" }).stdout.trim();
  assert.ok(safety, "no safety backup");
  assert.match(manifestOf(safety), /^scope=full$/m);
  assert.ok(dataFiles(safety).includes(`agent-home/${LIVE}/agents/ori/later.txt`), "the safety backup of a full restore is not full");
});

test("#342: restore refuses a default backup whose data archive holds more than the user data, a link, the volume's top, or a scope its format never has", async () => {
  const w = await installed({ postgres: false });
  plant(w, USER_DATA_FILES);
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  const list = ["manifest", "sqlite.tar", "data.tar.gz"];
  /** The backup with its data archive packed from `build(inner)`, which returns tar's paths. */
  const craft = (name, build) =>
    repack(
      w,
      a,
      name,
      (d) => {
        const inner = path.join(d, "inner");
        mkdirSync(inner);
        spawnSync("tar", ["-xzf", path.join(d, "data.tar.gz"), "-C", inner]);
        const paths = build(inner);
        const t = spawnSync("tar", ["-czf", path.join(d, "data.tar.gz"), "-C", inner, ...paths], {
          env: { ...process.env, COPYFILE_DISABLE: "1" },
        });
        assert.equal(t.status, 0, t.stderr?.toString());
      },
      list,
    );
  const put = (inner, f, body = "x") => {
    mkdirSync(path.dirname(path.join(inner, f)), { recursive: true });
    writeFileSync(path.join(inner, f), body);
  };
  const cases = [
    ["home", (i) => (put(i, `agent-home/${LIVE}/.bashrc`), ["./memory", "./agent-home"]), /holds "agent-home", which a backup of the database and user data does not have/],
    ["checkout", (i) => (put(i, `checkouts/${LIVE}/s1/README.md`), ["./memory", `./checkouts/${LIVE}/s1/README.md`]), /holds "checkouts", which a backup of the database and user data does not have/],
    ["top", () => ["."], /holds the volume's top folder/],
    [
      "top-link",
      (i) => {
        rmSync(path.join(i, "scratch"), { recursive: true, force: true });
        symlinkSync("/etc", path.join(i, "scratch"));
        return ["./memory", "./scratch"];
      },
      /holds a hard link, a device or a link where none belongs/,
    ],
    [
      "hardlink",
      (i) => {
        put(i, "memory/h1");
        spawnSync("ln", [path.join(i, "memory/h1"), path.join(i, "memory/h2")]);
        return ["./memory"];
      },
      /holds a hard link, a device or a link where none belongs/,
    ],
    [
      "attachment-link",
      (i) => {
        const d = path.join(i, `checkouts/${LIVE}/s1/.polvo/attachments`);
        symlinkSync("/etc/passwd", path.join(d, "l"));
        return ["./memory", `./checkouts/${LIVE}/s1/.polvo/attachments`];
      },
      /holds a hard link, a device or a link where none belongs/,
    ],
  ];
  for (const [name, build, re] of cases) {
    const r = polvo(w, ["restore", craft(name, build), "--yes"]);
    assert.equal(r.code, 1, `${name}: ${r.all}`);
    assert.match(r.all, re, name);
  }
  assert.doesNotMatch(log(w), /stop workspace test-db/);
  const scope = (name, from, to) =>
    repack(
      w,
      a,
      name,
      (d) => {
        const m = path.join(d, "manifest");
        writeFileSync(m, readFileSync(m, "utf8").replace(from, to));
      },
      list,
    );
  for (const [name, from, to] of [
    ["full2", /^scope=data$/m, "scope=full"],
    ["none2", /^scope=data\n/m, ""],
    ["data1", /^format=polvo-volume-backup\/2$/m, "format=polvo-volume-backup/1"],
  ]) {
    const r = polvo(w, ["restore", scope(name, from, to), "--yes"]);
    assert.equal(r.code, 1, `${name}: ${r.all}`);
    assert.match(r.all, /which no polvo backup has; not using it/, name);
  }
  assert.doesNotMatch(log(w), /stop workspace test-db/);
});

test("#342: backup.sh and restore.sh name the same user data", () => {
  const list = (f) => readFileSync(path.join(ROOT, "deploy/workspace", f), "utf8").match(/^USER_DATA="([^"]*)"$/m)?.[1];
  assert.equal(list("backup.sh"), "memory pages policy harness-state known_hosts scratch");
  assert.equal(list("restore.sh"), list("backup.sh"));
});

test("#342: the warnings before data is deleted point at polvo backup --full, which keeps all of it", () => {
  const text = (f) => readFileSync(path.join(ROOT, "deploy/workspace", f), "utf8");
  assert.match(text("install.sh"), /cannot be used again; a backup file made with polvo backup --full/);
  assert.doesNotMatch(text("install.sh"), /made with polvo backup is the way to keep the data/);
  assert.equal((text("polvo").match(/^Backups made with polvo backup are files and are not touched\. A default one holds the database and user data; to keep\nthe agent homes, checkouts and mirrors too, take polvo backup --full first\.$/gm) ?? []).length, 2);
});

test("restore: refuses onto an install with an account without --force; with --force backs it up first", async () => {
  const w = await installed();
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  writeFileSync(path.join(w.state, "accounts"), "1\n");
  let r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /has 1 account\(s\)/);
  assert.doesNotMatch(log(w), /stop workspace test-db/);
  r = polvo(w, ["restore", a, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /master key matches/);
  const l = log(w);
  assert.match(l, /stop workspace test-db/);
  assert.match(
    l,
    /^docker run --rm -i --network none --entrypoint sh -v polvo-ws_data:\/var\/lib\/polvo /m,
  );
  assert.ok(
    spawnSync("/bin/sh", ["-c", `ls ${w.dir}/backups/pre-restore-*.tar`]).status === 0,
    "no safety backup",
  );
});

test("restore: refuses an archive with unknown members", async () => {
  const w = await installed();
  const evil = path.join(w.base, "evil");
  mkdirSync(evil);
  writeFileSync(path.join(evil, "manifest"), "format=polvo-volume-backup/1\n");
  writeFileSync(path.join(evil, "x"), "");
  spawnSync("tar", ["-cf", path.join(w.base, "evil.tar"), "-C", evil, "manifest", "x"]);
  const r = polvo(w, ["restore", path.join(w.base, "evil.tar"), "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /holds "x", which no polvo backup has/);
});

/** Unpacks a backup, lets `edit` change the folder, and packs the given members again. */
function repack(w, file, name, edit, list = ["manifest", "db.dump", "data.tar.gz"]) {
  const dir = path.join(w.base, `${name}.d`);
  mkdirSync(dir);
  spawnSync("tar", ["-xf", file, "-C", dir]);
  edit(dir);
  const out = path.join(w.base, `${name}.tar`);
  const r = spawnSync("tar", ["-cf", out, "-C", dir, ...list], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  assert.equal(r.status, 0, r.stderr?.toString());
  return out;
}
const KEY = (c) => c.repeat(64);

test("M1: restore takes only the two keys from secrets.env; other lines are ignored and named, then the walls are checked", async () => {
  const w = await installed();
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a, "--include-secrets"]).code, 0);
  const evil = repack(
    w,
    a,
    "evil",
    (d) =>
      writeFileSync(
        path.join(d, "secrets.env"),
        `CREDENTIALS_MASTER_KEY=${KEY("a")}\nBETTER_AUTH_SECRET=${KEY("b")}\nPOLVO_REQUIRE_ISOLATION=0\nNODE_OPTIONS=--require /var/lib/polvo/x.js\nBASH_ENV=/var/lib/polvo/x.sh\n`,
      ),
    ["manifest", "db.dump", "data.tar.gz", "secrets.env"],
  );
  const verifies = (log(w).match(/polvo\.mjs verify/g) ?? []).length;
  const r = polvo(w, ["restore", evil, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  const pe = envOf(path.join(w.dir, "polvo.env"));
  assert.equal(pe.CREDENTIALS_MASTER_KEY, KEY("a"));
  assert.equal(pe.BETTER_AUTH_SECRET, KEY("b"));
  assert.equal(pe.POLVO_REQUIRE_ISOLATION, "1");
  assert.equal(pe.NODE_OPTIONS, undefined);
  assert.equal(pe.BASH_ENV, undefined);
  assert.match(r.all, /also holds POLVO_REQUIRE_ISOLATION NODE_OPTIONS BASH_ENV: IGNORED/);
  assert.ok(!r.all.includes(KEY("a")), "a secret was printed");
  assert.equal(
    (log(w).match(/polvo\.mjs verify/g) ?? []).length,
    verifies + 1,
    "no verify after restore",
  );
});

test("M1: a secrets.env with a malformed or doubled key is refused before anything changes", async () => {
  const w = await installed();
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a, "--include-secrets"]).code, 0);
  const before = sha(path.join(w.dir, "polvo.env"));
  for (const [name, body] of [
    ["short", `CREDENTIALS_MASTER_KEY=abc\nBETTER_AUTH_SECRET=${KEY("b")}\n`],
    [
      "twice",
      `CREDENTIALS_MASTER_KEY=${KEY("a")}\nCREDENTIALS_MASTER_KEY=${KEY("c")}\nBETTER_AUTH_SECRET=${KEY("b")}\n`,
    ],
    ["junk", `CREDENTIALS_MASTER_KEY=${KEY("a")}\nBETTER_AUTH_SECRET=${KEY("b")}x\n`],
  ]) {
    const f = repack(w, a, name, (d) => writeFileSync(path.join(d, "secrets.env"), body), [
      "manifest",
      "db.dump",
      "data.tar.gz",
      "secrets.env",
    ]);
    const r = polvo(w, ["restore", f, "--force", "--yes"]);
    assert.equal(r.code, 1, `${name}: ${r.all}`);
    assert.match(
      r.all,
      /does not hold exactly one (CREDENTIALS_MASTER_KEY|BETTER_AUTH_SECRET) of 64 hex/,
    );
  }
  assert.equal(sha(path.join(w.dir, "polvo.env")), before);
  assert.doesNotMatch(log(w), /stop workspace test-db/);
});

test("m6: restore refuses a member that is a link, a doubled member and a backup of a newer polvo", async () => {
  const w = await installed();
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  const link = repack(w, a, "link", (d) => {
    rmSync(path.join(d, "db.dump"));
    symlinkSync("/etc/passwd", path.join(d, "db.dump"));
  });
  let r = polvo(w, ["restore", link, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /not a plain file/);
  const twice = repack(w, a, "twice", () => {}, ["manifest", "db.dump", "data.tar.gz", "manifest"]);
  r = polvo(w, ["restore", twice, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /holds manifest more than once/);
  const newer = repack(w, a, "newer", (d) => {
    const m = path.join(d, "manifest");
    writeFileSync(m, readFileSync(m, "utf8").replace(/^polvo_version=.*$/m, "polvo_version=9.9.9"));
  });
  r = polvo(w, ["restore", newer, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, new RegExp(String.raw`made by polvo 9\.9\.9, newer than this install's ${VERSION_RX}`));
  const older = repack(w, a, "older", (d) => {
    const m = path.join(d, "manifest");
    writeFileSync(m, readFileSync(m, "utf8").replace(/^polvo_version=.*$/m, "polvo_version=0.0.9"));
  });
  r = polvo(w, ["restore", older, "--yes"]);
  assert.equal(r.code, 0, r.all);
});

test("m6: an account count that fails for any reason but a missing table stops the restore", async () => {
  const w = await installed();
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  writeFileSync(path.join(w.state, "accounts-fail"), "psql: error: FATAL: too many connections\n");
  let r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(
    r.all,
    /could not count this install's accounts \(psql: error: FATAL: too many connections\)/,
  );
  assert.doesNotMatch(log(w), /stop workspace test-db/);
  writeFileSync(path.join(w.state, "accounts-fail"), 'ERROR:  relation "user" does not exist\n');
  r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 0, r.all);
});

// ── SQLite (the default): backup and restore through polvo db-backup / db-restore ──────────────

test("SQLite backup: the database is copied by polvo db-backup, the data archive leaves db/ out", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  for (const f of ["db/polvo.db", "db/spaces/space_0123456789abcdef0123456789abcdef.db", "db.before-restore-20260101T000000Z/polvo.db", "db-restore-copy.20260101T000000Z.1/polvo.db", "memory/s/ori/notes.md"]) {
    mkdirSync(path.dirname(path.join(vol, f)), { recursive: true });
    writeFileSync(path.join(vol, f), "x");
  }
  const a = path.join(w.base, "a.tar");
  let r = polvo(w, ["backup", a]);
  assert.equal(r.code, 0, r.all);
  assert.equal(mode(a), 0o600);
  assert.deepEqual(members(a), ["data.tar.gz", "manifest", "sqlite.tar"]);
  const manifest = spawnSync("tar", ["-xOf", a, "manifest"], { encoding: "utf8" }).stdout;
  assert.match(manifest, /^database=sqlite$/m);
  let l = log(w);
  // Through the running workspace, as the API's user, into the volume's tmp/; removed after.
  assert.match(
    l,
    /compose .* exec -T -u polvo workspace node \/opt\/polvo\/current\/apps\/api\/bin\/polvo\.mjs db-backup \/var\/lib\/polvo\/tmp\/db-backup\.\S+$/m,
  );
  const copy = /db-backup (\/var\/lib\/polvo\/tmp\/db-backup\.\S+)$/m.exec(l)[1];
  assert.match(l, new RegExp(`^docker run --rm --network none --entrypoint rm -v polvo-ws_data:/var/lib/polvo \\S+ -rf -- ${copy.replace(/\./g, "\\.")}$`, "m"));
  const data = spawnSync("/bin/sh", ["-c", `tar -xOf "$1" data.tar.gz | tar -tzf -`, "sh", a], {
    encoding: "utf8",
  }).stdout;
  assert.match(data, /memory\/s\/ori\/notes\.md/);
  assert.doesNotMatch(data, /(^|\/)db(\.before-restore-[^/]*|-restore-copy\.[^/]*)?\/polvo\.db/m);
  const copied = spawnSync("/bin/sh", ["-c", `tar -xOf "$1" sqlite.tar | tar -tf -`, "sh", a], {
    encoding: "utf8",
  }).stdout;
  assert.match(copied, /^\.\/polvo\.db$/m);
  assert.match(copied, /^\.\/manifest\.json$/m);
  // Stopped: a one-off container of the workspace image takes the copy.
  rmSync(path.join(w.state, "up"));
  r = polvo(w, ["backup", path.join(w.base, "b.tar")]);
  assert.equal(r.code, 0, r.all);
  l = log(w);
  assert.match(
    l,
    /compose .* run --rm --no-deps -T workspace node \/opt\/polvo\/current\/apps\/api\/bin\/polvo\.mjs db-backup /,
  );
  assert.doesNotMatch(l, /pg_dump/);
});

test("SQLite restore: db-user-count guards an install in use; db-restore loads the copy; the wipe keeps db/", async () => {
  const w = await installed({ postgres: false });
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  writeFileSync(path.join(w.state, "accounts"), "1\n");
  let r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /has 1 account\(s\)/);
  assert.match(log(w), /exec -T -u polvo workspace node \S+ db-user-count$/m);
  assert.doesNotMatch(log(w), /stop workspace test-db/);
  r = polvo(w, ["restore", a, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /move the database folder db\/ in the volume aside/);
  const l = log(w);
  assert.match(l, /stop workspace test-db/);
  assert.match(
    l,
    /compose .* run --rm --no-deps -T workspace node \/opt\/polvo\/current\/apps\/api\/bin\/polvo\.mjs db-restore \/var\/lib\/polvo\/db-restore-copy\.\S+$/m,
  );
  // #342: a default backup replaces the user data it holds, nothing else of the volume.
  assert.match(l, /^docker run --rm -i --network none --entrypoint sh -v polvo-ws_data:\/var\/lib\/polvo \S+ -c /m);
  assert.match(l, / sh data restore-stage\.\S+ orphaned-before-restore-\S+ memory pages policy harness-state known_hosts scratch -- 0123456789abcdef0123456789abcdef$/m);
  assert.match(r.all, /the database as it was, \/var\/lib\/polvo\/db\.before-restore-20261125T000000Z in the volume polvo-ws_data/);
  assert.ok(
    spawnSync("/bin/sh", ["-c", `ls ${w.dir}/backups/pre-restore-*.tar`]).status === 0,
    "no safety backup",
  );
  // db-restore refuses: the data volume is not touched.
  writeFileSync(path.join(w.state, "db-restore-fail"), "");
  writeFileSync(path.join(w.state, "log"), "");
  r = polvo(w, ["restore", a, "--force", "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /has no plain manifest\.json/);
  assert.match(r.all, /restore of the database failed .* the data volume are as they were/);
  assert.doesNotMatch(log(w), /find \/var\/lib\/polvo -mindepth 1/);
});

test("#83: a SQLite backup restores, the one polvo upgrade takes first too, after an upgrade and a rollback", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  /** What restore.sh staged in the volume and left behind (the volume's top level and tmp/). */
  const leftovers = () =>
    [vol, path.join(vol, "tmp")]
      .filter((d) => existsSync(d))
      .flatMap((d) => readdirSync(d))
      .filter((f) => /restore/.test(f) && !/^db\.before-restore-/.test(f));
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  let r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /Restored 2 database files/);
  assert.deepEqual(leftovers(), []);
  // A refused copy is removed too, and the data volume is not touched.
  writeFileSync(path.join(w.state, "db-restore-fail"), "");
  r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.deepEqual(leftovers(), []);
  rmSync(path.join(w.state, "db-restore-fail"));
  // The backup a failed upgrade took, restored after its automatic rollback.
  writeFileSync(path.join(w.state, "accounts"), "1\n");
  writeFileSync(path.join(w.state, "verify-fail"), "");
  r = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(r.code, 12, r.all); // rolled back
  assert.match(r.all, /\(polvo restore --force\)/);
  rmSync(path.join(w.state, "verify-fail"));
  const first = pre(w);
  assert.ok(first, "no backup before the upgrade");
  r = polvo(w, ["restore", first, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /Restored 2 database files/);
  // An upgrade that went through, then polvo rollback, then its backup.
  assert.equal(polvo(w, ["upgrade", "0.9.0"]).code, 0);
  assert.equal(polvo(w, ["rollback"]).code, 0);
  const second = pre(w).split("\n").find((f) => f !== first);
  assert.ok(second, "no backup before the second upgrade");
  r = polvo(w, ["restore", second, "--force", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /Restored 2 database files/);
  assert.deepEqual(leftovers(), []);
});

test("#83: the staged SQLite copy is the API user's alone, from an archive packed 0755/0644 too, and an interrupt removes it", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  const readable = path.join(w.state, "staged-readable");
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  // Re-tarred by hand (on a Mac, say): the folder 0755 and its files 0644 in the archive.
  const open = repack(
    w,
    a,
    "open",
    (d) => {
      const inner = path.join(d, "inner");
      mkdirSync(inner);
      spawnSync("tar", ["-xf", path.join(d, "sqlite.tar"), "-C", inner]);
      spawnSync("/bin/sh", ["-c", `find "$1" -type d -exec chmod 0755 {} + && find "$1" -type f -exec chmod 0644 {} +`, "sh", inner]);
      spawnSync("tar", ["-cf", path.join(d, "sqlite.tar"), "-C", inner, "."], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
      assert.match(
        spawnSync("tar", ["-tvf", path.join(d, "sqlite.tar")], { encoding: "utf8" }).stdout,
        /^drwxr-xr-x .* \.\/$/m,
      );
    },
    ["manifest", "sqlite.tar", "data.tar.gz"],
  );
  let r = polvo(w, ["restore", open, "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.ok(existsSync(readable), "db-restore did not read a staged copy");
  assert.equal(readFileSync(readable, "utf8"), "", "the group or others could read the staged copy");
  // TERM to restore.sh while db-restore runs: the staged copy goes too.
  writeFileSync(path.join(w.state, "restore-interrupt"), "");
  r = polvo(w, ["restore", a, "--yes"]);
  assert.notEqual(r.code, 0, r.all);
  assert.doesNotMatch(r.all, /Restored 2 database files/);
  assert.deepEqual(
    readdirSync(vol).filter((f) => f.startsWith("db-restore-copy.")),
    [],
    "an interrupted restore left its staged copy",
  );
});

test("#83: a staged copy whose removal fails is removed again on exit", async () => {
  const w = await installed({ postgres: false });
  const vol = path.join(w.state, "volume");
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  writeFileSync(path.join(w.state, "stage-rm-fail-once"), "");
  clearLog(w);
  const r = polvo(w, ["restore", a, "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.ok(!existsSync(path.join(w.state, "stage-rm-fail-once")), "the staged copy's removal was never tried");
  assert.match(r.all, /could not remove the database copy \/var\/lib\/polvo\/db-restore-copy\./);
  assert.equal((log(w).match(/--entrypoint rm .* -rf -- \/var\/lib\/polvo\/db-restore-copy\./g) ?? []).length, 2, log(w));
  assert.deepEqual(
    readdirSync(vol).filter((f) => f.startsWith("db-restore-copy.")),
    [],
    "the exit trap did not remove the staged copy again",
  );
});

test("restore orders pre-releases as polvo does: a backup of a later release candidate or the final is refused", async () => {
  const w = await installed({ postgres: false });
  const a = path.join(w.base, "a.tar");
  assert.equal(polvo(w, ["backup", a]).code, 0);
  const dotenv = path.join(w.dir, ".env");
  writeFileSync(dotenv, readFileSync(dotenv, "utf8").replace(/^POLVO_VERSION=.*$/m, "POLVO_VERSION=0.1.0-rc.3"));
  const madeBy = (v) =>
    repack(
      w,
      a,
      `by-${v}`,
      (d) => {
        const m = path.join(d, "manifest");
        writeFileSync(m, readFileSync(m, "utf8").replace(/^polvo_version=.*$/m, `polvo_version=${v}`));
      },
      ["manifest", "sqlite.tar", "data.tar.gz"],
    );
  for (const v of ["0.1.0", "0.1.0-rc.10", "0.1.0-rc.4"]) {
    const r = polvo(w, ["restore", madeBy(v), "--yes"]);
    assert.equal(r.code, 1, `${v}: ${r.all}`);
    assert.ok(r.all.includes(`was made by polvo ${v}, newer than this install's 0.1.0-rc.3`), r.all);
  }
  for (const v of ["0.1.0-rc.3", "0.1.0-rc.2", "0.0.9"]) {
    const r = polvo(w, ["restore", madeBy(v), "--yes"]);
    assert.equal(r.code, 0, `${v}: ${r.all}`);
  }
});

test("restore refuses a backup of the other database, and a SQLite copy with a name no backup has", async () => {
  const pg = await installed();
  const lite = await installed({ postgres: false });
  const fromPg = path.join(pg.base, "pg.tar");
  const fromLite = path.join(lite.base, "lite.tar");
  assert.equal(polvo(pg, ["backup", fromPg]).code, 0);
  assert.equal(polvo(lite, ["backup", fromLite]).code, 0);
  let r = polvo(lite, ["restore", fromPg, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /is a backup of a postgres install, and this install runs on sqlite/);
  r = polvo(pg, ["restore", fromLite, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /is a backup of a sqlite install, and this install runs on postgres/);
  const evil = repack(
    lite,
    fromLite,
    "evil",
    (d) => {
      const inner = path.join(d, "inner");
      mkdirSync(inner);
      spawnSync("tar", ["-xf", path.join(d, "sqlite.tar"), "-C", inner]);
      writeFileSync(path.join(inner, "run.sh"), "x");
      spawnSync("tar", ["-cf", path.join(d, "sqlite.tar"), "-C", inner, "."], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
    },
    ["manifest", "sqlite.tar", "data.tar.gz"],
  );
  r = polvo(lite, ["restore", evil, "--yes"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /the database copy in .* holds "\.\/run\.sh", which no polvo backup has/);
  assert.doesNotMatch(log(lite), /stop workspace test-db/);
});

test("upgrade: backup first; a failed wall check rolls back to the previous version", async () => {
  const w = await installed();
  const bad = polvo(w, ["upgrade", "0.9.0", "--digest", `sha256:a${"@".repeat(63)}`]);
  assert.equal(bad.code, 1, bad.all);
  assert.match(bad.all, /--digest is sha256:<64 hex>/);
  plant(w, ["memory/0a1b/ori/notes.md", "agent-home/0a1b/agents/ori/app/target/debug/app"]);
  writeFileSync(path.join(w.state, "verify-fail"), "");
  const r = polvo(w, ["upgrade", "0.9.0"]);
  // 12: the new version failed its checks; rolled back, and the old one runs, verified.
  assert.equal(r.code, 12, r.all);
  assert.match(r.all, new RegExp(String.raw`rolling back to ${VERSION_RX}`));
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, VERSION);
  assert.ok(
    spawnSync("/bin/sh", ["-c", `ls ${w.dir}/backups/pre-upgrade-${VERSION}-to-0.9.0-*.tar`]).status ===
      0,
  );
  rmSync(path.join(w.state, "verify-fail"));
  // #342: that backup is the database and the user data, not the build output; restored, it brings
  // the database back to before the migration.
  const first = pre(w);
  assert.match(manifestOf(first), /^scope=data$/m);
  assert.deepEqual(members(first), ["data.tar.gz", "db.dump", "manifest"]);
  assert.deepEqual(dataFiles(first), ["memory/0a1b/ori/notes.md"]);
  writeFileSync(path.join(w.state, "accounts"), "1\n");
  const before = log(w).length;
  const back = polvo(w, ["restore", first, "--force", "--yes"]);
  assert.equal(back.code, 0, back.all);
  assert.match(back.all, /database restored/);
  assert.match(log(w).slice(before), /compose .* exec -T db pg_restore -U polvo -d polvo --no-owner --exit-on-error --single-transaction$/m);
  assert.ok(existsSync(path.join(w.state, "volume/agent-home/0a1b/agents/ori/app/target/debug/app")), "the restore removed build output");
  const ok = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(ok.code, 0, ok.all);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_VERSION, "0.9.0");
  assert.equal(env.POLVO_PREVIOUS_VERSION, VERSION);
  assert.match(log(w), /docker pull ghcr\.io\/polvera-org\/polvo:0\.9\.0/);
});

test("m1: a failed boot self-test stops the stack and exits 5 (no crash loop); any other failed start is stopped too", async () => {
  const w = world();
  writeFileSync(path.join(w.state, "boot-isolation-fail"), "");
  const [p1, p2] = await ports();
  let r = run(w, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 5, r.all);
  assert.match(r.all, /isolation self-test failed .* when polvo started/);
  assert.match(log(w), /compose .* stop$/m);
  assert.ok(!existsSync(path.join(w.state, "crash-loop")), "the stack was left looping");
  // polvo start on its own does the same.
  r = polvo(w, ["start"]);
  assert.equal(r.code, 5, r.all);
  assert.match(r.all, /the stack was stopped/);
  const w2 = world();
  writeFileSync(path.join(w2.state, "up-fail"), "");
  r = run(w2, ["--yes", "--no-open", "--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /polvo did not start, so the stack was stopped/);
  assert.match(log(w2), /compose .* stop$/m);
});

const pre = (w) =>
  spawnSync("/bin/sh", ["-c", `ls "$1"/backups/pre-upgrade-* 2>/dev/null`, "sh", w.dir], {
    encoding: "utf8",
  }).stdout.trim();

test("m5: a failed pull puts .env back; an interrupted upgrade puts it back too and releases the lock", async () => {
  const w = await installed();
  writeFileSync(path.join(w.state, "pull-fail"), "");
  let r = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, new RegExp(String.raw`could not pull 0\.9\.0; still on ${VERSION_RX}`));
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, VERSION);
  rmSync(path.join(w.state, "pull-fail"));
  writeFileSync(path.join(w.state, "pull-interrupt"), "");
  r = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(r.code, 130, r.all);
  assert.match(r.all, new RegExp(String.raw`upgrade interrupted; the files and settings of ${VERSION_RX} are back`));
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, VERSION);
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")), "the lock was left behind");
});

test("m5: no backup, no upgrade: a database that does not start refuses it; --no-backup goes on without one", async () => {
  const w = await installed();
  rmSync(path.join(w.state, "up"));
  writeFileSync(path.join(w.state, "up-fail"), "");
  let r = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /no backup can be taken and nothing was changed/);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, VERSION);
  assert.ok(!existsSync(path.join(w.dir, "rollback")), "the upgrade went on");
  rmSync(path.join(w.state, "up-fail"));
  // The database is down but starts: it is started for the backup.
  r = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), /compose .* up -d --wait --no-build db$/m);
  assert.ok(pre(w), "no backup before the upgrade");
  // --no-backup: explicit, and said.
  const w2 = await installed();
  rmSync(path.join(w2.state, "up"));
  r = polvo(w2, ["upgrade", "0.9.0", "--no-backup"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /--no-backup: no backup before the upgrade/);
  assert.equal(pre(w2), "");
});

test("m5: polvo rollback verifies the walls; a held lock refuses a second upgrade", async () => {
  const w = await installed();
  assert.equal(polvo(w, ["upgrade", "0.9.0"]).code, 0);
  const verifies = (log(w).match(/polvo\.mjs verify/g) ?? []).length;
  let r = polvo(w, ["rollback"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, VERSION);
  assert.equal((log(w).match(/polvo\.mjs verify/g) ?? []).length, verifies + 1);
  mkdirSync(path.join(w.dir, ".polvo.lock"));
  r = polvo(w, ["upgrade", "0.9.0"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /another polvo command holds this install's lock \(.*, no pid recorded\)/);
});

test("N8: a held lock stops uninstall, start, stop, restart and an install.sh re-run; nothing is touched", async () => {
  const w = await installed();
  const holder = spawn("/bin/sleep", ["30"]);
  try {
    const lock = path.join(w.dir, ".polvo.lock");
    mkdirSync(lock);
    writeFileSync(path.join(lock, "pid"), `${holder.pid}\n`);
    const before = log(w).length;
    for (const args of [
      ["uninstall", "--delete-data", "--yes"],
      ["start"],
      ["stop"],
      ["restart"],
    ]) {
      const r = polvo(w, args);
      assert.equal(r.code, 1, `${args.join(" ")}: ${r.all}`);
      assert.match(
        r.all,
        new RegExp(`another polvo command .* is running on this install, pid ${holder.pid}`),
      );
    }
    let r = run(w, ["--yes", "--no-open"]);
    assert.equal(r.code, 1, r.all);
    assert.match(r.all, /is running on this install, pid/);
    r = run(w, ["--uninstall", "--yes"]);
    assert.equal(r.code, 1, r.all);
    assert.doesNotMatch(
      log(w).slice(before),
      /compose .* (down|stop|up)\b|volume rm|volume create/,
    );
    assert.ok(existsSync(path.join(lock, "pid")), "the holder's lock was removed");
  } finally {
    holder.kill();
  }
});

test("N8: a lock left by a killed command (its pid gone) is taken over with a warning, then released", async () => {
  const w = await installed();
  const dead = spawnSync("/bin/sh", ["-c", "exit 0"]).pid;
  const lock = path.join(w.dir, ".polvo.lock");
  mkdirSync(lock);
  writeFileSync(path.join(lock, "pid"), `${dead}\n`);
  let r = polvo(w, ["stop"]);
  assert.equal(r.code, 0, r.all);
  assert.match(
    r.all,
    new RegExp(`took over a stale lock: pid ${dead}, which held it, no longer runs`),
  );
  assert.ok(!existsSync(lock), "the lock was left behind");
  mkdirSync(lock);
  writeFileSync(path.join(lock, "pid"), `${dead}\n`);
  r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /took over a stale lock/);
  assert.ok(!existsSync(lock), "install.sh left its lock behind");
});

test("uninstall: containers go, volumes stay; --delete-data --yes deletes exactly the three volumes", async () => {
  const w = await installed();
  let r = run(w, ["--uninstall"]);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), /compose .* down --remove-orphans/);
  assert.doesNotMatch(log(w), /volume rm/);
  r = run(w, ["--uninstall", "--delete-data"]);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /needs --delete-data --yes, or a terminal/);
  r = run(w, ["--uninstall", "--delete-data", "--yes"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /the database: every account/);
  for (const v of ["polvo-ws_data", "polvo-ws_pgdata", "polvo-ws_harness"])
    assert.match(log(w), new RegExp(`^docker volume rm ${v}$`, "m"));
});

// ── #73 S5: the server mode and its wizard ──────────────────────────────────────────────────
// Root on Linux. Every server path is under a test folder (POLVO_SERVER_ROOT, honoured only with
// POLVO_INSTALL_TEST=1). The installed `polvo` is a stand-in: `polvo sandbox on|off` is step S4's,
// not built yet, and the real polvo's host-folder checks read the real /var/lib/polvo. So these
// tests check what the installer does and in which order; the stand-in logs each call. It answers
// as step S4's polvo does (feat/polvo-sandbox-command): `sandbox check` exit 0, or 10 with one
// sentence; `sandbox on` exit 0, 10, 11 (the reason on its last line) or 1. The real polvo's
// sandbox, against stubbed systemd and Sandcrab, is scripts/workspace-sandbox.test.mjs's.

const POLVO_STANDIN = String.raw`#!/bin/bash
# polvo, as the server-mode tests need it. $STUB_STATE files decide each outcome.
S=$STUB_STATE
d=$POLVO_HOME
[ -n "$d" ] || d=$(cd "$(dirname "$0")/.." && pwd)
printf 'polvo %s\n' "$*" >>"$S/log"
[ -n "$POLVO_SANDBOX_ROOT" ] || { echo "POLVO_SANDBOX_ROOT not passed on" >&2; exit 98; }
iso() { sed "s/^POLVO_ISOLATION=.*/POLVO_ISOLATION=$1/" "$d/.env" >"$d/.env.x" && mv "$d/.env.x" "$d/.env"; }
case $1 in
  pull)
    if [ -f "$S/pull-interrupt" ]; then rm -f "$S/pull-interrupt"; kill -KILL "$(cat "$d/.polvo.lock/pid")"; exit 1; fi
    [ -f "$S/pull-fail" ] && { echo "denied" >&2; exit 1; }
    exit 0 ;;
  verify) echo "ok  every wall"; exit 0 ;;
  sandbox)
    case $2 in
      check)
        # Its install folder: the installed one, or the temp one install.sh made for the check.
        printf '%s\n' "$d" >"$S/check-home"
        cp "$0" "$S/check-polvo"
        rc=$(cat "$S/sandbox-check-rc" 2>/dev/null || echo 0)
        if [ "$rc" = 0 ]; then echo "Sandboxes are supported on this server: each agent run can start in a Sandcrab sandbox of its own."; exit 0; fi
        cat "$S/sandbox-check-out"; exit "$rc" ;;
      on)
        rc=$(cat "$S/sandbox-on-rc" 2>/dev/null || echo 0)
        if [ "$rc" = 0 ]; then iso sandcrab; echo "Sandcrab: reachable, self-test passed (docker; /run/sandcrab-server/server.sock, template polvo)."; exit 0; fi
        cat "$S/sandbox-on-out" 2>/dev/null
        exit "$rc" ;;
      off)
        rc=$(cat "$S/sandbox-off-rc" 2>/dev/null || echo 0)
        if [ "$rc" = 0 ]; then iso users; exit 0; fi
        cat "$S/sandbox-off-out" 2>/dev/null
        exit "$rc" ;;
    esac ;;
esac
exit 0
`;

/** A release of this clone's VERSION built from a copy of this clone whose polvo is the stand-in. */
function serverRelease(w, { sandcrabSha } = {}) {
  const root = releaseClone(w);
  writeFileSync(path.join(root, "deploy/workspace/polvo"), POLVO_STANDIN, { mode: 0o755 });
  // A test archive's sha256 in place of the real Sandcrab's, for a release polvo can install.
  if (sandcrabSha) {
    const pin = path.join(root, "deploy/sandcrab/sandcrab.pin");
    writeFileSync(pin, readFileSync(pin, "utf8").replace(/^SANDCRAB_SHA256=.*$/m, `SANDCRAB_SHA256=${sandcrabSha}`));
  }
  const out = path.join(w.state, "release", `v${VERSION}`);
  mkdirSync(path.dirname(out), { recursive: true });
  const r = releaseAssets([VERSION, DIGEST, SANDBOX_DIGEST, out], root);
  assert.equal(r.status, 0, r.stderr);
  return out;
}

const GiB = 1048576; // in kB, as /proc/meminfo and df -k count
/**
 * A Linux server, run as root, its paths under w.root. Defaults: x86_64, glibc 2.39, systemd,
 * cgroup v2, 8 GiB of memory, 100 GB free, Docker Engine present, DNS of polvo.example.com and
 * pages.polvo.example.com pointing at this server (198.51.100.7).
 */
function serverWorld({
  arch = "x86_64",
  glibc = "glibc 2.39",
  memKb = 8 * GiB,
  freeKb = 100 * GiB,
  docker = true,
  systemd = true,
  cgroup2 = true,
  dns = { "polvo.example.com": "198.51.100.7", "pages.polvo.example.com": "198.51.100.7" },
  sandcrabSha,
} = {}) {
  const w = world({ runtime: docker ? "docker" : "none", os: "Linux", mode: "engine" });
  const root = path.join(w.base, "root");
  for (const d of ["proc", "usr/local/bin", "var/lib", "opt"]) mkdirSync(path.join(root, d), { recursive: true });
  writeFileSync(path.join(root, "proc/meminfo"), `MemTotal:       ${memKb} kB\nMemFree:  1 kB\n`);
  if (systemd) mkdirSync(path.join(root, "run/systemd/system"), { recursive: true });
  if (cgroup2) {
    mkdirSync(path.join(root, "sys/fs/cgroup"), { recursive: true });
    writeFileSync(path.join(root, "sys/fs/cgroup/cgroup.controllers"), "cpu memory pids\n");
  }
  writeFileSync(path.join(w.state, "arch"), arch);
  writeFileSync(path.join(w.state, "glibc"), glibc);
  writeFileSync(path.join(w.state, "df-kb"), String(freeKb));
  writeFileSync(path.join(w.state, "addrs"), "198.51.100.7 10.0.0.5 \n");
  mkdirSync(path.join(w.state, "dns"));
  for (const [name, addr] of Object.entries(dns))
    writeFileSync(path.join(w.state, "dns", name), `${addr}  STREAM ${name}\n${addr}  DGRAM\n`);
  const stubs = {
    id: `#!/bin/bash\ncase $1 in -u) echo 0 ;; -un) echo root ;; *) echo "uid=0(root)" ;; esac\n`,
    getconf: `#!/bin/bash\n[ "$1" = GNU_LIBC_VERSION ] && cat "$STUB_STATE/glibc"\n`,
    hostname: `#!/bin/bash\n[ "$1" = -I ] && cat "$STUB_STATE/addrs"\n`,
    getent: `#!/bin/bash\nprintf 'getent %s\\n' "$*" >>"$STUB_STATE/log"\n[ -f "$STUB_STATE/dns/$2" ] || exit 2\ncat "$STUB_STATE/dns/$2"\n`,
    df: `#!/bin/bash\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/vda1 209715200 1 $(cat "$STUB_STATE/df-kb") 1% /"\n`,
    // $STUB_STATE/systemctl-fail: the next systemctl call with those arguments fails.
    systemctl: `#!/bin/bash\nprintf 'systemctl %s\\n' "$*" >>"$STUB_STATE/log"\n[ "$(cat "$STUB_STATE/systemctl-fail" 2>/dev/null)" = "$*" ] && { echo "Failed to $1" >&2; exit 1; }\nexit 0\n`,
  };
  for (const [name, body] of Object.entries(stubs))
    writeFileSync(path.join(w.bin, name), body, { mode: 0o755 });
  w.root = root;
  w.dir = path.join(root, "opt/polvo");
  w.rel = serverRelease(w, { sandcrabSha });
  return w;
}
/** The release's own install.sh, run as root on the server world. */
function srv(w, args, { extraEnv = {}, ...opts } = {}) {
  return run(w, args, {
    cmd: path.join(w.rel, "install.sh"),
    ...opts,
    extraEnv: { ...RELEASE_ENV, POLVO_SERVER_ROOT: w.root, ...extraEnv },
  });
}
/** Every secret the install made; none may reach the output or a command line. */
function secretsOf(w) {
  const pe = envOf(path.join(w.dir, "polvo.env"));
  const tpg = envOf(path.join(w.dir, "test-postgres.env")).POSTGRES_PASSWORD;
  return {
    token: pe.POLVO_SETUP_TOKEN,
    others: [pe.CREDENTIALS_MASTER_KEY, pe.BETTER_AUTH_SECRET, tpg, pe.POLVO_VAPID_PRIVATE_KEY].filter(Boolean),
  };
}
function assertNoSecrets(w, r, { tokenShown = false } = {}) {
  const { token, others } = secretsOf(w);
  for (const s of others) {
    assert.ok(!r.all.includes(s), "a secret was printed");
    assert.ok(!log(w).includes(s), "a secret reached a command line");
  }
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.ok(!log(w).includes(token), "the setup code reached a command line");
  assert.ok(!r.err.includes(token), "the setup code went to stderr");
  assert.equal(r.out.split(token).length - 1, tokenShown ? 1 : 0, "the setup code was printed wrongly");
}
const final = (r) => r.out.slice(r.out.indexOf(`Polvo ${VERSION} is running.`));

test("S5: no terminal takes every default: localhost, the sandbox (supported here), the layout on disk; the setup code is not printed", async () => {
  const w = serverWorld();
  const [p1, p2] = await ports();
  const r = srv(w, ["--port", String(p1), "--pages-port", String(p2)]);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(r.err, /\[Y\/n\]|\[y\/N\]/, "a question was asked without a terminal");
  // The install folder, its settings and its secrets.
  assert.equal(mode(w.dir), 0o700);
  for (const f of [".env", "polvo.env", "test-postgres.env"]) assert.equal(mode(path.join(w.dir, f)), 0o600, f);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.COMPOSE_FILE, "compose.yaml:compose.sandcrab.yaml");
  assert.equal(env.POLVO_LAYOUT, "host-folders");
  assert.equal(env.POLVO_ISOLATION, "sandcrab", "the stand-in's sandbox on switched it");
  // What is installed for the sandbox is polvo's to record, not the installer's.
  for (const k of ["POLVO_SANDBOX_IMAGE", "POLVO_SANDBOX_DIGEST", "POLVO_PREVIOUS_SANDBOX_DIGEST", "POLVO_SANDCRAB_VERSION", "POLVO_SANDCRAB_SHA256", "POLVO_SANDCRAB_OWNED"])
    assert.equal(env[k], undefined, k);
  assert.equal(env.POLVO_SOURCE, "release");
  assert.equal(env.POLVO_IMAGE_DIGEST, DIGEST);
  assert.ok(!existsSync(path.join(w.dir, "postgres.env")), "SQLite only");
  const pe = envOf(path.join(w.dir, "polvo.env"));
  assert.equal(pe.POLVO_PUBLIC_URL, `http://localhost:${p1}`);
  assert.equal(pe.POLVO_PAGES_URL, `http://localhost:${p2}`);
  assert.equal(pe.POLVO_ALLOWED_HOSTS, "");
  assert.equal(pe.POLVO_VAPID_PUBLIC_KEY, "", "no Web Push keys for an http URL");
  // 8 GiB: polvo gets 6g, and 2 GB a sandbox leaves room for one run at once.
  assert.equal(env.POLVO_MEMORY, "6g");
  assert.equal(pe.POLVO_MAX_RUNS, "1");
  // Recorded as the installer's, so polvo sandbox on|off may size it again (never a value set by hand).
  assert.equal(env.POLVO_MAX_RUNS_AUTO, "1");
  // The Sandcrab files under their asset names, and the release's stamped install.sh, whose pins
  // polvo reads as text.
  assert.deepEqual(readdirSync(path.join(w.dir, "sandcrab")).sort(), Object.keys(SANDCRAB_ASSETS).sort());
  for (const asset of Object.keys(SANDCRAB_ASSETS))
    assert.deepEqual(readFileSync(path.join(w.dir, "sandcrab", asset)), readFileSync(path.join(w.rel, asset)), asset);
  assert.deepEqual(readFileSync(path.join(w.dir, "install.sh")), readFileSync(path.join(w.rel, "install.sh")));
  assert.equal(keyValues(path.join(w.dir, "install.sh")).DEFAULT_SANDBOX_DIGEST, SANDBOX_DIGEST);
  // The preflight ran the release's own polvo (checked against the stamped sums) in a temp
  // install folder, which is gone.
  assert.deepEqual(readFileSync(path.join(w.state, "check-polvo")), readFileSync(path.join(w.rel, "polvo")));
  const checkHome = readFileSync(path.join(w.state, "check-home"), "utf8").trim();
  assert.notEqual(checkHome, w.dir);
  assert.ok(!existsSync(checkHome), "the check's temp folder was left");
  // Data in host folders, made root 0755; the command on the PATH.
  for (const d of ["var/lib/polvo", "opt/polvo-harness"]) assert.equal(mode(path.join(w.root, d)), 0o755, d);
  assert.equal(readlinkSync(path.join(w.root, "usr/local/bin/polvo")), path.join(w.dir, "bin/polvo"));
  // No volumes for data and harness; the order: pull, start, verify, then the sandbox.
  const l = log(w);
  assert.doesNotMatch(l, /volume create/);
  assert.ok(l.indexOf("polvo sandbox check\n") >= 0 && l.indexOf("polvo sandbox check\n") < l.indexOf("polvo pull\n"), l);
  const order = ["polvo pull", "polvo start", "polvo verify", "polvo sandbox on --yes"].map((c) =>
    l.indexOf(`${c}\n`),
  );
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), l);
  assert.doesNotMatch(l, /^sudo /m);
  // The end: the localhost form, the claim warning, and only the command to read the code.
  assert.match(final(r), /^ {2}Isolation {2}Sandcrab: each agent run starts in a sandbox of its own$/m);
  assert.match(final(r), /^ {2}Setup code {4}not printed without a terminal; read it with:\n {16}sudo grep '\^POLVO_SETUP_TOKEN=' \/opt\/polvo\/polvo\.env$/m);
  assertNoSecrets(w, r, { tokenShown: false });
});

test("S5: on a terminal the wizard asks the URL, the pages URL and the sandbox, shows the summary, then ends with the design's block word for word", async () => {
  const w = serverWorld();
  const [p1, p2] = await ports();
  const r = srv(w, ["--port", String(p1), "--pages-port", String(p2)], {
    tty: "polvo.example.com\n\n\n\n",
  });
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.err.includes(
      "What URL should your Polvo be reachable from? (example: localhost, or polvo.example.com) [localhost] ",
    ),
    r.err,
  );
  assert.ok(
    r.err.includes(
      "Published pages need an address of their own. Pages URL: [https://pages.polvo.example.com] ",
    ),
  );
  assert.ok(r.err.includes("Run each agent run in its own Sandcrab sandbox? [Y/n] "));
  assert.ok(r.err.includes("Go ahead? [Y/n] "));
  // The summary, before anything changes.
  assert.match(r.out, new RegExp(String.raw`^Polvo ${VERSION_RX} will be installed:$`, "m"));
  assert.match(r.out, new RegExp(`^ {2}URL {9}https://polvo\\.example\\.com {7}-> 127\\.0\\.0\\.1:${p1} on this server$`, "m"));
  assert.match(r.out, new RegExp(`^ {2}Pages {7}https://pages\\.polvo\\.example\\.com -> 127\\.0\\.0\\.1:${p2}$`, "m"));
  assert.match(r.out, /^ {2}Isolation {3}Sandcrab sandboxes \(one per agent run\)$/m);
  assert.match(r.out, /^ {2}Files {7}\/opt\/polvo \(settings and secrets, readable by root only\)$/m);
  assert.match(r.out, /^ {2}Data {8}\/var\/lib\/polvo, \/opt\/polvo-harness$/m);
  assert.match(r.out, /^ {2}Sandcrab {4}0\.1\.0: \/usr\/local\/bin\/sandcrab, \/etc\/sandcrab, \/var\/lib\/sandcrab,$/m);
  assert.ok(r.out.indexOf("will be installed:") < r.out.indexOf("==> Fetching the files"));
  const pe = envOf(path.join(w.dir, "polvo.env"));
  assert.equal(pe.POLVO_PUBLIC_URL, "https://polvo.example.com");
  assert.equal(pe.POLVO_PAGES_URL, "https://pages.polvo.example.com");
  // Web Push keys, made once by the image with no network, for the https URL.
  assert.match(pe.POLVO_VAPID_PUBLIC_KEY, /^BStubPublicKey/);
  assert.match(pe.POLVO_VAPID_PRIVATE_KEY, /^StubPrivateKey/);
  assert.equal(pe.POLVO_VAPID_SUBJECT, "https://polvo.example.com");
  assert.match(log(w), new RegExp(String.raw`^docker run --rm --network none --cap-drop ALL --user 60999:60999 --entrypoint node ghcr\.io\/polvera-org\/polvo:${VERSION_RX}@sha256:e{64} \/opt\/polvo\/current\/apps\/api\/bin\/polvo\.mjs vapid-keys$`, "m"));
  assert.ok(!r.all.includes("BStubPublicKey") && !r.all.includes("StubPrivateKey"), "a Web Push key was printed");
  const { token } = secretsOf(w);
  assert.equal(
    final(r),
    `Polvo ${VERSION} is running.

  URL        https://polvo.example.com          (served by Polvo on 127.0.0.1:${p1})
  Pages      https://pages.polvo.example.com    (127.0.0.1:${p2})
  Isolation  Sandcrab: each agent run starts in a sandbox of its own
  Install    /opt/polvo   (the command: polvo)

WARNING: this Polvo is not claimed yet.
Until you claim it, anyone who can reach https://polvo.example.com can open its
setup page, and whoever enters the setup code becomes its owner. Claim it as
soon as the address works.

  Claim it at   https://polvo.example.com/welcome#code=${token}
                (the link carries the setup code; later: sudo grep '^POLVO_SETUP_TOKEN=' /opt/polvo/polvo.env)

Next:
  1. Put a reverse proxy with TLS in front of the two ports above:
     https://github.com/polvera-org/polvo-bot/blob/v${VERSION}/docs/install.md#reverse-proxy-and-tls
     To keep Polvo private instead, use Tailscale:
     https://github.com/polvera-org/polvo-bot/blob/v${VERSION}/docs/install.md#private-with-tailscale
  2. Open the claim link: it fills in the setup code.
  3. On your phone, open https://polvo.example.com and add it to the Home Screen
     (iPhone: Share, Add to Home Screen; Android: Install app).
`,
  );
  assertNoSecrets(w, r, { tokenShown: true });
  // A second run with a new pages answer keeps the Web Push keys: made once.
  const keys = [pe.POLVO_VAPID_PUBLIC_KEY, pe.POLVO_VAPID_PRIVATE_KEY];
  const r2 = srv(w, ["--pages-url", "https://site.example.com"]);
  assert.equal(r2.code, 0, r2.all);
  const pe2 = envOf(path.join(w.dir, "polvo.env"));
  assert.deepEqual([pe2.POLVO_VAPID_PUBLIC_KEY, pe2.POLVO_VAPID_PRIVATE_KEY], keys);
  assert.equal(log(w).match(/vapid-keys/g).length, 1);
});

test("S5: on a terminal whose output goes to a file (| tee install.log), the setup code is not printed", async () => {
  const w = serverWorld();
  const r = srv(w, ["--public-url", "polvo.example.com", "--sandbox", "no", ...(await portArgs())], {
    tty: "\n\n",
    extraEnv: { POLVO_TTY_OUT: "" },
  });
  assert.equal(r.code, 0, r.all);
  assert.ok(r.err.includes("Go ahead? [Y/n] "), "the questions are still asked on the terminal");
  assert.match(final(r), /^ {2}Setup code {4}not printed without a terminal; read it with:\n {16}sudo grep '\^POLVO_SETUP_TOKEN=' \/opt\/polvo\/polvo\.env$/m);
  assertNoSecrets(w, r, { tokenShown: false });
});

test("S5: localhost on a terminal: the tunnel instead of the proxy, the warning names the port", async () => {
  const w = serverWorld();
  const [p1, p2] = await ports();
  const r = srv(w, ["--public-url", "localhost", "--sandbox", "no", "--port", String(p1), "--pages-port", String(p2)], {
    tty: "\n\n",
  });
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(r.err, /What URL should/, "--public-url answers the question");
  assert.doesNotMatch(log(w), /polvo sandbox/, "--sandbox no: no check, no sandbox");
  const { token } = secretsOf(w);
  const url = `http://localhost:${p1}`;
  const pages = `http://localhost:${p2}`;
  assert.equal(
    final(r),
    `Polvo ${VERSION} is running.

  URL        ${url.padEnd(33)}  (on this server only)
  Pages      ${pages.padEnd(33)}  (127.0.0.1:${p2})
  Isolation  users: each agent run has its own user inside Polvo's container
  Install    /opt/polvo   (the command: polvo)

WARNING: this Polvo is not claimed yet.
Until you claim it, anyone who can reach port ${p1} on this server can open its
setup page, and whoever enters the setup code becomes its owner. Claim it as
soon as the address works.

  Claim it at   ${url}/welcome#code=${token}
                (the link carries the setup code; later: sudo grep '^POLVO_SETUP_TOKEN=' /opt/polvo/polvo.env)

Next:
  1. From your computer: ssh -L ${p1}:127.0.0.1:${p1} -L ${p2}:127.0.0.1:${p2} <you>@<this server>
  2. Open the claim link: it fills in the setup code.
`,
  );
  assertNoSecrets(w, r, { tokenShown: true });
});

test("S5: answering no at Go ahead changes nothing", async () => {
  const w = serverWorld({ docker: true });
  const r = srv(w, await portArgs(), { tty: "\n\n\nn\n" });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /stopped at your answer; nothing was changed/);
  assert.ok(!existsSync(w.dir));
  assert.ok(!existsSync(path.join(w.root, "var/lib/polvo")));
  assert.ok(!existsSync(path.join(w.root, "usr/local/bin/polvo")));
  assert.doesNotMatch(log(w), MUTATING);
  // polvo ran only its read-only check, from a temp folder.
  assert.deepEqual(log(w).match(/^polvo .*$/gm), ["polvo sandbox check"]);
});

test("S5: the URL rules: a bare name is https, localhost is http on the app's port, *.ts.net and IP addresses put pages on 8443", async () => {
  const pa = await portArgs();
  const cases = [
    [["--public-url", "Polvo.Example.COM/"], "https://polvo.example.com", "https://pages.polvo.example.com"],
    [["--public-url", "https://polvo.example.com:8443"], "https://polvo.example.com:8443", "https://pages.polvo.example.com:8443"],
    [["--public-url", "https://polvo.example.com:443"], "https://polvo.example.com", "https://pages.polvo.example.com"],
    [["--public-url", "box.tail1234.ts.net"], "https://box.tail1234.ts.net", "https://box.tail1234.ts.net:8443"],
    [["--public-url", "203.0.113.9"], "https://203.0.113.9", "https://203.0.113.9:8443"],
    [["--public-url", "http://localhost"], `http://localhost:${pa[1]}`, `http://localhost:${pa[3]}`],
    [["--public-url", "127.0.0.1"], `http://127.0.0.1:${pa[1]}`, `http://127.0.0.1:${pa[3]}`],
    [["--public-url", "polvo.example.com", "--pages-url", "site.example.com"], "https://polvo.example.com", "https://site.example.com"],
  ];
  for (const [args, url, pages] of cases) {
    const w = serverWorld();
    const r = srv(w, ["--dry-run", ...pa, ...args]);
    assert.equal(r.code, 0, `${args}: ${r.all}`);
    assert.match(r.out, new RegExp(`^ {2}URL {9}${url.replace(/\./g, "\\.")} +-> `, "m"), `${args}`);
    assert.match(r.out, new RegExp(`^ {2}Pages {7}${pages.replace(/\./g, "\\.")} +-> `, "m"), `${args}`);
    assert.match(r.all, /dry run: nothing was changed/);
    assert.ok(!existsSync(w.dir), `${args}: the install dir was created`);
    assert.doesNotMatch(log(w), MUTATING);
  }
  const ip = srv(serverWorld(), ["--dry-run", ...pa, "--public-url", "203.0.113.9"]);
  assert.match(ip.all, /WARN: 203\.0\.113\.9 is an IP address: most proxies need a domain name to get a certificate/);
});

test("S5: refused addresses: http:// on a public name (the design's sentence), the same origin twice, a path, a bad port, another scheme", async () => {
  const pa = await portArgs();
  const cases = [
    [["--public-url", "http://polvo.example.com"], "--public-url: http://polvo.example.com would not work: sign-in needs https on any address other than localhost. Give the https address your proxy will serve, like https://polvo.example.com."],
    [["--public-url", "polvo.example.com", "--pages-url", "http://pages.polvo.example.com"], "would not work: sign-in needs https on any address other than localhost"],
    [["--public-url", "polvo.example.com", "--pages-url", "https://polvo.example.com/"], "--pages-url: Pages need an origin of their own: another name, or another port."],
    [["--public-url", "localhost", "--pages-url", `localhost:${pa[1]}`], "Pages need an origin of their own"],
    [["--public-url", "https://polvo.example.com/app"], "give the address only"],
    [["--public-url", "polvo example.com"], "is not an address"],
    [["--public-url", "polvo.example.com:99999"], "the port must be 1-65535"],
    [["--public-url", "ftp://polvo.example.com"], "starts with https://"],
    [["--public-url", "polvo_.example.com"], "is not a host name"],
    [["--public-url", "300.1.2.3"], "is not an IPv4 address"],
  ];
  for (const [args, why] of cases) {
    const w = serverWorld();
    const r = srv(w, [...pa, ...args]);
    assert.equal(r.code, 2, `${args}: ${r.all}`);
    assert.ok(r.all.includes(why), `${args}: ${r.all}`);
    assert.ok(!existsSync(w.dir));
    assert.doesNotMatch(log(w), MUTATING);
  }
  // On a terminal a refused answer is explained and asked again.
  const w = serverWorld();
  const r = srv(w, ["--dry-run", ...pa], { tty: "http://polvo.example.com\npolvo.example.com\n\n\n\n" });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /http:\/\/polvo\.example\.com would not work: sign-in needs https/);
  assert.match(r.out, /^ {2}URL {9}https:\/\/polvo\.example\.com /m);
});

test("S5: DNS is a warning, never a refusal: no record, a record elsewhere, a record here", async () => {
  const pa = await portArgs();
  let w = serverWorld({ dns: {} });
  let r = srv(w, ["--dry-run", ...pa, "--public-url", "polvo.example.com"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /WARN: polvo\.example\.com has no DNS record yet\. Add one pointing at this server before you set up the proxy, or it cannot get a certificate\./);
  assert.match(r.all, /WARN: pages\.polvo\.example\.com has no DNS record yet/);
  w = serverWorld({ dns: { "polvo.example.com": "203.0.113.9", "pages.polvo.example.com": "198.51.100.7" } });
  r = srv(w, ["--dry-run", ...pa, "--public-url", "polvo.example.com"]);
  assert.equal(r.code, 0, r.all);
  assert.ok(
    r.all.includes(
      "polvo.example.com points at 203.0.113.9; this server's own addresses are 10.0.0.5, 198.51.100.7. If your provider maps a public address to this server, that can be right; otherwise fix the record.",
    ),
    r.all,
  );
  assert.doesNotMatch(r.all, /pages\.polvo\.example\.com (points at|has no)/);
  w = serverWorld();
  r = srv(w, ["--dry-run", ...pa, "--public-url", "polvo.example.com"]);
  assert.doesNotMatch(r.all, /DNS record|points at/);
  // localhost is never looked up.
  w = serverWorld();
  srv(w, ["--dry-run", ...pa]);
  assert.doesNotMatch(log(w), /^getent /m);
});

const TAIL = ", so each agent run will use users isolation instead: its own user inside Polvo's container.";
/** polvo sandbox check will say no, with this sentence. */
function checkSays(w, why) {
  writeFileSync(path.join(w.state, "sandbox-check-rc"), "10");
  writeFileSync(path.join(w.state, "sandbox-check-out"), `${why}${TAIL}\n`);
}
test("S5: where polvo sandbox check says no, its one sentence is shown and the install uses users; --sandbox yes there is refused before any change", async () => {
  const pa = await portArgs();
  for (const why of [
    "Sandboxes are not offered on Linux arm64 yet",
    "This system's C library is 2.35 and Sandcrab needs 2.39 or newer (Ubuntu 24.04, Debian 13 or later)",
  ]) {
    const w = serverWorld();
    checkSays(w, why);
    const r = srv(w, ["--dry-run", ...pa]);
    assert.equal(r.code, 0, `${why}: ${r.all}`);
    assert.ok(r.out.includes(`${why}${TAIL}`), `${why}: ${r.out}`);
    assert.equal(r.out.split(why).length - 1, 1, "said once");
    assert.match(r.out, /^ {2}Isolation {3}users /m);
    const y = srv(w, [...pa, "--sandbox", "yes"]);
    assert.equal(y.code, 1, y.all);
    assert.ok(y.all.includes(`--sandbox yes, but: ${why}. Nothing was changed.`), y.all);
    assert.ok(!existsSync(w.dir));
    assert.doesNotMatch(log(w), MUTATING);
  }
  // A changed polvo in the release is refused before it runs.
  let w = serverWorld();
  writeFileSync(path.join(w.rel, "polvo"), "#!/bin/bash\ntouch \"$STUB_STATE/ran\"\n");
  rehash(w.rel);
  let r = srv(w, pa);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /polvo does not match the checksum built into this install\.sh/);
  assert.ok(!existsSync(path.join(w.state, "ran")));
  // A clone has no published template image: no sandbox from a clone, and no check is run.
  w = serverWorld();
  r = run(w, ["--dry-run", ...pa], { extraEnv: { POLVO_SERVER_ROOT: w.root } });
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(`An install from a clone has no published sandbox template image${TAIL}`), r.out);
  assert.doesNotMatch(log(w), /sandbox check/);
});

test("S5: under 4 GB of memory the sandbox defaults to no, with one sentence; it can still be chosen", async () => {
  const pa = await portArgs();
  const w = serverWorld({ memKb: 3 * GiB });
  let r = srv(w, ["--dry-run", ...pa]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /This server has 3 GB of memory and each sandbox takes 2 GB outside Polvo's own limit, so the sandbox is off by default here\./);
  assert.match(r.out, /^ {2}Isolation {3}users /m);
  r = srv(w, ["--dry-run", ...pa], { tty: "\n\ny\n\n" });
  assert.ok(r.err.includes("Run each agent run in its own Sandcrab sandbox? [y/N] "), r.err);
  assert.match(r.out, /^ {2}Isolation {3}Sandcrab sandboxes/m);
  // A server sold as 4 GB reports a little less, and still defaults to yes.
  r = srv(serverWorld({ memKb: 3_900_000 }), ["--dry-run", ...pa]);
  assert.match(r.out, /^ {2}Isolation {3}Sandcrab sandboxes/m);
  // A 4 GB sandbox raises the line by 2 GB: 5 GiB is under it, and the sentence says 4 GB.
  r = srv(serverWorld({ memKb: 5 * GiB }), ["--dry-run", ...pa], { extraEnv: { POLVO_SANDBOX_MEMORY_MB: "4096" } });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /This server has 5 GB of memory and each sandbox takes 4 GB outside Polvo's own limit, so the sandbox is off by default here\./);
  assert.match(r.out, /^ {2}Isolation {3}users /m);
  // --sandbox no on a supported host: users, not asked.
  r = srv(serverWorld(), ["--dry-run", ...pa, "--sandbox", "no"], { tty: "\n\n\n" });
  assert.match(r.out, /^ {2}Isolation {3}users /m);
  assert.doesNotMatch(r.err, /Sandcrab sandbox\? \[/);
  assert.equal(srv(serverWorld(), [...pa, "--sandbox", "maybe"]).code, 2);
});

const SANDBOX_FAILED =
  "The sandbox could not be turned on: sandcrab doctor: template:polvo is not ok. Polvo runs with users isolation. Fix that and run: sudo polvo sandbox on\n";
test("S5: a sandbox that cannot be turned on falls back to users: chosen by default it is a WARN and exit 0; asked for by name, exit 7 unless you answer y on a terminal (Enter, no answer and --yes are not that answer)", async () => {
  const iso = "  Isolation  users (the sandbox could not be turned on: sandcrab doctor: template:polvo is not ok; sudo polvo sandbox on)\n";
  // The terminal's first three lines answer the two addresses and "Go ahead?".
  for (const [args, tty, code, asked] of [
    [[], undefined, 0, false],
    [["--sandbox", "yes"], undefined, 7, false],
    [["--sandbox", "yes"], "\n\n\nn\n", 7, true],
    [["--sandbox", "yes"], "\n\n\n\n", 7, true],
    [["--sandbox", "yes"], "\n\n\n", 7, true],
    [["--sandbox", "yes"], "\n\n\ny\n", 0, true],
    [["--sandbox", "yes"], "\n\n\nyes\n", 0, true],
    [["--sandbox", "yes", "--yes"], "\n\n\ny\n", 7, false],
  ]) {
    const w = serverWorld();
    writeFileSync(path.join(w.state, "sandbox-on-rc"), "11");
    writeFileSync(path.join(w.state, "sandbox-on-out"), SANDBOX_FAILED);
    const r = srv(w, [...(await portArgs()), ...args], { tty });
    assert.equal(r.code, code, `${args} ${tty}: ${r.all}`);
    assert.ok(final(r).includes(iso), r.out);
    assert.match(r.all, /WARN: the sandbox could not be turned on: sandcrab doctor: template:polvo is not ok\. Polvo runs with users isolation\./);
    assert.equal(r.err.includes("Continue without the sandbox? [y/N] "), asked, `${args} ${tty}: ${r.err}`);
    assert.doesNotMatch(r.err, /Continue without the sandbox\? \[Y\/n\]/);
    assert.equal(envOf(path.join(w.dir, ".env")).POLVO_ISOLATION, "users");
  }
  // Exit 10 (not supported after all): its sentence is the reason.
  const w = serverWorld();
  writeFileSync(path.join(w.state, "sandbox-on-rc"), "10");
  writeFileSync(path.join(w.state, "sandbox-on-out"), `Sandcrab needs rootful Docker${TAIL}\n`);
  const r = srv(w, await portArgs());
  assert.equal(r.code, 0, r.all);
  assert.ok(final(r).includes("users (the sandbox could not be turned on: Sandcrab needs rootful Docker; sudo polvo sandbox on)"), r.out);
});

test("S5: polvo sandbox on failing without a fallback (users failed too) fails the install: no final block; exit 5 when its isolation check failed, else 1", async () => {
  for (const [rc, code, said] of [
    ["5", 5, "The sandbox could not be turned on: sandcrab doctor: template:polvo is not ok. The isolation check then failed on users isolation too, so the stack was stopped: agents would not be walled off. polvo doctor shows more.\n"],
    ["1", 1, "The sandbox could not be turned on: sandcrab doctor: template:polvo is not ok. Polvo did not start again on users isolation either: polvo logs workspace; polvo doctor\n"],
  ]) {
    for (const args of [[], ["--sandbox", "yes"]]) {
      const w = serverWorld();
      writeFileSync(path.join(w.state, "sandbox-on-rc"), rc);
      writeFileSync(path.join(w.state, "sandbox-on-out"), said);
      const r = srv(w, [...(await portArgs()), ...args]);
      assert.equal(r.code, code, `${rc} ${args}: ${r.all}`);
      assert.ok(r.out.includes(said.trim()), "polvo's sentence is shown");
      assert.match(r.out, /^ {4}FAILED: /m);
      assert.doesNotMatch(r.out, /is running\.|WARNING: this Polvo is not claimed yet/, "the final block was printed");
      assert.doesNotMatch(r.all, /WARN: the sandbox could not be turned on|Continue without the sandbox/);
      // Whether the stack was stopped is polvo's to say (its stop may have failed): never claimed here.
      assert.doesNotMatch(r.out, /FAILED: .*polvo stopped the stack/);
      if (rc === "5") assert.match(r.out, /^ {4}FAILED: polvo sandbox on failed its isolation check on users isolation too, so agents would not be walled off; polvo's message above says whether the stack was stopped\. .*doctor shows more\.$/m);
      assertNoSecrets(w, r);
    }
  }
});

test("S5: a second run with --sandbox no fails as polvo sandbox off does: exit 5 when its isolation check failed, else 1", async () => {
  for (const [rc, code, said] of [
    ["5", 5, "polvo: ERROR: the isolation check failed after turning the sandbox off, so the stack was stopped: agents would not be walled off. polvo doctor shows more.\n"],
    ["1", 1, "polvo: ERROR: http://127.0.0.1:4420/health did not answer within 180 s\n"],
  ]) {
    const w = serverWorld();
    assert.equal(srv(w, await portArgs()).code, 0);
    writeFileSync(path.join(w.state, "sandbox-off-rc"), rc);
    writeFileSync(path.join(w.state, "sandbox-off-out"), said);
    const r = srv(w, ["--sandbox", "no"]);
    assert.equal(r.code, code, `${rc}: ${r.all}`);
    assert.ok(r.all.includes(said.trim()), "polvo's sentence is shown");
    assert.match(log(w), /^polvo sandbox off$/m);
    assert.match(r.out, /^ {4}FAILED: polvo sandbox off failed/m);
    if (rc === "5") assert.match(r.out, /^ {4}FAILED: polvo sandbox off failed its isolation check; polvo's message above says whether the stack was stopped\. .*doctor shows more\.$/m);
    assert.doesNotMatch(r.out, /is running\.|WARNING: this Polvo is not claimed yet/, "the final block was printed");
    assertNoSecrets(w, r);
  }
});

test("S5: no Docker and no consent: the choice is explained, nothing is downloaded or changed, exit 3", async () => {
  const w = serverWorld({ docker: false });
  const r = srv(w, ["--yes", ...(await portArgs())]);
  assert.equal(r.code, 3, r.all);
  assert.match(r.all, /--install-runtime=get-docker \(your consent to install it\)/);
  assert.match(r.all, /get-docker {6}Docker Engine/);
  assert.doesNotMatch(log(w), /get\.docker\.com|^sudo/m);
  assert.ok(!existsSync(w.dir));
  assert.ok(!existsSync(path.join(w.root, "var/lib/polvo")));
});

test("S5: no Docker with --install-runtime=get-docker: shown in the summary, run as root without sudo, and the install carries on", async () => {
  const w = serverWorld({ docker: false });
  // Before Docker, polvo's check cannot ask Docker; the Docker get.docker.com installs is rootful.
  checkSays(w, "Sandcrab needs rootful Docker, and Docker does not answer here");
  const r = srv(w, ["--install-runtime=get-docker", ...(await portArgs())]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /^ {2}Isolation {3}Sandcrab sandboxes/m);
  assert.match(log(w), /^polvo sandbox on --yes$/m);
  assert.match(r.out, /^ {2}Docker {6}Docker Engine, through get\.docker\.com/m);
  assert.match(r.all, /sha256 [0-9a-f]{64}/);
  assert.ok(existsSync(path.join(w.state, "getdocker.log")), "the script did not run");
  assert.doesNotMatch(log(w), /^sudo /m);
  assert.doesNotMatch(r.all, /You are NOT in the docker group/);
  assert.ok(r.out.indexOf("will be installed:") < r.out.indexOf("Downloading Docker's install script"));
  assert.match(final(r), new RegExp(String.raw`^Polvo ${VERSION_RX} is running\.$`, "m"));
});

test("S5: a port in use: the next free one is taken without a terminal, and the end names it", async () => {
  const busy = net.createServer().listen(0, "127.0.0.1");
  await new Promise((res) => busy.once("listening", res));
  const p1 = busy.address().port;
  const p2 = await freePort();
  try {
    const w = serverWorld();
    const r = srv(w, ["--port", String(p1), "--pages-port", String(p2), "--sandbox", "no"]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.all, new RegExp(`port ${p1} on 127\\.0\\.0\\.1 is in use by something else \\(it is left alone\\)`));
    const port = Number(envOf(path.join(w.dir, ".env")).POLVO_HOST_PORT);
    assert.notEqual(port, p1);
    assert.equal(envOf(path.join(w.dir, "polvo.env")).POLVO_PUBLIC_URL, `http://localhost:${port}`);
    assert.ok(final(r).includes(`ssh -L ${port}:127.0.0.1:${port} `), r.out);
  } finally {
    busy.close();
  }
});

test("S5: an unsupported processor, low disk, no network: refused before any change", async () => {
  const pa = await portArgs();
  let w = serverWorld({ arch: "armv7l" });
  let r = srv(w, pa);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /the armv7l processor is not supported \(arm64 and amd64 only\)/);
  const nothing = (x) => {
    assert.ok(!existsSync(x.dir));
    assert.ok(!existsSync(path.join(x.root, "var/lib/polvo")));
    assert.doesNotMatch(log(x), MUTATING);
  };
  nothing(w);
  w = serverWorld({ freeKb: 3 * GiB });
  r = srv(w, pa);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /3 GB free on \/var\/lib\/docker; Polvo needs at least 5 GB \(20 GB recommended\)/);
  nothing(w);
  w = serverWorld({ freeKb: 12 * GiB });
  r = srv(w, ["--dry-run", ...pa]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /WARN: 12 GB free on \/var\/lib\/docker; 20 GB or more is recommended/);
  assert.equal(r.all.match(/GB free on/g).length, 1, "one disk is checked once");
  w = serverWorld();
  writeFileSync(path.join(w.state, "unreachable-ghcr.io"), "");
  r = srv(w, pa);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("cannot reach ghcr.io, where Polvo's image is. Check this server's outbound network or DNS, then run this again."));
  nothing(w);
  w = serverWorld();
  writeFileSync(path.join(w.state, "unreachable-example.test"), "");
  r = srv(w, pa);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes("cannot reach example.test, where Polvo's release files are."));
  nothing(w);
});

test("S5: data folders and an install dir this install did not make are refused (exit 6); Postgres and another --dir are refused", async () => {
  const pa = await portArgs();
  for (const d of ["var/lib/polvo", "opt/polvo-harness"]) {
    const w = serverWorld();
    mkdirSync(path.join(w.root, d), { recursive: true });
    writeFileSync(path.join(w.root, d, "polvo.db"), "someone's");
    const r = srv(w, pa);
    assert.equal(r.code, 6, r.all);
    assert.ok(r.all.includes(`/${d} exists, is not empty, and no polvo install here recorded it`), r.all);
    assert.ok(!existsSync(w.dir));
    assert.equal(readFileSync(path.join(w.root, d, "polvo.db"), "utf8"), "someone's");
  }
  // The install dir too, before any change: no question, no Docker install (rc.1 live QA,
  // finding 3), and no advice to use --dir, which a server install refuses.
  {
    const w = serverWorld({ docker: false });
    mkdirSync(w.dir, { recursive: true });
    writeFileSync(path.join(w.dir, "notes.txt"), "someone's");
    const r = srv(w, ["--install-runtime=get-docker", ...pa]);
    assert.equal(r.code, 6, r.all);
    assert.ok(r.all.includes("/opt/polvo exists, is not empty, and is not a polvo install. A server install lives there and nowhere else; nothing was changed. Move it away, or delete it if nothing needs it, then run this again."), r.all);
    assert.doesNotMatch(r.all, /--dir/);
    assert.ok(!existsSync(path.join(w.state, "getdocker.log")), "Docker was installed");
    assert.deepEqual(readdirSync(w.dir), ["notes.txt"]);
    assert.ok(!existsSync(path.join(w.root, "var/lib/polvo")));
  }
  {
    const w = serverWorld();
    writeFileSync(w.dir, "a file");
    const r = srv(w, pa);
    assert.equal(r.code, 6, r.all);
    assert.ok(r.all.includes("/opt/polvo exists and is not a folder; nothing was changed"), r.all);
  }
  const w = serverWorld();
  let r = srv(w, [...pa, "--postgres"]);
  assert.equal(r.code, 2, r.all);
  assert.match(r.all, /--postgres is not offered on a server install in this release: Postgres has not been tried with the host-folder layout/);
  r = srv(w, [...pa, "--dir", path.join(w.base, "elsewhere")]);
  assert.equal(r.code, 2, r.all);
  assert.match(r.all, /a server install \(root on Linux\) lives in \/opt\/polvo/);
  assert.ok(!existsSync(w.dir));
});

/** The repair's one line when the sandbox is off on a server that supports it. */
const SANDBOX_OFF_HINT = "\n             The sandbox is off, and this server supports it: sudo polvo sandbox on\n";
test("S5: an install cut short (the run killed during the pull) is finished by running it again", async () => {
  const w = serverWorld();
  const pa = await portArgs();
  writeFileSync(path.join(w.state, "pull-interrupt"), "");
  const r1 = srv(w, [...pa, "--public-url", "polvo.example.com"]);
  assert.notEqual(r1.code, 0, r1.all);
  assert.ok(existsSync(path.join(w.dir, ".polvo.lock")), "the killed run left its lock");
  const before = secretsOf(w);
  const tpg = sha(path.join(w.dir, "test-postgres.env"));
  const r2 = srv(w, []);
  assert.equal(r2.code, 0, r2.all);
  assert.match(r2.all, /took over a stale lock/);
  assert.match(r2.all, /A repair fetches the files again/);
  // The secrets of the cut run are kept; the Web Push keys (after the pull) come now.
  const after = secretsOf(w);
  assert.equal(after.token, before.token);
  for (const s of before.others) assert.ok(after.others.includes(s), "a secret was rewritten");
  assert.equal(sha(path.join(w.dir, "test-postgres.env")), tpg);
  assert.match(envOf(path.join(w.dir, "polvo.env")).POLVO_VAPID_PRIVATE_KEY, /^StubPrivateKey/);
  assert.equal(envOf(path.join(w.dir, "polvo.env")).POLVO_PUBLIC_URL, "https://polvo.example.com");
  assert.match(final(r2), /^ {2}URL {8}https:\/\/polvo\.example\.com /m);
  // The cut run never reached polvo sandbox on: the repair says how to turn it on.
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_ISOLATION, "users");
  assert.ok(final(r2).includes(SANDBOX_OFF_HINT), r2.out);
  assert.ok(!existsSync(path.join(w.dir, ".polvo.lock")));
  assertNoSecrets(w, r2);
});

test("S5: a second run of the same version repairs without the wizard; a claimed install gets no warning", async () => {
  const w = serverWorld();
  const pa = await portArgs();
  assert.equal(srv(w, [...pa, "--public-url", "polvo.example.com"]).code, 0);
  const files = [".env", "polvo.env", "test-postgres.env"].map((f) => path.join(w.dir, f));
  const before = files.map(sha);
  writeFileSync(path.join(w.state, "claimed"), "");
  const r = srv(w, [], { tty: "\n" });
  assert.equal(r.code, 0, r.all);
  assert.ok(r.err.includes("Repair? [Y/n] "));
  assert.doesNotMatch(r.err, /What URL should|Pages URL|Sandcrab sandbox\?|Go ahead\?/);
  assert.match(r.out, new RegExp(String.raw`^Polvo ${VERSION_RX} is installed here:$`, "m"));
  assert.deepEqual(files.map(sha), before);
  assert.doesNotMatch(r.out, /WARNING: this Polvo is not claimed yet/);
  assert.match(final(r), /^ {2}Install {4}\/opt\/polvo {3}\(the command: polvo\)\n$/m);
  assert.equal(log(w).match(/polvo sandbox on/g).length, 1, "a repair does not turn the sandbox on again");
  // Declined: nothing runs.
  const r2 = srv(w, [], { tty: "n\n" });
  assert.equal(r2.code, 1, r2.all);
  assert.match(r2.all, /not repaired, at your answer; nothing was changed/);
});

test("S5: a repair on users isolation where the server supports the sandbox names sudo polvo sandbox on, in one line; nowhere else", async () => {
  const w = serverWorld();
  const first = srv(w, ["--sandbox", "no", ...(await portArgs())]);
  assert.equal(first.code, 0, first.all);
  assert.ok(!first.out.includes(SANDBOX_OFF_HINT), "a new install with --sandbox no is not told");
  let r = srv(w, []);
  assert.equal(r.code, 0, r.all);
  assert.ok(
    final(r).includes(`  Isolation  users: each agent run has its own user inside Polvo's container${SANDBOX_OFF_HINT}`),
    r.out,
  );
  assert.doesNotMatch(log(w), /^polvo sandbox on/m, "a repair does not turn it on by itself");
  // Where polvo sandbox check says no: nothing to offer.
  checkSays(w, "Sandboxes are not offered on Linux arm64 yet");
  r = srv(w, []);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("The sandbox is off"), r.out);
  // With the sandbox on: nothing either.
  rmSync(path.join(w.state, "sandbox-check-rc"));
  assert.equal(srv(w, ["--sandbox", "yes"]).code, 0);
  r = srv(w, []);
  assert.equal(r.code, 0, r.all);
  assert.ok(!r.out.includes("The sandbox is off"), r.out);
});

test("S5: a second run applies a changed flag: a new URL (pages worked out again, polvo restarted), the sandbox off and on", async () => {
  const w = serverWorld();
  const pa = await portArgs();
  assert.equal(srv(w, pa).code, 0);
  const keep = ["test-postgres.env"].map((f) => sha(path.join(w.dir, f)));
  const secrets = secretsOf(w);
  let r = srv(w, ["--public-url", "polvo.example.com"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /^This run changes:$/m);
  assert.match(r.out, /^ {2}URL {9}http:\/\/localhost:\d+ -> https:\/\/polvo\.example\.com$/m);
  assert.match(r.out, /^ {2}Pages {7}http:\/\/localhost:\d+ -> https:\/\/pages\.polvo\.example\.com$/m);
  const pe = envOf(path.join(w.dir, "polvo.env"));
  assert.equal(pe.POLVO_PUBLIC_URL, "https://polvo.example.com");
  assert.equal(pe.POLVO_PAGES_URL, "https://pages.polvo.example.com");
  assert.equal(pe.POLVO_SETUP_TOKEN, secrets.token, "a secret was rewritten");
  assert.deepEqual(["test-postgres.env"].map((f) => sha(path.join(w.dir, f))), keep);
  assert.match(log(w), /^polvo restart$/m);
  assert.match(pe.POLVO_VAPID_PUBLIC_KEY, /^BStub/, "the URL became https: Web Push keys now");
  r = srv(w, ["--sandbox", "no"]);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /^ {2}Isolation {3}Sandcrab sandboxes -> users/m);
  assert.match(log(w), /^polvo sandbox off$/m);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_ISOLATION, "users");
  r = srv(w, ["--sandbox", "yes"]);
  assert.equal(r.code, 0, r.all);
  assert.equal(log(w).match(/^polvo sandbox on --yes$/gm).length, 2);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_ISOLATION, "sandcrab");
  assertNoSecrets(w, r);
});

test("S5: a newer release upgrades through polvo upgrade after one question; an older one is refused; a non-server install there is refused", async () => {
  const w = serverWorld();
  assert.equal(srv(w, await portArgs()).code, 0);
  // Release 0.9.0's own install.sh (its sums are not needed: it hands over to polvo upgrade).
  const v2 = path.join(w.base, "install-0.9.0.sh");
  writeFileSync(
    v2,
    readFileSync(path.join(w.rel, "install.sh"), "utf8").replace(/^DEFAULT_VERSION=.*$/m, "DEFAULT_VERSION=0.9.0"),
  );
  let r = srv(w, [], { cmd: v2, tty: "\n" });
  assert.equal(r.code, 0, r.all);
  assert.ok(r.err.includes(`Upgrade ${VERSION} -> 0.9.0? [Y/n] `));
  assert.match(log(w), new RegExp(`^polvo upgrade 0\\.9\\.0 --digest ${DIGEST}$`, "m"));
  r = srv(w, ["--public-url", "polvo.example.com"], { cmd: v2 });
  assert.equal(r.code, 2, r.all);
  assert.match(r.all, /upgrade first/);
  // Older: refused with the way back.
  const dotenv = path.join(w.dir, ".env");
  writeFileSync(dotenv, readFileSync(dotenv, "utf8").replace(/^POLVO_VERSION=.*$/m, "POLVO_VERSION=99.0.0"));
  r = srv(w, []);
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes(`99.0.0 is installed; this installer is ${VERSION}. To go back to the version before the last upgrade: polvo rollback.`));
  // An install there that is not a server install: not moved.
  writeFileSync(dotenv, readFileSync(dotenv, "utf8").replace(/^POLVO_LAYOUT=.*\n/m, "").replace(/^POLVO_VERSION=.*$/m, `POLVO_VERSION=${VERSION}`));
  r = srv(w, []);
  assert.equal(r.code, 6, r.all);
  assert.match(r.all, /not a server install/);
});

test("S5: release candidates are ordered as polvo orders them: an older installer never upgrades downwards", async () => {
  const w = serverWorld();
  assert.equal(srv(w, await portArgs()).code, 0);
  const dotenv = path.join(w.dir, ".env");
  /** The release's install.sh as version `v`'s (it hands over to polvo upgrade before any fetch). */
  const installer = (v) => {
    const f = path.join(w.base, `install-${v}.sh`);
    writeFileSync(f, readFileSync(path.join(w.rel, "install.sh"), "utf8").replace(/^DEFAULT_VERSION=.*$/m, `DEFAULT_VERSION=${v}`));
    return f;
  };
  const installedAs = (v) => writeFileSync(dotenv, readFileSync(dotenv, "utf8").replace(/^POLVO_VERSION=.*$/m, `POLVO_VERSION=${v}`));
  for (const [have, run] of [
    ["0.2.0-rc.2", "0.2.0-rc.1"],
    ["0.2.0", "0.2.0-rc.1"],
    ["0.2.0-rc.10", "0.2.0-rc.9"],
  ]) {
    installedAs(have);
    clearLog(w);
    const r = srv(w, [], { cmd: installer(run), tty: "\n" });
    assert.equal(r.code, 1, `${have} <- ${run}: ${r.all}`);
    assert.ok(r.all.includes(`${have} is installed; this installer is ${run}. To go back to the version before the last upgrade: polvo rollback.`), r.all);
    assert.doesNotMatch(r.err, /Upgrade .*\?/);
    assert.doesNotMatch(log(w), /^polvo upgrade/m);
  }
  for (const [have, run] of [
    ["0.2.0-rc.1", "0.2.0-rc.2"],
    ["0.2.0-rc.2", "0.2.0"],
    ["0.2.0-rc.9", "0.2.0-rc.10"],
  ]) {
    installedAs(have);
    clearLog(w);
    const r = srv(w, [], { cmd: installer(run), tty: "\n" });
    assert.equal(r.code, 0, `${have} -> ${run}: ${r.all}`);
    assert.ok(r.err.includes(`Upgrade ${have} -> ${run}? [Y/n] `), r.err);
    assert.match(log(w), new RegExp(`^polvo upgrade ${run.replace(/\./g, "\\.")} --digest ${DIGEST}$`, "m"));
  }
});

test("version_newer: install.sh's, polvo's and restore.sh's copies are the same, and order pre-release words in ASCII under any locale", () => {
  const fn = (f) => readFileSync(f, "utf8").match(/^version_newer\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
  const ours = fn(INSTALL);
  assert.ok(ours, "no version_newer in install.sh");
  assert.equal(fn(path.join(ROOT, "deploy/workspace/polvo")), ours);
  assert.equal(fn(path.join(ROOT, "deploy/workspace/restore.sh")), ours);
  // en_US.UTF-8 collates "alpha" before "Beta" where ASCII puts "B" (66) before "a" (97): the
  // locale must not decide which release is newer. Where bash's [[ > ]] ignores the locale (bash
  // 3.2) or en_US.UTF-8 is not installed, this still checks the ASCII order.
  const newer = (a, b) =>
    spawnSync("/bin/bash", ["-c", `${ours}\nversion_newer "$1" "$2"`, "_", a, b], {
      env: { PATH: process.env.PATH, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
      encoding: "utf8",
    }).status === 0;
  for (const [a, b] of [
    ["1.0.0-alpha", "1.0.0-Beta"],
    ["1.0.0-rc.1", "1.0.0-RC.2"],
    ["1.0.0-beta.b", "1.0.0-beta.Z"],
  ]) {
    assert.equal(newer(a, b), true, `${a} > ${b}`);
    assert.equal(newer(b, a), false, `${b} < ${a}`);
  }
});

test("version_newer agrees with the app's compareVersions on the shared table (scripts/fixtures/version-order.json)", () => {
  const ours = readFileSync(path.join(ROOT, "deploy/workspace/polvo"), "utf8").match(/^version_newer\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];
  assert.ok(ours, "no version_newer in polvo");
  const { cases } = JSON.parse(readFileSync(path.join(ROOT, "scripts/fixtures/version-order.json"), "utf8"));
  assert.ok(cases.length > 20);
  // One bash for the whole table: a line of 1 (newer) or 0 per case.
  const script = `${ours}\n${cases.map((c) => `if version_newer ${JSON.stringify(c.a)} ${JSON.stringify(c.b)}; then echo 1; else echo 0; fi`).join("\n")}`;
  const r = spawnSync("/bin/bash", ["-c", script], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    r.stdout.trim().split("\n").map((l, i) => `${cases[i].a} ${cases[i].b} ${l === "1"}`),
    cases.map((c) => `${c.a} ${c.b} ${c.newer}`),
  );
});

test("polvo has what Settings › Updates tells the owner to run: upgrade --branch/--sha and the polvo-update units", () => {
  // apps/web's UpdatesSettings.tsx (cliFor, the stuck hints) and apps/api's update.routes.ts
  // (cliOf) give these to an install; they must not drift from the CLI.
  const text = readFileSync(path.join(ROOT, "deploy/workspace/polvo"), "utf8");
  // The usage has one `polvo upgrade` line per form; the pre-release form names both flags.
  const usage = text.match(/^#\s+polvo upgrade --branch .*$/m)?.[0];
  assert.ok(usage, "no `polvo upgrade --branch` line in polvo's usage");
  assert.match(usage, /--sha\b/);
  for (const unit of ["polvo-update.path", "polvo-update.service"])
    assert.ok(existsSync(path.join(ROOT, "deploy/workspace", unit)), `deploy/workspace/${unit} is missing`);
});

test("restore.sh's version_ge orders release candidates and the final release as polvo does", () => {
  const text = readFileSync(path.join(ROOT, "deploy/workspace/restore.sh"), "utf8");
  const fns = ["version_newer", "version_ge"].map((n) => {
    const f = text.match(new RegExp(`^${n}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n|^${n}\\(\\) \\{ .* \\}\\n`, "m"))?.[0];
    assert.ok(f, `no ${n} in restore.sh`);
    return f;
  });
  const ge = (a, b) =>
    spawnSync("/bin/bash", ["-c", `${fns.join("")}\nversion_ge "$1" "$2"`, "_", a, b], {
      env: { PATH: process.env.PATH, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
      encoding: "utf8",
    }).status === 0;
  for (const [a, b, want] of [
    ["0.1.0-rc.10", "0.1.0-rc.2", true],
    ["0.1.0-rc.2", "0.1.0-rc.10", false],
    ["0.1.0", "0.1.0-rc.3", true],
    ["0.1.0-rc.3", "0.1.0", false],
    ["0.1.0-rc.3", "0.1.0-rc.3", true],
    ["0.1.0", "0.1.0", true],
    ["0.1.10", "0.1.9", true],
    ["0.1.9", "0.1.10", false],
    ["1.0.0-rc.1", "0.9.9", true],
  ]) {
    assert.equal(ge(a, b), want, `version_ge ${a} ${b}`);
  }
});

test("S5: a server release's Sandcrab files are checked against the sums built into install.sh; a changed one installs nothing", async () => {
  const w = serverWorld();
  tamper(w.rel, "sandcrab-polvo.conf");
  const r = srv(w, await portArgs());
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /sandcrab-polvo\.conf does not match the checksum built into this install\.sh/);
  assert.ok(!existsSync(path.join(w.dir, "compose.yaml")));
  assert.ok(!existsSync(path.join(w.dir, "sandcrab")));
});

test("S5: --json on a server: JSON lines only on stdout, no question, no setup code", async () => {
  const w = serverWorld();
  const r = srv(w, ["--json", ...(await portArgs())]);
  assert.equal(r.code, 0, r.all);
  const lines = r.out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).step, "finish");
  assert.ok(lines.some((l) => l.step === "sandbox" && l.status === "ok"));
  assertNoSecrets(w, r);
  assert.ok(!r.err.includes(secretsOf(w).token));
});

test("S5: uninstall on a server removes polvo's link to the command, and no other", async () => {
  const w = serverWorld();
  assert.equal(srv(w, await portArgs()).code, 0);
  const link = path.join(w.root, "usr/local/bin/polvo");
  let r = srv(w, ["--uninstall"]);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), /^polvo uninstall$/m);
  assert.ok(!existsSync(link));
  // Someone else's polvo there: left alone at install and at uninstall.
  writeFileSync(link, "#!/bin/sh\n");
  r = srv(w, []);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /\/usr\/local\/bin\/polvo is there and is not polvo's link; left alone/);
  srv(w, ["--uninstall"]);
  assert.equal(readFileSync(link, "utf8"), "#!/bin/sh\n");
});

test("S5: a server install from a clone: the Sandcrab files under their asset names, install.sh without pins, users isolation", async () => {
  const w = serverWorld();
  // The test's copy of the clone, whose polvo is the stand-in (the real one checks the real
  // /var/lib/polvo), run as that clone's own install.sh.
  const clone = path.join(w.state, "clone");
  const r = run(w, await portArgs(), {
    cmd: path.join(clone, "deploy/workspace/install.sh"),
    extraEnv: { POLVO_SERVER_ROOT: w.root },
  });
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /from the clone at /);
  assert.deepEqual(readdirSync(path.join(w.dir, "sandcrab")).sort(), Object.keys(SANDCRAB_ASSETS).sort());
  for (const [asset, src] of Object.entries(SANDCRAB_ASSETS))
    assert.deepEqual(readFileSync(path.join(w.dir, "sandcrab", asset)), readFileSync(path.join(ROOT, src)), asset);
  // The clone's install.sh, as it is: its pins are empty, so polvo sandbox on refuses here too.
  const pins = keyValues(path.join(w.dir, "install.sh"));
  assert.equal(pins.DEFAULT_SANDBOX_DIGEST, "");
  assert.equal(pins.SANDCRAB_SHA256, "");
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_ISOLATION, "users");
  assert.doesNotMatch(log(w), /sandbox (check|on)/);
});

// ── With S4's polvo (feat/polvo-sandbox-command) ─────────────────────────────────────────────
// The stand-in answers for polvo above. Here the repository's own polvo turns the sandbox on in
// an install this script made, against stubs for systemd, Docker and a fake Sandcrab archive (the
// same shapes as scripts/workspace-sandbox.test.mjs's). It runs once deploy/workspace/polvo has
// `polvo sandbox` (S4 integrated); before that it is skipped, saying so.
const REPO_POLVO = path.join(ROOT, "deploy/workspace/polvo");
const S4_POLVO = readFileSync(REPO_POLVO, "utf8").includes("cmd_sandbox_check");
const S4_DOCKER = String.raw`#!/bin/bash
S=$STUB_STATE
printf 'docker %s\n' "$*" >>"$S/log"
key() { printf '%s' "$*" | tr -c 'A-Za-z0-9._-' '_'; }
case $1 in
  info)
    case "$*" in
      *SecurityOptions*) echo '["name=seccomp,profile=builtin","name=cgroupns"]' ;;
      *) echo "Docker Engine" ;;
    esac
    exit 0 ;;
  image) [ -f "$S/img-$(key "$3")" ]; exit ;;
  pull) touch "$S/img-$(key "$2")"; exit 0 ;;
  compose)
    shift
    dir=""
    while [ $# -gt 0 ]; do case $1 in --project-directory) dir=$2; shift 2 ;; -f | -p) shift 2 ;; *) break ;; esac; done
    iso=$(sed -n 's/^POLVO_ISOLATION=//p' "$dir/.env" | tail -n 1)
    case $1 in
      up)
        if [ "$iso" = sandcrab ] && [ ! -e "$STUB_ROOT/run/sandcrab-server/server.sock" ]; then exit 1; fi
        printf '%s' "${"${iso:-users}"}" >"$S/up"; exit 0 ;;
      stop | down) rm -f "$S/up"; exit 0 ;;
      exec)
        case "$*" in
          *verify*)
            [ -f "$S/up" ] || exit 2
            echo "Isolation self-test passed, as uid 60998 at now."
            if [ "$(cat "$S/up")" = sandcrab ]; then
              echo "Sandcrab: reachable, self-test passed (docker; /run/sandcrab-server/server.sock, template polvo)."
            fi
            exit 0 ;;
        esac
        exit 0 ;;
      *) exit 0 ;;
    esac ;;
  *) exit 0 ;;
esac
`;
const S4_SYSTEMCTL = String.raw`#!/bin/bash
S=$STUB_STATE
printf 'systemctl %s\n' "$*" >>"$S/log"
sock=$STUB_ROOT/run/sandcrab-server/server.sock
start() { touch "$S/svc-active"; mkdir -p "$(dirname "$sock")"; touch "$sock"; }
case "$*" in
  "daemon-reload") exit 0 ;;
  "is-active --quiet sandcrab-server") [ -f "$S/svc-active" ]; exit ;;
  "is-enabled --quiet sandcrab-server") [ -f "$S/svc-enabled" ]; exit ;;
  "enable --now sandcrab-server") start; touch "$S/svc-enabled"; exit 0 ;;
  "enable sandcrab-server") touch "$S/svc-enabled"; exit 0 ;;
  "restart sandcrab-server") start; exit ;;
  "disable --now sandcrab-server") rm -f "$S/svc-active" "$S/svc-enabled"; exit 0 ;;
esac
echo "stub systemctl: $* not expected" >&2
exit 99
`;
const S4_SANDCRAB = String.raw`#!/bin/bash
S=$STUB_STATE
printf 'sandcrab %s\n' "$*" >>"$S/log"
tpl=$STUB_ROOT/etc/sandcrab/templates/polvo/sandcrab.toml
tv() { sed -n "s/^$1 = \"\(.*\)\"$/\1/p" "$tpl" 2>/dev/null | head -n 1; }
case "$*" in
  *"template pin polvo")
    mkdir -p "$SANDCRAB_HOME/template-pins"
    printf '%s' "$(tv image)" >"$SANDCRAB_HOME/template-pins/polvo-$(tv version)"
    exit 0 ;;
  "--json doctor --server-config "*)
    cfg=$4
    checks=""
    add() {
      checks="$checks${"${checks:+,}"}
    {\"name\": \"$1\", \"status\": \"$2\", \"detail\": \"$3\"}"
    }
    add crabd ok "static, x86_64"
    add docker ok "Docker 29.1.3 {rootful}"
    pin=$(cat "$SANDCRAB_HOME/template-pins/polvo-$(tv version)" 2>/dev/null || true)
    if [ -n "$pin" ] && [ "$pin" = "$(tv image)" ]; then add template:polvo ok "pinned"; else add template:polvo warn "not pinned"; fi
    add server:config ok "$cfg"
    add server:allow_uids ok "[60999]"
    for p in $(sed -n 's/^path = "\(.*\)"$/\1/p' "$cfg"); do add "server:mount_root:$p" ok "exists"; done
    add server:backend ok docker
    add server:template:polvo ok "default template"
    printf '{\n  "ok": true,\n  "checks": [%s\n  ]\n}\n' "$checks"
    exit 0 ;;
esac
echo "stub sandcrab: $* not expected" >&2
exit 99
`;
const S4_CURL = String.raw`#!/bin/bash
printf 'curl %s\n' "$*" >>"$STUB_STATE/log"
out=""
url=""
while [ $# -gt 0 ]; do
  case $1 in -o) out=$2; shift ;; --proto | --max-time) shift ;; -*) ;; *) url=$1 ;; esac
  shift
done
case $url in
  */health) [ -f "$STUB_STATE/up" ]; exit ;;
  https://example.test/sandcrab/*)
    f="$STUB_STATE/www/${"${url#https://example.test/}"}"
    [ -f "$f" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
    cp "$f" "$out"; exit 0 ;;
  *) echo "curl: (6) not in these tests: $url" >&2; exit 6 ;;
esac
`;
/** A Sandcrab 0.1.0 archive holding the fake sandcrab, crabd and crabd.sha256; returns its file. */
function sandcrabArchive() {
  const name = "sandcrab-0.1.0-x86_64-unknown-linux-gnu";
  const src = mkdtempSync(path.join(TMP, "sc-"));
  const top = path.join(src, name);
  mkdirSync(top);
  writeFileSync(path.join(top, "sandcrab"), S4_SANDCRAB, { mode: 0o755 });
  writeFileSync(path.join(top, "crabd"), "crabd 0.1.0\n", { mode: 0o755 });
  writeFileSync(path.join(top, "crabd.sha256"), `${sha(path.join(top, "crabd"))}  crabd\n`);
  const file = path.join(src, `${name}.tar.gz`);
  const r = spawnSync("tar", ["-czf", file, "-C", src, name], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return file;
}

test("S5 with S4's polvo: on an install this script made, polvo sandbox check passes and sandbox on --yes switches it to Sandcrab", { skip: !S4_POLVO && "waits for S4 (deploy/workspace/polvo without polvo sandbox)" }, async () => {
  const archive = sandcrabArchive();
  const w = serverWorld({ sandcrabSha: sha(archive) });
  const r = srv(w, ["--sandbox", "no", ...(await portArgs())]);
  assert.equal(r.code, 0, r.all);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_ISOLATION, "users");
  // The install's polvo becomes the repository's; the host gets systemd, Docker and Sandcrab.
  writeFileSync(path.join(w.dir, "bin/polvo"), readFileSync(REPO_POLVO), { mode: 0o755 });
  rmSync(path.join(w.bin, "docker"));
  for (const [name, body] of Object.entries({ docker: S4_DOCKER, systemctl: S4_SYSTEMCTL, curl: S4_CURL }))
    writeFileSync(path.join(w.bin, name), body, { mode: 0o755 });
  writeFileSync(path.join(w.bin, "chown"), `#!/bin/bash\nprintf 'chown %s\\n' "$*" >>"$STUB_STATE/log"\n`, { mode: 0o755 });
  const served = path.join(w.state, "www/sandcrab/v0.1.0", path.basename(archive));
  mkdirSync(path.dirname(served), { recursive: true });
  cpSync(archive, served);
  writeFileSync(path.join(w.state, "up"), "users");
  // What Polvo makes in its host folders on its first real start (the stand-in's start does not).
  for (const d of ["repos", "checkouts", "scratch", "memory", "agent-home", "harness-state", "runs", "untrusted", "authority"])
    mkdirSync(path.join(w.root, "var/lib/polvo", d), { recursive: true });
  const polvo = (args) => {
    const p = spawnSync("/bin/bash", [path.join(w.dir, "bin/polvo"), ...args], {
      env: {
        PATH: `${w.bin}:${realTools()}`,
        HOME: w.home,
        TMPDIR: w.base,
        LANG: "C",
        STUB_STATE: w.state,
        STUB_ROOT: w.root,
        POLVO_INSTALL_TEST: "1",
        POLVO_NONINTERACTIVE: "1",
        POLVO_SANDBOX_ROOT: w.root,
        POLVO_SANDCRAB_WAIT: "2",
        POLVO_SANDCRAB_BASE_URL: "https://example.test/sandcrab",
      },
      encoding: "utf8",
      timeout: 60_000,
    });
    return { code: p.status, out: p.stdout, all: p.stdout + p.stderr };
  };
  const check = polvo(["sandbox", "check"]);
  assert.equal(check.code, 0, check.all);
  const on = polvo(["sandbox", "on", "--yes"]);
  assert.equal(on.code, 0, on.all);
  const env = envOf(path.join(w.dir, ".env"));
  assert.equal(env.POLVO_ISOLATION, "sandcrab");
  assert.equal(env.POLVO_SANDBOX_DIGEST, SANDBOX_DIGEST, "polvo read the pins from the installed install.sh");
  assert.equal(env.POLVO_SANDCRAB_VERSION, "0.1.0");
  // polvo took the Sandcrab files from where this script put them.
  assert.deepEqual(
    readFileSync(path.join(w.root, "etc/sandcrab/server.toml")),
    readFileSync(path.join(w.dir, "sandcrab/sandcrab-server.toml")),
  );
  assert.equal(readFileSync(path.join(w.state, "up"), "utf8"), "sandcrab");
});

test("S5: the user install is unchanged: the server flags are refused there, and root on macOS is still refused", () => {
  for (const args of [["--public-url", "polvo.example.com"], ["--pages-url", "https://x.example.com"], ["--sandbox", "yes"]]) {
    const w = world({ os: "Linux" });
    const r = run(w, ["--yes", "--no-open", ...args]);
    assert.equal(r.code, 2, `${args}: ${r.all}`);
    assert.doesNotMatch(log(w), MUTATING);
  }
  const w = world();
  writeFileSync(path.join(w.bin, "id"), `#!/bin/bash\ncase $1 in -u) echo 0 ;; *) echo root ;; esac\n`, { mode: 0o755 });
  const r = run(w, ["--yes", "--no-open"]);
  assert.equal(r.code, 2, r.all);
  assert.match(r.all, /do not run this as root or with sudo/);
});

// ── Pre-releases: prerelease-<version>, its signature, and the update helper ─────────────────

/** The branch a pre-release build is of in these tests: newer than this clone's VERSION. */
const PRE_XYZ = "9.0.0";
/** A pre-release build of this clone at <name> (polvo optionally replaced), committed in a git repository of its own, as prerelease.yml makes it: { root, version, out }. */
function preRelease(w, { name = "pre", polvoBody, n = 7, digest = DIGEST } = {}) {
  const root = path.join(w.state, `${name}-clone`);
  cpSync(path.join(ROOT, "deploy/workspace"), path.join(root, "deploy/workspace"), { recursive: true });
  cpSync(path.join(ROOT, "deploy/sandcrab"), path.join(root, "deploy/sandcrab"), { recursive: true });
  mkdirSync(path.join(root, "apps/api/src"), { recursive: true });
  cpSync(path.join(ROOT, "apps/api/src/compose.ts"), path.join(root, "apps/api/src/compose.ts"));
  if (polvoBody) writeFileSync(path.join(root, "deploy/workspace/polvo"), polvoBody, { mode: 0o755 });
  const git = (...a) => {
    const r = spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "build");
  const version = `${PRE_XYZ}-pre.${n}.g${git("rev-parse", "--short=12", "HEAD")}`;
  const out = path.join(w.state, "release", `prerelease-${version}`);
  mkdirSync(path.dirname(out), { recursive: true });
  const r = releaseAssets([version, digest, SANDBOX_DIGEST, out], root);
  assert.equal(r.status, 0, r.stderr);
  return { root, version, out };
}

test("release-assets takes a pre-release version only when its commit is the checkout's HEAD", () => {
  const w = world();
  const { root, version, out } = preRelease(w);
  assert.equal(keyValues(path.join(out, "install.sh")).DEFAULT_VERSION, version);
  const other = version.replace(/g[0-9a-f]{12}$/, "g0123456789ab");
  let r = releaseAssets([other, DIGEST, SANDBOX_DIGEST, path.join(w.base, "o1")], root);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /names commit 0123456789ab, but this checkout is at [0-9a-f]{12}/);
  assert.ok(!existsSync(path.join(w.base, "o1")));
  // Not a pre-release of the right shape, nor the API's version: refused as before.
  for (const v of [`${PRE_XYZ}-pre.0.g${version.slice(-12)}`, `${PRE_XYZ}-rc.1`, `${PRE_XYZ}-pre.7.g${version.slice(-12).toUpperCase()}`]) {
    r = releaseAssets([v, DIGEST, SANDBOX_DIGEST, path.join(w.base, "o2")], root);
    assert.equal(r.status, 1, `${v}: ${r.stderr}`);
    assert.match(r.stderr, /is not the clone's API_VERSION/);
  }
  // A copy that is no git checkout cannot prove its commit.
  const copy = path.join(w.base, "nogit");
  cpSync(root, copy, { recursive: true, filter: (p) => !p.includes(`${path.sep}.git`) });
  r = releaseAssets([version, DIGEST, SANDBOX_DIGEST, path.join(w.base, "o3")], copy);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /not a git checkout/);
});

test("a pre-release's install.sh fetches prerelease-<version>/ and checks its signature against prerelease.yml on its branch", async () => {
  const w = world();
  gh(w);
  const { version, out } = preRelease(w);
  writeFileSync(path.join(out, "SHA256SUMS.sigstore.json"), "{}");
  const [p1, p2] = await ports();
  const r = run(w, ["--yes", "--no-open", "--no-start", "--port", String(p1), "--pages-port", String(p2)], {
    cmd: path.join(out, "install.sh"),
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 0, r.all);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(log(w), new RegExp(`^curl .*https://example\\.test/rel/prerelease-${esc(version)}/SHA256SUMS$`, "m"));
  assert.match(log(w), new RegExp(`^curl .*https://example\\.test/rel/prerelease-${esc(version)}/SHA256SUMS\\.sigstore\\.json$`, "m"));
  assert.doesNotMatch(log(w), /example\.test\/rel\/v9\.0\.0/);
  assert.match(
    log(w),
    /^gh attestation verify \S+\/SHA256SUMS --repo polvera-org\/polvo-bot --bundle \S+ --signer-workflow polvera-org\/polvo-bot\/\.github\/workflows\/prerelease\.yml --source-ref refs\/heads\/v9\.0\.0 --deny-self-hosted-runners$/m,
  );
  assert.match(r.all, /signature verified: SHA256SUMS was signed by \.github\/workflows\/prerelease\.yml on the branch v9\.0\.0 of polvera-org\/polvo-bot/);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, version);
  // A release still checks image.yml on its tag (the M3 test covers it in full).
  assert.ok(existsSync(path.join(w.dir, "polvo-update.path")) && existsSync(path.join(w.dir, "polvo-update.service")));
});

test("a pre-release this install.sh does not anchor (an upgrade, --version) is refused when gh cannot check its signature, unless --allow-unverified", () => {
  // Anyone who can write to the repository can publish a prerelease-* release: no tag ruleset
  // covers it, so its signature is what tells a build of the branch from one made up.
  const w = world();
  const { version } = preRelease(w);
  const args = ["--yes", "--no-open", "--no-start", "--source", "release", "--version", version, "--digest", DIGEST];
  // No gh, then a gh with no attestation command: refused, nothing installed.
  let r = run(w, args, { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /a pre-release is installed only with its signature checked, and this machine cannot check it: gh 2\.49 or newer is needed/);
  assert.match(r.all, /give install\.sh --allow-unverified/);
  assert.ok(!existsSync(path.join(w.dir, "compose.yaml")));
  oldGh(w);
  r = run(w, args, { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /a pre-release is installed only with its signature checked/);
  assert.ok(!existsSync(path.join(w.dir, "compose.yaml")));
  // --allow-unverified: installed on the sums of its own install.sh, saying the signature was not checked.
  r = run(w, [...args, "--allow-unverified"], { extraEnv: RELEASE_ENV });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /NOT verified: this gh \(gh version 2\.45\.0\) has no attestation command/);
  assert.match(r.all, /match the checksums built into the release's own install\.sh and SHA256SUMS/);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, version);
});

test("a pre-release's own install.sh, the file the owner checked, installs without gh, saying the signature was not checked", async () => {
  const w = world();
  const { version, out } = preRelease(w);
  const [p1, p2] = await ports();
  const r = run(w, ["--yes", "--no-open", "--no-start", "--port", String(p1), "--pages-port", String(p2)], {
    cmd: path.join(out, "install.sh"),
    extraEnv: RELEASE_ENV,
  });
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /NOT verified: the GitHub CLI \(gh\) is not installed/);
  assert.match(r.all, /match the checksums built into this install\.sh and SHA256SUMS/);
  assert.equal(envOf(path.join(w.dir, ".env")).POLVO_VERSION, version);
});

test("a server install puts the polvo-update units in place, enables the path unit, and writes helper.env; a repair changes nothing", async () => {
  const w = serverWorld();
  const pa = await portArgs();
  let r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  for (const u of ["polvo-update.path", "polvo-update.service"]) {
    const f = path.join(w.root, "etc/systemd/system", u);
    assert.deepEqual(readFileSync(f), readFileSync(path.join(ROOT, "deploy/workspace", u)), u);
    assert.equal(mode(f), 0o644, u);
  }
  const l = log(w);
  assert.ok(l.indexOf("systemctl daemon-reload\n") >= 0 && l.indexOf("systemctl daemon-reload\n") < l.indexOf("systemctl enable --now polvo-update.path\n"), l);
  // The service at boot too (no --now: it runs when the path unit starts it).
  assert.match(l, /^systemctl enable polvo-update\.service$/m);
  const helperEnv = path.join(w.root, "var/lib/polvo-update/helper.env");
  assert.equal(readFileSync(helperEnv, "utf8"), "schema=1\nchannel=1\nrepo=polvera-org/polvo-bot\n");
  assert.equal(mode(helperEnv), 0o644);
  assert.equal(mode(path.join(w.root, "var/lib/polvo-update")), 0o755);
  // Before the start: polvo update-request would read a stack's install that exists.
  assert.ok(l.indexOf("systemctl enable --now polvo-update.path") < l.indexOf("polvo start"), l);
  clearLog(w);
  r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  assert.doesNotMatch(log(w), /^systemctl daemon-reload$/m);
  assert.match(log(w), /^systemctl enable --now polvo-update\.path$/m);
  // A unit that cannot be enabled: no helper.env, one warning; the install goes on.
  writeFileSync(path.join(w.state, "systemctl-fail"), "enable --now polvo-update.path");
  r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /the polvo-update units could not be enabled .*updating from the app is off/);
  assert.ok(!existsSync(helperEnv));
});

test("a server without systemd gets no units and no helper.env, with one warning; a dry run changes nothing", async () => {
  const w = serverWorld({ systemd: false });
  const pa = await portArgs();
  let r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /no systemd here, so updating from the app is off; upgrade on the server: sudo polvo upgrade/);
  assert.ok(!existsSync(path.join(w.root, "etc/systemd/system/polvo-update.path")));
  assert.ok(!existsSync(path.join(w.root, "var/lib/polvo-update/helper.env")));
  assert.doesNotMatch(log(w), /^systemctl /m);
  const d = serverWorld();
  r = srv(d, ["--dry-run", ...pa]);
  assert.equal(r.code, 0, r.all);
  assert.ok(!existsSync(path.join(d.root, "etc/systemd/system/polvo-update.path")));
  assert.doesNotMatch(log(d), /^systemctl /m);
});

test("a status folder on another filesystem than /var/lib/polvo gets no units and no helper.env, with one warning: update-request would refuse every request", async () => {
  const w = serverWorld();
  // stat -c %d: /var/lib/polvo on device 1, /var/lib/polvo-update on the device in stat-upd-dev.
  writeFileSync(
    path.join(w.bin, "stat"),
    `#!/bin/bash\n[ "$1 $2 $3" = "-c %d --" ] || exit 1\ncase $4 in\n  */var/lib/polvo) echo 1 ;;\n  */var/lib/polvo-update) cat "$STUB_STATE/stat-upd-dev" ;;\n  *) exit 1 ;;\nesac\n`,
    { mode: 0o755 },
  );
  writeFileSync(path.join(w.state, "stat-upd-dev"), "2\n");
  const pa = await portArgs();
  const helperEnv = path.join(w.root, "var/lib/polvo-update/helper.env");
  let r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /\/var\/lib\/polvo-update is on another filesystem than \/var\/lib\/polvo, so updating from the app is off; upgrade on the server: sudo polvo upgrade/);
  assert.ok(!existsSync(helperEnv));
  assert.ok(!existsSync(path.join(w.root, "etc/systemd/system/polvo-update.path")));
  assert.doesNotMatch(log(w), /^systemctl enable .*polvo-update/m);
  // On the same filesystem: the units and helper.env, as on any server.
  writeFileSync(path.join(w.state, "stat-upd-dev"), "1\n");
  clearLog(w);
  r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), /^systemctl enable --now polvo-update\.path$/m);
  assert.ok(existsSync(helperEnv));
  // Moved to a disk of its own later: the helper.env of before is removed.
  writeFileSync(path.join(w.state, "stat-upd-dev"), "2\n");
  r = srv(w, pa);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /is on another filesystem than \/var\/lib\/polvo, so updating from the app is off/);
  assert.ok(!existsSync(helperEnv));
});

/** The server stand-in as a polvo that knows pre-releases (release_tag), logging how it was run. */
const POLVO_STANDIN_PRE = POLVO_STANDIN.replace(
  "case $1 in\n",
  'release_tag() { :; }\n[ "$1" != upgrade ] || printf \'bridge self=%s home=%s installer=%s\\n\' "$0" "${POLVO_HOME-}" "${POLVO_UPGRADE_INSTALLER-}" >>"$S/log"\ncase $1 in\n',
);

test("first switch: a 0.4.0-style server (its polvo predates pre-releases) runs the pre-release's install.sh, which hands the upgrade to its own checked polvo and install.sh", async () => {
  const w = serverWorld();
  assert.equal(srv(w, await portArgs()).code, 0);
  assert.ok(!readFileSync(path.join(w.dir, "bin/polvo"), "utf8").includes("release_tag() {"), "the installed stand-in must look old");
  const { version, out } = preRelease(w, { polvoBody: POLVO_STANDIN_PRE });
  clearLog(w);
  let r = srv(w, [], { cmd: path.join(out, "install.sh") });
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(l, new RegExp(`^polvo upgrade ${esc(version)} --digest ${DIGEST}$`, "m"));
  const m = l.match(/^bridge self=(\S+) home=(\S+) installer=(\S+)$/m);
  assert.ok(m, l);
  assert.equal(m[2], w.dir);
  assert.equal(path.dirname(m[1]), path.dirname(m[3]));
  assert.match(path.basename(path.dirname(m[1])), /^\.bridge\./);
  assert.equal(path.dirname(path.dirname(m[1])), w.dir);
  assert.match(l, new RegExp(`^curl .*example\\.test/rel/prerelease-${esc(version)}/polvo$`, "m"));
  assert.deepEqual(readdirSync(w.dir).filter((f) => f.startsWith(".bridge.")), [], "the bridge folder was left");
  assert.match(r.all, /the installed polvo predates pre-releases/);
  // A changed polvo on the release is refused before anything runs.
  writeFileSync(path.join(out, "polvo"), `${POLVO_STANDIN_PRE}\n# changed\n`);
  clearLog(w);
  r = srv(w, [], { cmd: path.join(out, "install.sh") });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /polvo does not match the checksum built into this install\.sh/);
  assert.doesNotMatch(log(w), /^polvo upgrade/m);
  // An installed polvo that knows pre-releases runs the upgrade itself, as for a release.
  writeFileSync(path.join(w.dir, "bin/polvo"), POLVO_STANDIN_PRE, { mode: 0o700 });
  const fresh = preRelease(w, { name: "pre2", polvoBody: POLVO_STANDIN_PRE, n: 8 });
  clearLog(w);
  r = srv(w, [], { cmd: path.join(fresh.out, "install.sh") });
  assert.equal(r.code, 0, r.all);
  assert.match(log(w), new RegExp(`^bridge self=${esc(path.join(w.dir, "bin/polvo"))} home=\\S* installer=$`, "m"));
});

/** A `run: |` block of a named step in prerelease.yml, run as GitHub runs a `shell: bash` step, with a stub gh. */
function preStep(name, { gh, env }) {
  const yml = readFileSync(path.join(ROOT, ".github/workflows/prerelease.yml"), "utf8");
  const m = yml.match(new RegExp(`- name: ${name}\\n[\\s\\S]*?\\n {8}run: \\|\\n((?: {10}.*\\n|\\n)+)`));
  assert.ok(m, `the step ${name} has no run block`);
  const script = m[1]
    .split("\n")
    .map((l) => l.slice(10))
    .join("\n");
  const base = mkdtempSync(path.join(TMP, "pre-step-"));
  const bin = path.join(base, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), gh(base), { mode: 0o755 });
  const r = spawnSync("/bin/bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    env: {
      PATH: `${bin}:${realTools()}`,
      RUNNER_TEMP: base,
      GITHUB_STEP_SUMMARY: path.join(base, "summary"),
      GITHUB_REPOSITORY: "polvera-org/polvo-bot",
      IMAGE: "ghcr.io/polvera-org/polvo",
      TEMPLATE: "ghcr.io/polvera-org/polvo-isolation",
      ...env(base),
    },
    encoding: "utf8",
  });
  const logFile = path.join(base, "gh.log");
  return { ...r, base, gh: existsSync(logFile) ? readFileSync(logFile, "utf8") : "" };
}

test("prerelease.yml creates prerelease-<version> on the commit, as a pre-release that is never latest, with the warning and both install commands", () => {
  const version = "0.5.0-pre.1287.g3f2a9c1b7d04";
  const sha = "3f2a9c1b7d04" + "0".repeat(28);
  const r = preStep("Create the pre-release", {
    gh: (base) => `#!/bin/bash\nprintf '%s\\n' "$*" >>"${base}/gh.log"\nfor a; do [ "$p" = --notes-file ] && cp "$a" "${base}/notes"; p=$a; done\n`,
    env: (base) => {
      mkdirSync(path.join(base, "release"));
      writeFileSync(path.join(base, "release/SHA256SUMS"), `${"0".repeat(64)}  install.sh\n`);
      writeFileSync(path.join(base, "release/install.sh"), "");
      return { VERSION: version, BUILD: "3f2a9c1b7d04", BRANCH: "v0.5.0", SHA: sha, DIGEST, SANDBOX_DIGEST, BUNDLE: "" };
    },
  });
  assert.equal(r.status, 0, r.stderr);
  const call = r.gh.trim();
  assert.match(call, new RegExp(`^release create prerelease-${version.replace(/\./g, "\\.")} --repo polvera-org/polvo-bot --target ${sha} --prerelease --latest=false `));
  assert.doesNotMatch(call, /--draft|--verify-tag/);
  const notes = readFileSync(path.join(r.base, "notes"), "utf8");
  assert.match(notes, /Pre-releases contain in-flight features that are guaranteed to introduce more bugs to your experience\. Stick to the official releases if you want the most stable version of Polvo\./);
  assert.ok(notes.includes("sudo polvo upgrade --branch v0.5.0 --sha 3f2a9c1b7d04"), notes);
  assert.ok(notes.includes(`releases/download/prerelease-${version}/install.sh`), notes);
  assert.ok(notes.includes("--signer-workflow polvera-org/polvo-bot/.github/workflows/prerelease.yml --source-ref refs/heads/v0.5.0"), notes);
  assert.ok(notes.includes(DIGEST) && notes.includes(SANDBOX_DIGEST), notes);
});

// The step runs on the job's ubuntu-24.04 runner: bash 5 (a Mac's /bin/bash 3.2 cannot parse its
// `case` inside `$(…)`) and GNU date (`date -d`).
test("prerelease.yml's prune keeps the newest 5 builds per branch, none 14 days after the release, and deletes their images", { skip: process.platform !== "linux" && "a step of an ubuntu-24.04 job (bash 5, GNU date)" }, () => {
  const day = 86_400_000;
  const iso = (ms) => new Date(Date.now() - ms).toISOString().replace(/\.\d+Z$/, "Z");
  const pre = (xyz, n) => `prerelease-${xyz}-pre.${n}.g${n.toString(16).padStart(12, "0")}`;
  // 0.5.0: 7 builds, not released; 0.4.0: 2 builds, released 20 days ago; 0.6.0: 1, released 3 days ago.
  const tags = [
    ...[11, 3, 9, 5, 7, 2, 10].map((n) => pre("0.5.0", n)),
    pre("0.4.0", 1),
    pre("0.4.0", 4),
    pre("0.6.0", 1),
    "v0.4.0",
    "v0.4.0-rc.1",
    "prerelease-junk",
  ];
  const gh = (base) => String.raw`#!/bin/bash
printf '%s\n' "$*" >>"${base}/gh.log"
case "$*" in
  "api --paginate repos/polvera-org/polvo-bot/releases?per_page=100 --jq .[].tag_name") printf '%s\n' ${tags.join(" ")} ;;
  "api repos/polvera-org/polvo-bot/releases/tags/v0.4.0 --jq .published_at") echo "${iso(20 * day)}" ;;
  "api repos/polvera-org/polvo-bot/releases/tags/v0.6.0 --jq .published_at") echo "${iso(3 * day)}" ;;
  "api repos/polvera-org/polvo-bot/releases/tags/"*) echo '{"message":"Not Found"}' >&2; exit 1 ;;
  "release delete "*) exit 0 ;;
  "api --paginate orgs/polvera-org/packages/container/polvo/versions"*) echo 101 ;;
  "api --paginate orgs/polvera-org/packages/container/polvo-isolation/versions"*) echo "denied" >&2; exit 1 ;;
  "api -X DELETE "*) exit 0 ;;
esac
`;
  const r = preStep("Prune old pre-releases", { gh, env: () => ({ GH_TOKEN: "x", OWNER: "polvera-org", KEEP: "5", FINAL_DAYS: "14" }) });
  assert.equal(r.status, 0, r.stderr);
  const deleted = [...r.gh.matchAll(/^release delete (\S+) --repo polvera-org\/polvo-bot --cleanup-tag --yes$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(deleted, [pre("0.4.0", 1), pre("0.4.0", 4), pre("0.5.0", 2), pre("0.5.0", 3)].sort());
  assert.match(r.gh, /^api -X DELETE orgs\/polvera-org\/packages\/container\/polvo\/versions\/101$/m);
  // A package that does not grant the repository Admin: a warning, the image kept, the step green.
  assert.match(r.stdout, /::warning::cannot list the versions of the package polvo-isolation/);
});

test("first switch: the bridge runs the very install.sh the owner checked and ran, never a second download; piped, it asks for the file first", async () => {
  const w = serverWorld();
  assert.equal(srv(w, await portArgs()).code, 0);
  const { version, out } = preRelease(w, { polvoBody: POLVO_STANDIN_PRE });
  // The checked file, run from disk; the release's install.sh on the server is then changed, its
  // stamped lines kept: the bridge never fetches it.
  const checked = path.join(w.base, "checked-install.sh");
  cpSync(path.join(out, "install.sh"), checked);
  writeFileSync(path.join(out, "install.sh"), `${readFileSync(checked, "utf8")}\nprintf 'TAMPERED %s\\n' "$*" >>"$STUB_STATE/log"\n`);
  clearLog(w);
  let r = srv(w, [], { cmd: checked });
  assert.equal(r.code, 0, r.all);
  const l = log(w);
  assert.doesNotMatch(l, /^TAMPERED /m);
  assert.doesNotMatch(l, new RegExp(`^curl .*prerelease-${version.replace(/[.]/g, "\\.")}/install\\.sh$`, "m"));
  const m = l.match(/^bridge self=\S+ home=\S+ installer=(\S+)$/m);
  assert.ok(m, l);
  // Piped (curl … | sudo bash): no file to hand over, so it stops and says to download it first.
  clearLog(w);
  r = srv(w, [], { cmd: checked, piped: true, cwd: w.base });
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /download install\.sh first \(curl -fsSLO \S+\/prerelease-\S+\/install\.sh\) and run sudo bash install\.sh/);
  assert.doesNotMatch(log(w), /^polvo upgrade|^bridge /m);
});

test("install.sh runs with no HOME, as under the polvo-update service: it takes the user's home", () => {
  const r = spawnSync("/bin/bash", [INSTALL, "--help"], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C" },
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.doesNotMatch(r.stderr, /HOME: unbound variable/);
  assert.equal(r.status, 0, r.stderr);
});
