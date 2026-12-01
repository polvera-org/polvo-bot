#!/usr/bin/env bash
# install.sh: install polvo on a Mac or a Linux machine, in a container, isolated; or repair,
# upgrade or remove that install. README.md in this folder, "Install", explains each step; the
# design is docs/plans/workspace-container.design.md, sections 8 and 14. Read this file before you
# run it.
#
#   ./install.sh                      asks before anything that changes your machine
#   ./install.sh --dry-run            prints every action and changes nothing
#   ./install.sh --postgres           a new install on Postgres instead of SQLite (the default)
#   ./install.sh --yes --no-open      unattended. --yes answers the questions about polvo's own
#                                     files and ports; it never installs a container runtime
#                                     (that needs --install-runtime=<choice>). It deletes data only
#                                     together with --uninstall --delete-data, which is the ask
#   ./install.sh --uninstall [--delete-data]
#   ./install.sh --project <name> --delete-orphan-volumes   volumes a removed install left behind
#   ./install.sh --help               every flag
#
# Steps: platform, tools, runtime (detect; install only with your yes), compose, resources, dir,
# files, ports, config, secrets, image, volumes, start, verify, open. With --json, each step prints
# one JSON line on stdout ({"step":..,"status":..,"message":..}) and everything else goes to
# stderr, so a GUI can follow along.
#
# On your machine it only ever writes: the install dir (default ~/.polvo, mode 0700), its Docker
# volumes (data and harness; a third for the database with --postgres) and the containers of its own Compose project, each labelled with this install's
# id (org.polvera.polvo.install=<POLVO_INSTALL_ID in .env>). A project, network or volume of that
# name it did not create is never adopted, stopped or removed: it stops with exit 6 instead, and
# --project <name> picks other names. It never: changes your current
# Docker context (`docker context use`), edits ~/.docker/config.json, ~/.ssh/config or a shell rc
# file, installs a second runtime next to one you have, starts, stops or upgrades a runtime it did
# not install, adds you to the `docker` group, runs sudo without your yes, or prints a secret.
#
# Run it as yourself, not root or sudo (--allow-root overrides). POLVO_TTY and POLVO_NONINTERACTIVE
# are hooks for its tests: POLVO_TTY (a file of answers) counts only with POLVO_INSTALL_TEST=1, and
# POLVO_NONINTERACTIVE=1 only ever turns the questions off.
#
# Exit codes: 0 done; 1 failed; 2 bad usage; 3 no usable runtime (none, declined, or not running);
# 4 a runtime was installed and needs a step of yours (licence, group, login) before a re-run;
# 5 the isolation check failed (the stack was stopped, or the message says to stop it); 6 the Compose project or a volume of that
# name exists on the runtime and is not this install's (choose --project).
set -euo pipefail
umask 077

# ── Settings a release or the owner changes ─────────────────────────────────────────────────
# The version a release installs, the image digest it pins and the sha256 of every other file it
# ships: a release's install.sh has all three stamped in by release-assets.sh (run by
# .github/workflows/image.yml). In a clone they stay as below, and API_VERSION in
# apps/api/src/compose.ts is the version.
DEFAULT_VERSION=0.1.0
DEFAULT_DIGEST=
RELEASE_SUMS=""
DEFAULT_IMAGE=ghcr.io/polvera-org/polvo
# For a sandboxed install (issue #73), also stamped by release-assets.sh and empty in a clone: the
# sandbox template image's digest (the `base` stage of Dockerfile, linux/amd64, published by the
# same workflow), and the Sandcrab release it runs on, from deploy/sandcrab/sandcrab.pin (x86_64
# Linux only). SANDCRAB_FILES are the Sandcrab files a release ships, as
# <asset name>=<path in deploy/sandcrab/>; RELEASE_SUMS and SHA256SUMS cover them too.
# shellcheck disable=SC2034 # read by the server mode and by `polvo upgrade` (#73), not yet here
{
DEFAULT_SANDBOX_IMAGE=ghcr.io/polvera-org/polvo-isolation
DEFAULT_SANDBOX_DIGEST=
SANDCRAB_VERSION=
SANDCRAB_ARCHIVE=
SANDCRAB_SHA256=
SANDCRAB_FILES="sandcrab-server.toml=server.toml sandcrab-server.service=sandcrab-server.service sandcrab-polvo.conf=polvo.conf sandcrab-template.toml=templates/polvo/sandcrab.toml"
}
# Release assets live at <base>/v<version>/<file>, with SHA256SUMS and its signature bundle
# SHA256SUMS.sigstore.json beside them (a GitHub artifact attestation made by the workflow below,
# on the tag v<version>). With the GitHub CLI (gh) present the signature is checked; without it the
# installer says so. Setting POLVO_RELEASE_BASE_URL fetches from elsewhere (tests, mirrors): the
# embedded sums and the signature still apply.
RELEASE_BASE_URL=${POLVO_RELEASE_BASE_URL:-https://github.com/polvera-org/polvo-bot/releases/download}
RELEASE_REPO=polvera-org/polvo-bot
RELEASE_WORKFLOW=.github/workflows/image.yml
# Owner decision D4, still open: what to install on a Mac with no container runtime.
#   auto            Colima when Homebrew is there (free, no GUI, no password), else Docker Desktop
#   colima          always Colima (needs Homebrew)
#   docker-desktop  always Docker Desktop (its licence: free under 250 employees and $10M revenue)
# --install-runtime=<choice> overrides it for one run.
MAC_RUNTIME_DEFAULT=auto
COMPOSE_MIN=2.17.0
COLIMA_PROFILE=polvo
GET_DOCKER_URL=https://get.docker.com
DESKTOP_URL=https://docs.docker.com/desktop/setup/install/mac-install/
ROOTLESS_URL=https://docs.docker.com/engine/security/rootless/
PG_IMAGE_DEFAULT=pgvector/pgvector:0.8.0-pg17
# The Compose project when --project is not given. Not `polvo`: that is the name of a hand-run
# stack in a folder called polvo (the old homelab's among them), and its volume polvo_pgdata would
# be <project>_pgdata here.
PROJECT_DEFAULT=polvo-ws
# Every container, network and volume this install creates carries this label, with the install's
# own random id as its value (POLVO_INSTALL_ID in .env).
INSTALL_LABEL=org.polvera.polvo.install
# Volumes also carry the install dir they were made for, so a later run can tell that install is
# gone (--delete-orphan-volumes).
DIR_LABEL=org.polvera.polvo.dir
# What an install dir holds, and where each comes from in a clone.
SHIPPED_FILES="compose.yaml compose.postgres.yaml compose.sandcrab.yaml compose.voice.yaml seccomp.json env.example postgres.env.example test-postgres.env.example polvo install.sh backup.sh restore.sh"

# ── Output ──────────────────────────────────────────────────────────────────────────────────
JSON=0
DRY=0
# fd 3 is the original stdout: the JSON lines go there. With --json, stdout is sent to stderr
# (after the flags are read), so nothing else, not even a command's own output, lands among them.
exec 3>&1
human() { printf '%s\n' "$*"; }
json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\t\n' '  '; }
# step <name> <start|ok|skip|warn|ask|fail|finished> <message>
step() {
  case "$DRY:$2" in 1:ok | 1:finished) set -- "$1" "$2" "(dry run, not done) $3" ;; esac
  if [ "$JSON" -eq 1 ]; then
    printf '{"step":"%s","status":"%s","message":"%s"}\n' "$1" "$2" "$(json_str "$3")" >&3
  fi
  case $2 in
    start) human "==> $3" ;;
    warn) human "    WARN: $3" ;;
    fail) human "    FAILED: $3" ;;
    *) human "    $3" ;;
  esac
}
note() { human "    $*"; }
CUR_STEP=setup
fail() {
  step "$CUR_STEP" fail "$1"
  exit "${2:-1}"
}
usage_fail() {
  printf 'install.sh: %s (install.sh --help)\n' "$1" >&2
  exit 2
}

# Runs a command that changes something, or only prints it with --dry-run.
run() {
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would run: $*"
    return 0
  fi
  "$@"
}

have() { command -v "$1" >/dev/null 2>&1; }

# ── Questions ───────────────────────────────────────────────────────────────────────────────
YES=0
# The test hook POLVO_TTY stands in for the terminal only under POLVO_INSTALL_TEST=1: an answer in
# a file must never pass for your yes (ask_explicit) in a real run.
TTY=/dev/tty
TEST_TTY=""
if [ "${POLVO_INSTALL_TEST:-}" = 1 ] && [ -n "${POLVO_TTY:-}" ]; then
  TTY=$POLVO_TTY
  TEST_TTY=1
fi
interactive() {
  [ "$JSON" -eq 0 ] || return 1
  [ -z "${POLVO_NONINTERACTIVE:-}" ] || return 1
  [ -z "$TEST_TTY" ] || return 0
  [ -t 2 ] && { : </dev/tty; } 2>/dev/null
}
# ask <question>: yes with --yes; else the answer typed on the terminal; no terminal: no.
ask() {
  local answer
  [ "$YES" -eq 1 ] && return 0
  interactive || return 1
  printf '%s [y/N] ' "$1" >&2
  read -r answer <"$TTY" || answer=""
  case $answer in y | Y | yes | Yes) return 0 ;; esac
  return 1
}
# ask_explicit <question>: like ask, but --yes does not count.
ask_explicit() {
  local answer
  interactive || return 1
  printf '%s [y/N] ' "$1" >&2
  read -r answer <"$TTY" || answer=""
  case $answer in y | Y | yes | Yes) return 0 ;; esac
  return 1
}

# ── Flags ───────────────────────────────────────────────────────────────────────────────────
DIR=${POLVO_HOME:-$HOME/.polvo}
VERSION=""
DIGEST=""
DIGEST_SET=0
IMAGE=""
PROJECT=""
PORT=""
PAGES_PORT=""
SUBNET=""
INSTALL_RUNTIME=""
SOURCE_ARG=""
NO_OPEN=0
NO_START=0
FROM_UPGRADE=0
WAIT_RUNTIME=""
UNINSTALL=0
DELETE_DATA=0
ORPHANS=0
POSTGRES=0
ALLOW_ROOT=0
ALLOW_UNPINNED=0
ALLOW_UNVERIFIED=0

usage() {
  cat <<'EOF'
install.sh: install, repair, upgrade or remove polvo in a container (deploy/workspace/README.md).

  --dir <path>              install dir (default ~/.polvo; POLVO_HOME sets it too)
  --version <v>             polvo version (default: the clone's, or this release's)
  --digest sha256:<hex>     pin the image to this digest (from the release notes; a release's
                            install.sh has its own version's built in)
  --image <name>            image name (default ghcr.io/polvera-org/polvo)
  --project <name>          Compose project name (default polvo-ws); volumes are <name>_data,
                            <name>_harness, <name>_pgdata. A project or volume of that name
                            that this install did not create is refused (exit 6)
  --port <n>                host port of the app on 127.0.0.1 (default 4420)
  --pages-port <n>          host port of published pages on 127.0.0.1 (default 4430)
  --subnet <a.b.c.0/24>     the stack's bridge network (default 172.30.44.0/24)
  --postgres                a new install on Postgres (compose.postgres.yaml, postgres.env, the
                            volume <name>_pgdata) instead of SQLite in the data volume, the
                            default. An existing install keeps the database it has
  --install-runtime=<x>     with no runtime present, install: colima or docker-desktop (macOS),
                            get-docker (Linux), or none. This is your consent; --yes is not.
  --wait-runtime[=<secs>]   when the runtime is installed but not running, wait for it (300 s)
  --source <clone|release>  where the files come from: a clone's root folder, or "release"
                            (POLVO_RELEASE_BASE_URL/v<version>/). Default: the clone when this
                            file is that clone's own deploy/workspace/install.sh, else what the
                            install recorded, else release. Piped (curl | bash) or downloaded,
                            it is release unless you give --source <clone>
  --yes, -y                 answer yes to questions about polvo's own files and ports
  --dry-run                 print every action; change nothing
  --no-open                 do not open the browser at the end
  --no-start                write files and settings only
  --json                    one JSON line per step on stdout; no questions (use the flags)
  --uninstall               stop and remove the containers (volumes and dir kept)
  --delete-data             with --uninstall: also delete the volumes that carry this
                            install's label (asks you to type "delete"; --yes is that answer)
  --delete-orphan-volumes   delete the volumes of --project's names that a removed polvo
                            install left (its folder gone, none of its containers left). Only
                            volumes with a polvo install label; names them and asks you to type
                            "delete" (--yes is that answer). Nothing else runs
  --allow-unpinned          release install with no image digest (the tag could be moved)
  --allow-unverified        release install although gh could not check its signature
  --allow-root              run as root anyway (refused by default: the install lands in your
                            HOME, and must be yours)
EOF
  exit 0
}

while [ $# -gt 0 ]; do
  opt=$1
  val=""
  case $opt in
    --*=*)
      val=${opt#*=}
      opt=${opt%%=*}
      ;;
  esac
  case $opt in
    --dir | --version | --digest | --image | --project | --port | --pages-port | --subnet | --source | --install-runtime)
      if [ -z "$val" ]; then
        [ $# -ge 2 ] || usage_fail "$opt needs a value"
        val=$2
        shift
      fi
      ;;
  esac
  case $opt in
    --dir) DIR=$val ;;
    --version) VERSION=$val ;;
    --digest)
      DIGEST=$val
      DIGEST_SET=1
      ;;
    --image) IMAGE=$val ;;
    --project) PROJECT=$val ;;
    --port) PORT=$val ;;
    --pages-port) PAGES_PORT=$val ;;
    --subnet) SUBNET=$val ;;
    --source) SOURCE_ARG=$val ;;
    --install-runtime) INSTALL_RUNTIME=$val ;;
    --wait-runtime) WAIT_RUNTIME=${val:-300} ;;
    --yes | -y) YES=1 ;;
    --dry-run) DRY=1 ;;
    --no-open) NO_OPEN=1 ;;
    --no-start) NO_START=1 ;;
    --from-upgrade) FROM_UPGRADE=1 ;;
    --json) JSON=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --delete-data) DELETE_DATA=1 ;;
    --delete-orphan-volumes) ORPHANS=1 ;;
    --postgres) POSTGRES=1 ;;
    --allow-root) ALLOW_ROOT=1 ;;
    --allow-unpinned) ALLOW_UNPINNED=1 ;;
    --allow-unverified) ALLOW_UNVERIFIED=1 ;;
    -h | --help) usage ;;
    *) usage_fail "unknown option $1" ;;
  esac
  shift
done
[ "$JSON" -eq 0 ] || exec 1>&2
[ "$ORPHANS" -eq 0 ] || [ "$UNINSTALL" -eq 0 ] || usage_fail "--delete-orphan-volumes is a command of its own; not with --uninstall"

case $INSTALL_RUNTIME in "" | colima | docker-desktop | get-docker | none) ;; *) usage_fail "--install-runtime is colima, docker-desktop, get-docker or none" ;; esac
case $WAIT_RUNTIME in "" | *[!0-9]*) [ -z "$WAIT_RUNTIME" ] || usage_fail "--wait-runtime takes seconds" ;; esac
for p in "$PORT" "$PAGES_PORT"; do
  case $p in "") ;; *[!0-9]*) usage_fail "a port is a number" ;; *) [ "$p" -ge 1024 ] && [ "$p" -le 65535 ] || usage_fail "ports must be 1024-65535" ;; esac
done
case $PROJECT in "") ;; *[!a-z0-9_-]* | [!a-z0-9]*) usage_fail "--project: lower-case letters, digits, '-' and '_', starting with a letter or digit" ;; esac
[ -z "$DIGEST" ] || [[ $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]] || usage_fail "--digest is sha256:<64 hex>"
# Every value below ends up in .env (one KEY=value line each) or in a URL: nothing but the
# characters each one needs.
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
[ -z "$VERSION" ] || [[ $VERSION =~ $VERSION_RE ]] || usage_fail "--version is like 1.2.3 or 1.2.3-rc.1"
[ -z "$IMAGE" ] || [[ $IMAGE =~ ^[a-z0-9][a-z0-9.:/_-]*$ ]] || usage_fail "--image: lower-case letters, digits and . : / _ - only, like ghcr.io/polvera-org/polvo"
if [ -n "$SUBNET" ]; then
  [[ $SUBNET =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.0/24$ ]] &&
    [ "${BASH_REMATCH[1]}" -le 255 ] && [ "${BASH_REMATCH[2]}" -le 255 ] && [ "${BASH_REMATCH[3]}" -le 255 ] ||
    usage_fail "--subnet is a /24 ending in .0/24, like 172.30.50.0/24"
fi
case $DIR in *[[:cntrl:]]*) usage_fail "--dir has a control character in it" ;; esac
case $DIR in /*) ;; *) DIR=$PWD/$DIR ;; esac
DIR=${DIR%/}

# m8: as yourself. Under sudo the install would be root's, in your HOME.
if [ "$(id -u)" -eq 0 ] && [ "$ALLOW_ROOT" -eq 0 ]; then
  usage_fail "do not run this as root or with sudo: polvo installs into your HOME as you, and asks for sudo itself when it needs it (only to install Docker on Linux, after your yes). To install as root anyway: --allow-root"
fi
if [ -e "$DIR" ] && [ ! -O "$DIR" ]; then
  usage_fail "$DIR belongs to another user; run this as that user, or choose another --dir"
fi

# Temp paths, removed on any exit. Each trap expands its variable when it fires.
STAGE=""
SECRETS_STAGE=""
GD_TMP=""
LOCK=""
cleanup() {
  [ -z "$STAGE" ] || rm -rf -- "$STAGE"
  [ -z "$SECRETS_STAGE" ] || rm -rf -- "$SECRETS_STAGE"
  [ -z "$GD_TMP" ] || rm -rf -- "$GD_TMP"
  [ -z "$LOCK" ] || rm -rf -- "$LOCK"
}
trap cleanup EXIT

# ── Small helpers ───────────────────────────────────────────────────────────────────────────
kv_get() {
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}
# kv_set <file> <key> <value>: replace the key's line or append it; never for secrets.
kv_set() {
  local tmp=$1.tmp.$$
  case $3 in *[[:cntrl:]]*) fail "refusing to write $2 with a control character (a newline would add lines to $1)" ;; esac
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would set $2=$3 in $1"
    return 0
  fi
  if [ -f "$1" ]; then
    awk -v k="$2" -v v="$3" 'index($0, k "=") == 1 { if (!d) { print k "=" v; d = 1 }; next } { print } END { if (!d) print k "=" v }' "$1" >"$tmp"
  else
    printf '%s=%s\n' "$2" "$3" >"$tmp"
  fi
  chmod 0600 "$tmp"
  mv "$tmp" "$1"
}
sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
file_sig() { if [ -f "$1" ]; then sha256_of "$1"; else echo absent; fi; }
# version_ge <a> <b>: a >= b, for dotted numbers; a leading v and a -suffix are ignored.
version_ge() {
  local a=${1#v} b=${2#v} i x y
  a=${a%%[-+]*}
  b=${b%%[-+]*}
  for i in 1 2 3; do
    x=$(printf '%s' "$a" | cut -d. -f"$i")
    y=$(printf '%s' "$b" | cut -d. -f"$i")
    x=${x:-0}
    y=${y:-0}
    case $x$y in *[!0-9]*) return 1 ;; esac
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
  done
  return 0
}
port_busy() { (exec 5<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }

# ── 1. Platform ─────────────────────────────────────────────────────────────────────────────
OS=""
ARCH=""
check_platform() {
  CUR_STEP=platform
  step platform start "Checking this machine"
  case $(uname -s) in
    Darwin) OS=macos ;;
    Linux) OS=linux ;;
    *) fail "$(uname -s) is not supported: polvo installs on macOS and Linux (Windows is planned)" ;;
  esac
  case $(uname -m) in
    arm64 | aarch64) ARCH=arm64 ;;
    x86_64 | amd64) ARCH=amd64 ;;
    *) fail "the $(uname -m) processor is not supported (arm64 and amd64 only)" ;;
  esac
  step platform ok "$OS $ARCH"
}

check_tools() {
  local t missing=""
  CUR_STEP=tools
  for t in curl openssl tar awk sed grep mktemp; do have "$t" || missing="$missing $t"; done
  have sha256sum || have shasum || missing="$missing sha256sum"
  [ -z "$missing" ] || fail "missing tools:$missing (install them, then run this again)"
  step tools ok "curl, openssl, tar and friends are here"
}

# ── 2. The runtime ──────────────────────────────────────────────────────────────────────────
RT_CLI=""
RT_CONTEXT=""
RT_HOST=""
RT_COMPOSE=""
RT_COMPOSE_VERSION=""
RT_KIND=""
RT_OWNED=""
RT_ROOTLESS=0
RT_MEM=0
RT_NCPU=0
STOPPED_HINT=""

run_rt() {
  local a
  a=(-u COMPOSE_PROJECT_NAME -u COMPOSE_FILE -u COMPOSE_PROFILES -u COMPOSE_ENV_FILES)
  if [ -n "$RT_HOST" ]; then
    a+=(-u DOCKER_CONTEXT "DOCKER_HOST=$RT_HOST" "CONTAINER_HOST=$RT_HOST")
  elif [ -n "$RT_CONTEXT" ]; then
    a+=(-u DOCKER_HOST -u CONTAINER_HOST "DOCKER_CONTEXT=$RT_CONTEXT")
  fi
  env "${a[@]}" "$@"
}
rt() { run_rt "$RT_CLI" "$@"; }

# Reads the server's facts into RT_*; returns 1 when it does not answer.
probe_server() {
  local line os name secopts
  if [ "$RT_CLI" = podman ]; then
    line=$(rt info --format '{{.Host.Distribution.Distribution}}|{{.Host.Hostname}}|{{.Version.Version}}|{{.Host.MemTotal}}|{{.Host.CPUs}}|{{.Host.Security.Rootless}}' 2>/dev/null) || return 1
  else
    line=$(rt info --format '{{.OperatingSystem}}|{{.Name}}|{{.ServerVersion}}|{{.MemTotal}}|{{.NCPU}}|{{.SecurityOptions}}' 2>/dev/null) || return 1
  fi
  [ -n "$line" ] || return 1
  os=$(printf '%s' "$line" | cut -d'|' -f1)
  name=$(printf '%s' "$line" | cut -d'|' -f2)
  RT_MEM=$(printf '%s' "$line" | cut -d'|' -f4)
  RT_NCPU=$(printf '%s' "$line" | cut -d'|' -f5)
  secopts=$(printf '%s' "$line" | cut -d'|' -f6)
  case $RT_MEM in "" | *[!0-9]*) RT_MEM=0 ;; esac
  case $RT_NCPU in "" | *[!0-9]*) RT_NCPU=0 ;; esac
  RT_ROOTLESS=0
  case $secopts in *rootless* | true) RT_ROOTLESS=1 ;; esac
  if [ "$RT_CLI" = podman ] || [ "$RT_KIND" = podman ]; then
    RT_KIND=podman
  else
    case "$os|$name" in
      "Docker Desktop"*) RT_KIND=docker-desktop ;;
      *"|colima"*) RT_KIND=colima ;;
      *"|lima"*) RT_KIND=lima ;;
      OrbStack* | *orbstack*) RT_KIND=orbstack ;;
      "Rancher Desktop"* | *rancher-desktop*) RT_KIND=rancher ;;
      *)
        # Captured, then matched: `grep -q` in a pipe fails under pipefail on the writer's SIGPIPE.
        RT_KIND=docker-engine
        case $(rt version --format '{{range .Server.Components}}{{.Name}} {{end}}' 2>/dev/null || true) in *Podman*) RT_KIND=podman ;; esac
        ;;
    esac
  fi
  [ "$OS" = linux ] && case $(command -v docker 2>/dev/null) in /snap/*) RT_KIND=snap-docker ;; esac
  return 0
}

# Compose v2, at least COMPOSE_MIN: the plugin of the CLI, or a standalone docker-compose.
probe_compose() {
  local v
  RT_COMPOSE=""
  if [ "$RT_CLI" = docker ] && v=$(rt compose version --short 2>/dev/null) && version_ge "$v" "$COMPOSE_MIN"; then
    RT_COMPOSE=plugin
    RT_COMPOSE_VERSION=$v
    return 0
  fi
  if have docker-compose && v=$(docker-compose version --short 2>/dev/null) && version_ge "$v" "$COMPOSE_MIN"; then
    # The standalone binary is addressed by DOCKER_HOST; a context is turned into its host.
    if [ -n "$RT_CONTEXT" ] && [ -z "$RT_HOST" ]; then
      RT_HOST=$(docker context inspect "$RT_CONTEXT" --format '{{.Endpoints.docker.Host}}' 2>/dev/null) || return 1
      RT_CONTEXT=""
    fi
    RT_COMPOSE=standalone
    RT_COMPOSE_VERSION=$v
    return 0
  fi
  return 1
}

hint_for_docker() {
  local ctx=$1
  case $ctx in
    desktop-linux) echo "Docker Desktop is installed but not running: open it (open -a Docker) and wait until it says the engine is running." ;;
    colima) echo "Colima is installed but not running: colima start" ;;
    colima-*) echo "Colima is installed but not running: colima start ${ctx#colima-}" ;;
    orbstack) echo "OrbStack is installed but not running: open it." ;;
    rancher-desktop) echo "Rancher Desktop is installed but not running: open it." ;;
    *)
      if [ "$OS" = linux ]; then
        case $RT_HOST in
          *"/run/user/"*) echo "Rootless Docker is not running: systemctl --user start docker" ;;
          *) echo "Docker is installed but not running: sudo systemctl start docker" ;;
        esac
      else
        echo "docker is installed but its engine does not answer (context ${ctx:-default}): start the app that provides it (Docker Desktop, Colima, OrbStack)."
      fi
      ;;
  esac
}

# Tries the docker CLI at the user's own current endpoint (DOCKER_HOST, else the current context).
try_docker() {
  have docker || return 1
  RT_CLI=docker
  RT_KIND=""
  RT_CONTEXT=""
  RT_HOST=""
  case $(docker --version 2>/dev/null || true) in *[Pp]odman*) RT_KIND=podman ;; esac
  if [ -n "${DOCKER_HOST:-}" ]; then
    RT_HOST=$DOCKER_HOST
  else
    RT_CONTEXT=$(docker context show 2>/dev/null || true)
  fi
  if ! probe_server; then
    STOPPED_HINT=$(hint_for_docker "$RT_CONTEXT")
    return 2
  fi
  return 0
}

# Sets PODMAN_SOCK; 1: no machine at all, 2: there but not running.
PODMAN_SOCK=""
podman_socket() {
  local line state path dir
  PODMAN_SOCK=""
  if [ "$OS" = macos ]; then
    line=$(podman machine inspect --format '{{.State}}|{{.ConnectionInfo.PodmanSocket.Path}}' 2>/dev/null | head -n 1) || return 1
    state=${line%%|*}
    path=${line#*|}
    [ -n "$path" ] || return 1
    if [ "$state" != running ]; then
      STOPPED_HINT="Podman is installed but its machine is not running: podman machine start"
      return 2
    fi
    PODMAN_SOCK=unix://$path
    return 0
  fi
  if [ -S /run/podman/podman.sock ] && [ -w /run/podman/podman.sock ]; then
    PODMAN_SOCK=unix:///run/podman/podman.sock
    return 0
  fi
  dir=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
  if [ -S "$dir/podman/podman.sock" ]; then
    PODMAN_SOCK=unix://$dir/podman/podman.sock
    return 0
  fi
  STOPPED_HINT="Podman is installed but its API socket is not on: systemctl --user enable --now podman.socket"
  return 2
}

try_podman() {
  local sock rc=0
  have podman || return 1
  podman_socket || rc=$?
  [ "$rc" -eq 0 ] || return "$rc"
  sock=$PODMAN_SOCK
  RT_HOST=$sock
  RT_CONTEXT=""
  RT_KIND=podman
  if have docker; then RT_CLI=docker; else RT_CLI=podman; fi
  probe_server || {
    STOPPED_HINT="Podman's socket $sock does not answer: podman machine start (macOS), systemctl --user start podman.socket (Linux)"
    return 2
  }
  return 0
}

# A runtime this install recorded before (a re-run) is tried first, as it was recorded.
try_recorded() {
  local env=$DIR/.env
  [ -f "$env" ] || return 1
  RT_CLI=$(kv_get "$env" POLVO_RUNTIME_CLI)
  RT_CONTEXT=$(kv_get "$env" POLVO_DOCKER_CONTEXT)
  RT_HOST=$(kv_get "$env" POLVO_DOCKER_HOST)
  RT_KIND=$(kv_get "$env" POLVO_RUNTIME)
  RT_OWNED=$(kv_get "$env" POLVO_RUNTIME_OWNED)
  [ -n "$RT_CLI" ] && have "$RT_CLI" || return 1
  [ -n "$RT_CONTEXT$RT_HOST" ] || return 1
  probe_server && return 0
  case $RT_OWNED in
    colima:*)
      step runtime start "Starting polvo's own Colima VM (${RT_OWNED#colima:})"
      colima_start "${RT_OWNED#colima:}"
      probe_server && return 0
      ;;
  esac
  STOPPED_HINT=$(hint_for_docker "$RT_CONTEXT")
  return 2
}

detect_runtime() {
  local rc stopped=0 hint="" waited=0
  CUR_STEP=runtime
  step runtime start "Looking for a container runtime (Docker or Podman)"
  while :; do
    rc=0
    try_recorded || rc=$?
    if [ "$rc" -eq 0 ]; then
      probe_compose && break
      fail "the runtime this install uses ($(endpoint_desc)) answers, but Compose v2 ($COMPOSE_MIN or newer) is gone; install it again"
    fi
    [ "$rc" -eq 2 ] && {
      stopped=1
      hint=$STOPPED_HINT
    }
    if [ "$rc" -eq 1 ]; then
      RT_OWNED=""
      rc=0
      try_docker || rc=$?
      if [ "$rc" -eq 0 ]; then
        if probe_compose; then break; fi
        fail "the docker CLI works but Compose v2 ($COMPOSE_MIN or newer) is missing: install the Docker Compose plugin (https://docs.docker.com/compose/install/). Compose v1 and podman-compose are not supported."
      fi
      [ "$rc" -eq 2 ] && {
        stopped=1
        hint=$STOPPED_HINT
      }
      rc=0
      try_podman || rc=$?
      if [ "$rc" -eq 0 ]; then
        if probe_compose; then break; fi
        fail "Podman works but no Compose v2 ($COMPOSE_MIN or newer) is installed: install docker-compose (brew install docker-compose, or your distribution's docker-compose v2). podman-compose is not supported."
      fi
      if [ "$rc" -eq 2 ]; then
        stopped=1
        [ -n "$hint" ] || hint=$STOPPED_HINT
      fi
    fi
    [ "$stopped" -eq 1 ] || return 1
    # Installed but not running: say how to start it, and wait only when asked to.
    if [ "$waited" -eq 0 ]; then
      step runtime ask "$hint"
      if [ -n "$WAIT_RUNTIME" ] || ask_explicit "Wait here until it runs (up to 300 s)?"; then
        waited=${WAIT_RUNTIME:-300}
        note "waiting for the runtime (checking every 3 s)"
      else
        fail "the runtime is not running. $hint Then run this again." 3
      fi
    fi
    [ "$waited" -gt 0 ] || fail "the runtime did not start in time. $hint" 3
    sleep 3
    waited=$((waited - 3))
    [ "$waited" -gt 0 ] || fail "the runtime did not start in time. $hint" 3
    stopped=0
  done
  step runtime ok "using $RT_KIND through $(endpoint_desc) (compose $RT_COMPOSE $RT_COMPOSE_VERSION); nothing about it is changed"
  case $RT_KIND in
    orbstack) step runtime warn "OrbStack has not been tested with polvo, and its licence is free for personal use only. The isolation check at the end decides." ;;
    rancher) step runtime warn "Rancher Desktop (moby) has not been tested with polvo. The isolation check at the end decides." ;;
    podman) step runtime warn "Podman: supported with polvo's seccomp profile (compose.yaml sets it). Not tested as much as Docker; the isolation check at the end decides." ;;
    snap-docker) step runtime warn "Docker from snap has not been tested with polvo. The isolation check at the end decides." ;;
    lima) step runtime warn "plain Lima has not been tested with polvo. The isolation check at the end decides." ;;
  esac
  if [ "$RT_ROOTLESS" -eq 1 ]; then
    step runtime warn "rootless runtime: memory and CPU limits may not apply, and the API sees the container's own address for every client"
    check_subuid
  fi
  return 0
}

endpoint_desc() {
  if [ -n "$RT_HOST" ]; then
    printf 'DOCKER_HOST=%s' "$RT_HOST"
  elif [ -n "$RT_CONTEXT" ]; then
    printf 'context %s' "$RT_CONTEXT"
  else printf 'the default endpoint'; fi
}

# Rootless: the pool uids (up to 62063 inside) must fit the user's subordinate id range.
check_subuid() {
  local count
  [ "$OS" = linux ] && [ -r /etc/subuid ] || return 0
  count=$(awk -F: -v u="$(id -un)" '$1 == u { print $3; exit }' /etc/subuid)
  [ -n "$count" ] || fail "rootless runtime, but $(id -un) has no range in /etc/subuid; polvo's run users (uids up to 62063) need at least 62100 ids"
  [ "$count" -ge 62100 ] || fail "rootless runtime with $count subordinate ids in /etc/subuid; polvo's run users (uids up to 62063) need at least 62100 (usermod --add-subuids)"
}

# ── 2b. No runtime: explain, ask, and install only with a yes ───────────────────────────────
mac_default_runtime() {
  case $MAC_RUNTIME_DEFAULT in
    colima | docker-desktop) echo "$MAC_RUNTIME_DEFAULT" ;;
    *) if have brew; then echo colima; else echo docker-desktop; fi ;;
  esac
}

explain_runtimes() {
  if [ "$OS" = macos ]; then
    human ""
    human "polvo runs in a Linux container, so it needs a container runtime. None was found."
    human "Two ways to get one (this installer never installs a second runtime next to one you have):"
    human ""
    human "  colima          Colima, a small Linux VM with the Docker engine, from Homebrew"
    human "                  (brew install colima docker docker-compose). Free and open source,"
    human "                  no window, no password. Runs in its own profile, \"$COLIMA_PROFILE\"; your"
    human "                  Docker context and ~/.ssh/config are left as they are.$(have brew || printf ' Needs Homebrew, which is not installed.')"
    human "  docker-desktop  Docker Desktop, the app. Free for personal use, education and companies"
    human "                  under 250 employees and \$10M revenue; larger ones need a paid plan."
    human "                  You accept its licence yourself in its window on first start."
    human ""
  else
    human ""
    human "polvo runs in a Linux container, so it needs Docker or Podman. None was found."
    human ""
    human "  get-docker      Docker Engine from Docker's own repository, through Docker's script"
    human "                  ($GET_DOCKER_URL). It needs sudo. The script is downloaded first and"
    human "                  its checksum shown; it runs only after your yes."
    human "  by hand         your distribution's instructions: https://docs.docker.com/engine/install/"
    human "  rootless        Docker without root: $ROOTLESS_URL"
    human "                  (dockerd-rootless-setuptool.sh install). polvo runs on it with warnings."
    human ""
  fi
}

choose_runtime() {
  local def answer
  if [ "$OS" = macos ]; then def=$(mac_default_runtime); else def=get-docker; fi
  if [ -n "$INSTALL_RUNTIME" ]; then
    echo "$INSTALL_RUNTIME"
    return 0
  fi
  if ! interactive; then
    echo ""
    return 0
  fi
  if [ "$OS" = macos ]; then
    printf 'Install which? [colima/docker-desktop/none] (suggested: %s) ' "$def" >&2
  else
    printf 'Install Docker Engine with get.docker.com? [get-docker/none] (suggested: %s) ' "$def" >&2
  fi
  read -r answer <"$TTY" || answer=""
  case $answer in
    colima | docker-desktop | get-docker) echo "$answer" ;;
    y | Y | yes) echo "$def" ;;
    *) echo none ;;
  esac
}

install_runtime() {
  local choice def
  CUR_STEP=runtime-install
  explain_runtimes
  if [ "$OS" = macos ]; then def=$(mac_default_runtime); else def=get-docker; fi
  step runtime-install ask "no container runtime; suggested here: $def"
  choice=$(choose_runtime)
  case $choice in
    "") fail "no container runtime. Install one, or run again with --install-runtime=$def (your consent to install it)" 3 ;;
    none) fail "no container runtime, and none installed. Run again when you have one." 3 ;;
    colima)
      [ "$OS" = macos ] || fail "colima is offered on macOS only; on Linux use get-docker"
      install_colima
      ;;
    docker-desktop)
      [ "$OS" = macos ] || fail "Docker Desktop is offered on macOS only; on Linux use get-docker"
      install_docker_desktop
      ;;
    get-docker)
      [ "$OS" = linux ] || fail "get.docker.com supports Linux only"
      install_get_docker
      ;;
  esac
}

COLIMA_HELP=""
colima_flags() {
  COLIMA_FLAGS=(--activate=false)
  # Keeps ~/.ssh/config untouched. Newer Colima has the flag; without it, the file is checked
  # before and after start, and put back byte for byte if Colima changed it.
  case $COLIMA_HELP in *--ssh-config*) COLIMA_FLAGS+=(--ssh-config=false) ;; esac
}

# Starts polvo's own Colima profile without changing the current context or ~/.ssh/config.
colima_start() {
  local profile=$1 ssh_cfg=$HOME/.ssh/config before after keep="" docker_before docker_after
  shift
  COLIMA_HELP=$(colima start --help 2>&1 || true)
  case $COLIMA_HELP in *--activate*) ;; *) fail "this Colima has no --activate flag, so starting it would switch your Docker context; upgrade Colima (brew upgrade colima)" ;; esac
  colima_flags
  before=$(file_sig "$ssh_cfg")
  docker_before=$(file_sig "$HOME/.docker/config.json")
  if [ "$DRY" -eq 0 ] && [ -f "$ssh_cfg" ]; then
    keep=$(mktemp "${TMPDIR:-/tmp}/polvo-ssh-config.XXXXXX")
    cp -p "$ssh_cfg" "$keep"
  fi
  run colima start "$profile" "${COLIMA_FLAGS[@]}" "$@" || {
    [ -z "$keep" ] || rm -f "$keep"
    fail "colima start $profile failed"
  }
  after=$(file_sig "$ssh_cfg")
  if [ "$DRY" -eq 0 ] && [ "$before" != "$after" ]; then
    if [ -n "$keep" ]; then
      cp -p "$keep" "$ssh_cfg"
      step runtime warn "Colima changed ~/.ssh/config; it was put back exactly as it was"
    else
      step runtime warn "Colima created ~/.ssh/config (there was none before); it is left in place"
    fi
  fi
  [ -z "$keep" ] || rm -f "$keep"
  docker_after=$(file_sig "$HOME/.docker/config.json")
  [ "$docker_before" = "$docker_after" ] || step runtime warn "$HOME/.docker/config.json changed while Colima started (it should not have); check your current context: docker context show"
}

colima_size() {
  local mem cpu
  mem=$(sysctl -n hw.memsize 2>/dev/null || echo 8589934592)
  cpu=$(sysctl -n hw.ncpu 2>/dev/null || echo 4)
  mem=$((mem / 1073741824 / 2))
  [ "$mem" -ge 4 ] || mem=4
  [ "$mem" -le 8 ] || mem=8
  cpu=$((cpu / 2))
  [ "$cpu" -ge 2 ] || cpu=2
  [ "$cpu" -le 4 ] || cpu=4
  COLIMA_SIZE=(--cpu "$cpu" --memory "$mem" --disk 40)
}

install_colima() {
  local sock=$HOME/.colima/$COLIMA_PROFILE/docker.sock
  have brew || fail "Colima is installed with Homebrew, which is not here. Install Homebrew (https://brew.sh) or choose docker-desktop."
  have docker && fail "a docker CLI is already on PATH; Homebrew's would shadow it. Not installing Colima next to it."
  colima_size
  step runtime-install start "Installing Colima, the docker CLI and docker-compose with Homebrew"
  run brew install colima docker docker-compose || fail "brew install failed"
  step runtime-install start "Starting Colima profile $COLIMA_PROFILE (${COLIMA_SIZE[*]}; the disk grows as needed)"
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would run: colima start $COLIMA_PROFILE --activate=false --ssh-config=false --runtime docker ${COLIMA_SIZE[*]}"
    step runtime-install finished "dry run: stopping here; the rest depends on the new runtime"
    exit 0
  fi
  colima_start "$COLIMA_PROFILE" --runtime docker "${COLIMA_SIZE[@]}"
  RT_CLI=docker
  RT_CONTEXT=""
  RT_HOST=unix://$sock
  RT_KIND=colima
  RT_OWNED=colima:$COLIMA_PROFILE
  probe_server || fail "Colima started but its engine does not answer at $RT_HOST"
  probe_compose || fail "docker-compose from Homebrew does not work against Colima"
  step runtime-install ok "Colima runs in profile $COLIMA_PROFILE ($RT_HOST). Your current Docker context was not changed. To start it after a reboot: polvo start"
}

install_docker_desktop() {
  step runtime-install start "Docker Desktop"
  human "    Docker Desktop's licence: free for personal use, education, non-commercial open source"
  human "    and companies under 250 employees and \$10M revenue; others need a paid plan."
  if have brew; then
    run brew install --cask docker-desktop || fail "brew install --cask docker-desktop failed"
  else
    if have open; then run open "$DESKTOP_URL"; fi
    note "download it from $DESKTOP_URL"
  fi
  step runtime-install finished "Open Docker Desktop from Applications, accept its licence, wait until it says the engine is running, then run this installer again."
  exit 4
}

install_get_docker() {
  local tmpd script sum p
  have docker && fail "docker is already installed; get.docker.com would replace its packages. Not running it."
  have podman && fail "podman is installed; get.docker.com would install a second runtime next to it. Not running it."
  if have dpkg; then
    for p in docker.io podman-docker docker-compose docker-compose-v2 containerd runc; do
      if dpkg -s "$p" >/dev/null 2>&1; then fail "the package $p is installed, which conflicts with Docker's packages; remove it first (https://docs.docker.com/engine/install/)"; fi
    done
  fi
  if have snap && snap list docker >/dev/null 2>&1; then fail "Docker from snap is installed; not installing a second Docker next to it"; fi
  step runtime-install start "Downloading Docker's install script ($GET_DOCKER_URL)"
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would download $GET_DOCKER_URL, show its size and sha256, then after your yes: sudo sh <file>"
    step runtime-install finished "dry run: stopping here"
    exit 0
  fi
  # Nothing of the download runs before your yes, not even its own --dry-run. It is removed on exit.
  tmpd=$(mktemp -d "${TMPDIR:-/tmp}/polvo-get-docker.XXXXXX")
  GD_TMP=$tmpd
  script=$tmpd/get-docker.sh
  curl -fsSL --proto '=https' --tlsv1.2 -o "$script" "$GET_DOCKER_URL" || fail "could not download $GET_DOCKER_URL"
  sum=$(sha256_of "$script")
  note "saved to $script ($(wc -l <"$script" | tr -d ' ') lines), sha256 $sum (for your records: Docker publishes no checksum to compare it with)"
  note "read it before you answer, from another terminal: less $script"
  note "the command: sudo sh $script"
  if [ "$INSTALL_RUNTIME" != get-docker ] && ! ask_explicit "Run it now with sudo?"; then
    fail "not run, and the download was removed. To install Docker later: run this installer again with --install-runtime=get-docker" 3
  fi
  sudo sh "$script" || fail "Docker's install script failed"
  step runtime-install finished "Docker Engine is installed. You are NOT in the docker group: membership is equivalent to root on this machine, so it is your call. Either: sudo usermod -aG docker $(id -un) and log in again; or set up rootless Docker ($ROOTLESS_URL). Then run this installer again."
  exit 4
}

# ── 3. Resources ────────────────────────────────────────────────────────────────────────────
POLVO_MEMORY=""
MAX_RUNS=4
size_resources() {
  local gib free_kb
  CUR_STEP=resources
  gib=$((RT_MEM / 1073741824))
  if [ "$RT_MEM" -eq 0 ]; then
    POLVO_MEMORY=6g
    step resources warn "the runtime did not report its memory; using the default cap of 6g"
  else
    POLVO_MEMORY=$((RT_MEM * 3 / 4 / 1073741824))
    [ "$POLVO_MEMORY" -ge 2 ] || POLVO_MEMORY=2
    [ "$POLVO_MEMORY" -le 6 ] || POLVO_MEMORY=6
    [ "$POLVO_MEMORY" -ge 6 ] && MAX_RUNS=4
    [ "$POLVO_MEMORY" -lt 6 ] && MAX_RUNS=2
    [ "$POLVO_MEMORY" -lt 4 ] && MAX_RUNS=1
    POLVO_MEMORY=${POLVO_MEMORY}g
    if [ "$RT_MEM" -lt 6442450944 ]; then
      step resources warn "the runtime has $gib GiB of memory; 6 GiB or more is recommended. polvo gets $POLVO_MEMORY and $MAX_RUNS run(s) at once"
    else
      step resources ok "$gib GiB and ${RT_NCPU} CPUs in the runtime: polvo gets $POLVO_MEMORY and up to $MAX_RUNS runs at once"
    fi
  fi
  free_kb=$(df -Pk "$(existing_parent "$DIR")" 2>/dev/null | awk 'NR == 2 { print $4 }')
  case $free_kb in "" | *[!0-9]*) free_kb=0 ;; esac
  if [ "$free_kb" -gt 0 ] && [ "$free_kb" -lt 20971520 ]; then
    step resources warn "$((free_kb / 1048576)) GB free on this disk; 20 GB or more is recommended (the image, the database, repositories and the CLIs)"
  fi
}
existing_parent() {
  local d=$1
  while [ ! -d "$d" ]; do d=$(dirname "$d"); done
  echo "$d"
}

# ── 4. The install dir and its files ────────────────────────────────────────────────────────
# The file this script is read from; empty when it comes on stdin (curl | bash) or from bash -c.
# $0 is no guide: piped, it is "bash", and its folder would be the current directory (N2).
SELF=${BASH_SOURCE[0]:-}
[ -n "$SELF" ] && [ -f "$SELF" ] || SELF=""
SCRIPT_DIR=""
[ -z "$SELF" ] || SCRIPT_DIR=$(cd "$(dirname "$SELF")" && pwd)
SOURCE=""
SOURCE_WHY=""
clone_root_of() {
  local root
  root=$(cd "$1" 2>/dev/null && pwd) || return 1
  [ -f "$root/deploy/workspace/compose.yaml" ] && [ -f "$root/deploy/workspace/backup.sh" ] &&
    [ -f "$root/apps/api/src/compose.ts" ] || return 1
  echo "$root"
}
clone_version() {
  sed -n 's/^const API_VERSION = "\([^"]*\)";.*/\1/p' "$1/apps/api/src/compose.ts" | head -n 1
}

# own_clone: the clone this very file belongs to (its deploy/workspace/install.sh), else fails.
# Never for a script read from stdin, never for a release's own install.sh (RELEASE_SUMS stamped),
# never for the installed copy: a folder two levels above a download, the current directory or
# the install dir may be anyone's, and a clone's files are installed without the release checks
# (N2, m4).
own_clone() {
  local root
  [ -z "$RELEASE_SUMS" ] && [ -n "$SELF" ] && [ ! -f "$SCRIPT_DIR/.polvo-install" ] || return 1
  root=$(clone_root_of "$SCRIPT_DIR/../..") || return 1
  [ "$SELF" -ef "$root/deploy/workspace/install.sh" ] || return 1
  echo "$root"
}

choose_source() {
  local recorded
  recorded=$(kv_get "$DIR/.env" POLVO_SOURCE)
  case $SOURCE_ARG in
    release)
      SOURCE=release
      SOURCE_WHY="--source release"
      ;;
    "")
      if SOURCE=$(own_clone); then
        SOURCE_WHY="this install.sh is that clone's own file"
      elif [ -n "$recorded" ] && [ "$recorded" != release ]; then
        SOURCE=$(clone_root_of "$recorded") || usage_fail "the recorded source $recorded is not a clone any more; use --source release or --source <clone>"
        SOURCE_WHY="the clone this install recorded, POLVO_SOURCE in $DIR/.env"
      elif [ "$recorded" = release ]; then
        SOURCE=release
        SOURCE_WHY="the release, as this install recorded"
      else
        SOURCE=release
        SOURCE_WHY="the release, since this install.sh is not a clone's own file (piped, downloaded or a release's); --source <clone dir> installs from a clone"
      fi
      ;;
    *)
      SOURCE=$(clone_root_of "$SOURCE_ARG") || usage_fail "--source $SOURCE_ARG is not a polvo clone (no deploy/workspace/compose.yaml)"
      SOURCE_WHY="--source $SOURCE_ARG"
      ;;
  esac
  if [ -z "$VERSION" ]; then
    if [ "$FROM_UPGRADE" -eq 0 ] && [ -f "$DIR/.env" ] && [ "$SOURCE" = release ]; then
      VERSION=$(kv_get "$DIR/.env" POLVO_VERSION)
    fi
    if [ -z "$VERSION" ]; then
      if [ "$SOURCE" = release ]; then VERSION=$DEFAULT_VERSION; else VERSION=$(clone_version "$SOURCE"); fi
    fi
  fi
  [ -n "$VERSION" ] || fail "could not tell which version to install; give --version"
  [[ $VERSION =~ $VERSION_RE ]] || fail "the version \"$VERSION\" is not like 1.2.3; give --version"
  [ "$SOURCE" = release ] || return 0
  # A release pins the image by digest: the one stamped into this install.sh for its own version,
  # else --digest, else what .env pinned for this same version. A tag alone can be moved.
  if [ "$DIGEST_SET" -eq 0 ] && [ "$VERSION" = "$DEFAULT_VERSION" ] && [ -n "$DEFAULT_DIGEST" ]; then
    DIGEST=$DEFAULT_DIGEST
    DIGEST_SET=1
  fi
  if [ -z "$DIGEST" ] && { [ "$(kv_get "$DIR/.env" POLVO_VERSION)" != "$VERSION" ] || [ -z "$(kv_get "$DIR/.env" POLVO_IMAGE_DIGEST)" ]; }; then
    [ "$ALLOW_UNPINNED" -eq 1 ] || fail "no image digest for polvo $VERSION: a tag alone can be moved under you. Give --digest sha256:<hex> from the release notes (or use that release's own install.sh, which has it built in); --allow-unpinned installs by tag anyway"
    step files warn "--allow-unpinned: the image is pulled by tag only ($VERSION), not pinned by digest"
  fi
}

prepare_dir() {
  CUR_STEP=dir
  step dir start "Install dir $DIR"
  if [ -e "$DIR" ] && [ ! -d "$DIR" ]; then fail "$DIR exists and is not a folder"; fi
  if [ -d "$DIR" ] && [ ! -f "$DIR/.polvo-install" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    fail "$DIR exists, is not empty and is not a polvo install; choose another with --dir"
  fi
  if [ -f "$DIR/.polvo-install" ]; then
    step dir ok "existing install: this run repairs or upgrades it; your secrets and data are kept"
    EXISTING=1
  else
    EXISTING=0
  fi
  run mkdir -p "$DIR/bin" "$DIR/backups"
  run chmod 0700 "$DIR" "$DIR/backups"
  if [ "$DRY" -eq 0 ] && [ ! -f "$DIR/.polvo-install" ]; then
    printf 'This folder is a polvo install (install.sh). Settings and secrets: .env, polvo.env,\ntest-postgres.env (and postgres.env on Postgres). Its containers, network and volumes carry the label %s=<POLVO_INSTALL_ID in .env>.\nCommands: bin/polvo help. Remove the stack first: bin/polvo uninstall\n' "$INSTALL_LABEL" >"$DIR/.polvo-install"
  fi
  [ "$EXISTING" -eq 1 ] || step dir ok "created, readable by you only"
}

src_path() { echo "$SOURCE/deploy/workspace/$1"; }
dest_path() { if [ "$1" = polvo ]; then echo "$DIR/bin/polvo"; else echo "$DIR/$1"; fi; }

fetch_files() {
  local stage f url sum want
  CUR_STEP=files
  if [ "$SOURCE" = release ]; then
    step files start "Fetching the files of polvo $VERSION from $RELEASE_BASE_URL/v$VERSION/ (source: $SOURCE_WHY)"
  else
    step files start "Copying the files of polvo $VERSION from the clone at $SOURCE (source: $SOURCE_WHY; no release checks apply to a clone)"
  fi
  if [ "$DRY" -eq 1 ]; then
    for f in $SHIPPED_FILES; do
      if [ "$SOURCE" = release ]; then note "[dry-run] would download $RELEASE_BASE_URL/v$VERSION/$f -> $(dest_path "$f")"; else note "[dry-run] would copy $(src_path "$f") -> $(dest_path "$f")"; fi
    done
    return 0
  fi
  stage=$(mktemp -d "$DIR/.stage.XXXXXX")
  STAGE=$stage
  if [ "$SOURCE" = release ]; then
    for f in SHA256SUMS $SHIPPED_FILES; do
      url=$RELEASE_BASE_URL/v$VERSION/$f
      curl -fsSL --proto '=https' --tlsv1.2 -o "$stage/$f" "$url" ||
        fail "cannot download $url. Either release v$VERSION does not exist (or is still a draft), or this machine is offline. From a clone, run deploy/workspace/install.sh there; or set POLVO_RELEASE_BASE_URL."
    done
    verify_release "$stage"
  else
    for f in $SHIPPED_FILES; do
      cp "$(src_path "$f")" "$stage/$f" || fail "cannot read $(src_path "$f")"
    done
  fi
  for f in $SHIPPED_FILES; do
    case $f in polvo | *.sh) chmod 0700 "$stage/$f" ;; *) chmod 0600 "$stage/$f" ;; esac
    if [ -f "$(dest_path "$f")" ] && cmp -s "$stage/$f" "$(dest_path "$f")"; then continue; fi
    # By rename: a script that is running (polvo upgrade) keeps reading its own copy.
    mv "$stage/$f" "$(dest_path "$f")"
    note "wrote $(dest_path "$f")"
  done
  rm -rf -- "$stage"
  STAGE=""
  step files ok "files of $VERSION in place"
}

# ── 4b. Ownership: never adopt what this install did not create ─────────────────────────────
INSTALL_ID=""
LEGACY=0
# The same-path layout (compose.sandcrab.yaml in .env's COMPOSE_FILE; README.md "Same path for
# Sandcrab"): data and harness are host folders, set up by hand, and their volumes are not used.
same_path() { case ":$(kv_get "$DIR/.env" COMPOSE_FILE):" in *:compose.sandcrab.yaml:*) return 0 ;; esac; return 1; }
# The volumes this install creates: data and harness (not in the same-path layout), and the
# database's on Postgres.
run_volume_names() {
  if same_path; then
    if [ "$DATABASE" = postgres ]; then volume_names | sed -n '3p'; fi
  elif [ "$DATABASE" = postgres ]; then volume_names; else volume_names | sed '3d'; fi
}

# The three volume names: as .env records them, else <project>_data, _harness, _pgdata. All three
# are checked for ownership whatever the database, so a later move to Postgres finds its name free.
volume_names() {
  local data harness pgdata
  data=$(kv_get "$DIR/.env" POLVO_DATA_VOLUME)
  harness=$(kv_get "$DIR/.env" POLVO_HARNESS_VOLUME)
  pgdata=$(kv_get "$DIR/.env" POLVO_PG_VOLUME)
  printf '%s\n' "${data:-${PROJECT}_data}" "${harness:-${PROJECT}_harness}" "${pgdata:-${PROJECT}_pgdata}"
}
# is_ours <label value> <1 when the object is provably this install's>: the object carries this
# install's id. An unlabelled one counts only for an install made before labels existed
# (POLVO_INSTALL_LEGACY=1), and only when it can be tied to this install: a container Compose made
# from this install dir (com.docker.compose.project.working_dir), the network of its Compose name,
# a volume .env names (N1).
is_ours() {
  if [ -n "$1" ]; then [ "$1" = "$INSTALL_ID" ]; else [ "$LEGACY" -eq 1 ] && [ "${2:-}" = 1 ]; fi
}
no_value() { printf '%s' "$1" | sed 's/^<no value>$//'; }
# Prints one line per container, network or volume that has this install's project or volume
# names but is not this install's. Read-only. Fails (status 1) when the runtime cannot list them:
# an empty list must mean "nothing there", never "could not look" (N3). An object that is listed
# but cannot be read is counted as not this install's, unless it was removed in between.
foreign_objects() {
  local ids id line name rest label wd vols v
  ids=$(rt ps -a -q --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null) || return 1
  for id in $ids; do
    if ! line=$(rt container inspect "$id" --format "{{.Name}}|{{index .Config.Labels \"$INSTALL_LABEL\"}}|{{index .Config.Labels \"com.docker.compose.project.working_dir\"}}" 2>/dev/null); then
      if rt container inspect "$id" >/dev/null 2>&1; then printf 'container %s (cannot be read)\n' "$id"; fi
      continue
    fi
    name=${line%%|*}
    name=${name#/}
    rest=${line#*|}
    label=$(no_value "${rest%%|*}")
    wd=$(no_value "${rest#*|}")
    [ "$wd" = "$DIR" ] && wd=1
    is_ours "$label" "$wd" && continue
    if [ -n "$label" ]; then
      printf 'container %s (install label %s)\n' "$name" "$label"
    else
      printf 'container %s (no install label)\n' "$name"
    fi
  done
  ids=$(rt network ls -q --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null) || return 1
  for id in $ids; do
    if ! line=$(rt network inspect "$id" --format "{{.Name}}|{{index .Labels \"$INSTALL_LABEL\"}}" 2>/dev/null); then
      if rt network inspect "$id" >/dev/null 2>&1; then printf 'network %s (cannot be read)\n' "$id"; fi
      continue
    fi
    name=${line%%|*}
    label=$(no_value "${line#*|}")
    # An unlabelled network is provably this project's own only by its Compose name; its
    # containers are checked above, so another stack under this name is refused by those.
    is_ours "$label" "$([ "$name" = "${PROJECT}_polvo_net" ] && echo 1)" || printf 'network %s\n' "$name"
  done
  vols=$(rt volume ls -q 2>/dev/null) || return 1
  for v in $(volume_names); do
    in_list "$v" "$vols" || continue
    if ! label=$(rt volume inspect "$v" --format "{{index .Labels \"$INSTALL_LABEL\"}}" 2>/dev/null); then
      printf 'volume %s (cannot be read)\n' "$v"
      continue
    fi
    label=$(no_value "$label")
    # An unlabelled volume of an install from before labels: .env names it (it is never deleted).
    is_ours "$label" 1 && continue
    case $label in
      "") printf 'volume %s (no install label)\n' "$v" ;;
      *[!0-9a-f]*) printf 'volume %s (install label %s)\n' "$v" "$label" ;;
      *) printf 'volume %s (polvo install %s)\n' "$v" "$label" ;;
    esac
  done
}

# Before anything is written: the project and volume names must be free, or this install's own.
check_ownership() {
  local bad lines hint
  CUR_STEP=ownership
  INSTALL_ID=""
  LEGACY=0
  if [ -f "$DIR/.polvo-install" ] && [ -f "$DIR/.env" ]; then
    INSTALL_ID=$(kv_get "$DIR/.env" POLVO_INSTALL_ID)
    if [ -z "$INSTALL_ID" ] || [ "$(kv_get "$DIR/.env" POLVO_INSTALL_LEGACY)" = 1 ]; then LEGACY=1; fi
  fi
  if [ -z "$INSTALL_ID" ]; then
    INSTALL_ID=$(openssl rand -hex 16)
  fi
  case $INSTALL_ID in *[!0-9a-f]* | "") fail "POLVO_INSTALL_ID in $DIR/.env is not hex; restore it from your copy of .env" ;; esac
  lines=$(foreign_objects) ||
    fail "cannot list the containers, networks or volumes on the runtime ($(endpoint_desc)), so it is not known whether the project $PROJECT and its volume names are free. Nothing was changed. Check that the runtime answers ($RT_CLI ps -a; $RT_CLI volume ls), then run this again."
  bad=$(printf '%s\n' "$lines" | sed '/^$/d' | tr '\n' ',' | sed -e 's/,$//' -e 's/,/, /g')
  if [ -n "$bad" ]; then
    # Only volumes another polvo install labelled (N4): most likely this place's earlier install,
    # removed with its folder but without --delete-data. Their data cannot be read without that
    # folder's postgres.env and polvo.env.
    if [ -z "$(printf '%s\n' "$lines" | sed '/^$/d' | grep -v '^volume [^ ]* (polvo install [0-9a-f]*)$')" ]; then
      fail "the volumes $(printf '%s\n' "$lines" | sed -n 's/^volume \([^ ]*\) (polvo install \([0-9a-f]*\))$/\1 (install \2)/p' | tr '\n' ',' | sed -e 's/,$//' -e 's/,/, /g') were made by another polvo install, not this one (install id $INSTALL_ID). Most likely an earlier install with project $PROJECT was removed, its folder deleted, without polvo uninstall --delete-data. Nothing was changed. Either put that install's folder back (its .env holds that POLVO_INSTALL_ID) and run install.sh --dir <that folder>; or delete these volumes and their data for good: install.sh --project $PROJECT --delete-orphan-volumes (it names them and asks); or install under another name: --project <name>." 6
    fi
    hint=""
    if [ "$LEGACY" -eq 1 ] && case $lines in *"(no install label)"*) true ;; *) false ;; esac; then
      hint=" This install was made before install labels: a container without the label counts as its own only when Compose made it from $DIR. If the unlabelled ones are this install's (made from another folder), remove them yourself ($RT_CLI rm -f <name>; containers hold no data, the volumes stay) and run this again."
    fi
    if [ "$EXISTING_DIR" -eq 1 ]; then
      fail "these carry this install's names but were not created by it (install id $INSTALL_ID): $bad. polvo does not use, stop or remove them; nothing was changed. Check what they are ($RT_CLI ps -a, $RT_CLI volume inspect).$hint" 6
    fi
    fail "the Compose project \"$PROJECT\" or its volume names are already in use on this runtime by something this installer did not create: $bad. polvo never adopts, stops or removes another stack's containers or volumes; nothing was changed. Install under another name: --project <name> (volumes <name>_data, <name>_harness, <name>_pgdata)." 6
  fi
  if [ "$LEGACY" -eq 1 ]; then
    step ownership warn "this install was made before install labels: its volumes carry none and are taken as its own because .env names them. polvo uninstall --delete-data does not delete an unlabelled volume (it prints the command instead)"
  else
    step ownership ok "project $PROJECT and its volumes are free or this install's own (install id $INSTALL_ID)"
  fi
}

# The release's files, checked three ways before anything is installed:
#   1. RELEASE_SUMS stamped into this install.sh (only when it is that release's own install.sh):
#      the file you fetched over TLS anchors the eight others;
#   2. SHA256SUMS, fetched beside them: catches a broken download only, as it comes from the same
#      place;
#   3. the signature: a GitHub artifact attestation of SHA256SUMS made by image.yml on the tag
#      v<version>, checked with gh when it is installed. Without gh this says plainly that the
#      signature was not checked.
# check_stamped <stage> <sums> <whose>: the eight files other than install.sh against
# "<sha256>:<file> ..." sums.
check_stamped() {
  local stage=$1 sums=$2 f want sum entry
  for f in $SHIPPED_FILES; do
    [ "$f" != install.sh ] || continue
    want=""
    for entry in $sums; do [ "${entry#*:}" != "$f" ] || want=${entry%%:*}; done
    sum=$(sha256_of "$stage/$f")
    [[ $want =~ ^[0-9a-f]{64}$ ]] && [ "$want" = "$sum" ] || fail "$f does not match the checksum built into $3; the release's files were changed after it was made. Nothing was installed."
  done
}

verify_release() {
  local stage=$1 f want sum anchored=0 out new_sums new_version
  if [ -n "$RELEASE_SUMS" ] && [ "$VERSION" = "$DEFAULT_VERSION" ]; then
    check_stamped "$stage" "$RELEASE_SUMS" "this install.sh"
    anchored=1
  else
    # Another version (polvo upgrade, --version): this script has no sums for it, but that
    # release's own install.sh has, stamped by release-assets.sh. It comes from the same place, so
    # this catches files swapped without their install.sh, not a release replaced whole: only
    # the signature below does that (N5).
    new_version=$(sed -n 's/^DEFAULT_VERSION=//p' "$stage/install.sh" | head -n 1)
    new_sums=$(sed -n 's/^RELEASE_SUMS="\(.*\)"$/\1/p' "$stage/install.sh" | head -n 1)
    if [ -n "$new_sums" ] && [ "$new_version" = "$VERSION" ]; then
      check_stamped "$stage" "$new_sums" "the release's own install.sh"
      anchored=2
    fi
  fi
  for f in $SHIPPED_FILES; do
    want=$(awk -v f="$f" '$2 == f || $2 == "*" f { print $1; exit }' "$stage/SHA256SUMS")
    sum=$(sha256_of "$stage/$f")
    [ -n "$want" ] && [ "$want" = "$sum" ] || fail "$f does not match the release's SHA256SUMS; nothing was installed"
  done
  if have gh; then
    curl -fsSL --proto '=https' --tlsv1.2 -o "$stage/SHA256SUMS.sigstore.json" "$RELEASE_BASE_URL/v$VERSION/SHA256SUMS.sigstore.json" 2>/dev/null || rm -f "$stage/SHA256SUMS.sigstore.json"
    if [ -f "$stage/SHA256SUMS.sigstore.json" ] && out=$(gh attestation verify "$stage/SHA256SUMS" --repo "$RELEASE_REPO" \
      --bundle "$stage/SHA256SUMS.sigstore.json" --signer-workflow "$RELEASE_REPO/$RELEASE_WORKFLOW" \
      --source-ref "refs/tags/v$VERSION" --deny-self-hosted-runners 2>&1); then
      step files ok "signature verified: SHA256SUMS was signed by $RELEASE_WORKFLOW on the tag v$VERSION of $RELEASE_REPO"
    else
      printf '%s\n' "${out:-the release has no SHA256SUMS.sigstore.json}" | sed 's/^/      /'
      [ "$ALLOW_UNVERIFIED" -eq 1 ] || fail "the release's signature could not be verified with gh (above), so nothing was installed. If gh asks for a login: gh auth login, then run this again. To install with checksums only: --allow-unverified"
      step files warn "--allow-unverified: the release's signature was NOT verified"
    fi
  else
    # (No case inside $(...): bash 3.2, the Mac's, cannot parse it.)
    out=""
    [ "$anchored" -ne 1 ] || out="the checksums built into this install.sh and "
    [ "$anchored" -ne 2 ] || out="the checksums built into the release's own install.sh and "
    step files warn "NOT verified: the GitHub CLI (gh) is not installed, so the release's signature was not checked. The files match ${out}SHA256SUMS, which catches a broken download, not a changed release. To check the signature: install gh (https://cli.github.com) and run this again"
  fi
}

# ── 5. Ports and network ────────────────────────────────────────────────────────────────────
own_stack_running() {
  [ -n "$(rt ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=workspace" 2>/dev/null)" ]
}

# among <port> <ports...>: whether the first is one of the others.
among() {
  local x=$1 q
  shift
  for q in "$@"; do [ "$q" != "$x" ] || return 0; done
  return 1
}

# pick_port <wanted> <ports to avoid...>: sets PICKED to the port to use.
PICKED=""
pick_port() {
  local want=$1 p i=0
  shift
  if ! among "$want" "$@" && ! port_busy "$want"; then
    PICKED=$want
    return 0
  fi
  p=$want
  while [ "$i" -lt 100 ]; do
    p=$((p + 1))
    i=$((i + 1))
    ! among "$p" "$@" || continue
    port_busy "$p" || break
  done
  [ "$i" -lt 100 ] || fail "no free port near $want"
  step ports ask "port $want on 127.0.0.1 is in use by something else (it is left alone); $p is free"
  ask "Use $p instead of $want?" || fail "port $want is in use. Free it, or choose one: --port / --pages-port (the voice listener: POLVO_HOST_VOICE_PORT in $DIR/.env)"
  PICKED=$p
}

# The voice listener's host port, set only when polvo.env sets POLVO_VOICE_URL (compose.voice.yaml
# publishes it then); empty otherwise, and nothing checks 4440.
VOICE_PORT=""
choose_ports() {
  local old_port old_pages
  CUR_STEP=ports
  old_port=$(kv_get "$DIR/.env" POLVO_HOST_PORT)
  old_pages=$(kv_get "$DIR/.env" POLVO_HOST_PAGES_PORT)
  PORT=${PORT:-${old_port:-4420}}
  PAGES_PORT=${PAGES_PORT:-${old_pages:-4430}}
  [ "$PORT" != "$PAGES_PORT" ] || usage_fail "--port and --pages-port must differ"
  if [ -n "$(kv_get "$DIR/polvo.env" POLVO_VOICE_URL)" ]; then
    VOICE_PORT=$(kv_get "$DIR/.env" POLVO_HOST_VOICE_PORT)
    VOICE_PORT=${VOICE_PORT:-4440}
  fi
  if own_stack_running && [ "$PORT" = "$old_port" ] && [ "$PAGES_PORT" = "$old_pages" ]; then
    step ports ok "$PORT and $PAGES_PORT${VOICE_PORT:+ and $VOICE_PORT} (this install's running stack holds them)"
    return 0
  fi
  pick_port "$PORT" "$PAGES_PORT" ${VOICE_PORT:+"$VOICE_PORT"}
  PORT=$PICKED
  pick_port "$PAGES_PORT" "$PORT" ${VOICE_PORT:+"$VOICE_PORT"}
  PAGES_PORT=$PICKED
  if [ -n "$VOICE_PORT" ]; then
    pick_port "$VOICE_PORT" "$PORT" "$PAGES_PORT"
    VOICE_PORT=$PICKED
  fi
  step ports ok "app on 127.0.0.1:$PORT, pages on 127.0.0.1:$PAGES_PORT${VOICE_PORT:+, voice on 127.0.0.1:$VOICE_PORT}"
}

# in_list <word> <newline-separated list>
in_list() {
  local x
  for x in $2; do [ "$x" = "$1" ] && return 0; done
  return 1
}

# ip_int <a.b.c.d>: the address as one number.
ip_int() {
  local IFS=.
  # shellcheck disable=SC2086 # split on the dots on purpose
  set -- $1
  echo $(((${1:-0} << 24) + (${2:-0} << 16) + (${3:-0} << 8) + ${4:-0}))
}
# Host routes (a VPN, a LAN) that overlap SUBNET, one per line; Docker's own networks (in $1) and
# the default route left out. Linux: ip route; macOS: netstat -rn, whose short forms ("172.30",
# "10.8/16") are read as the network they stand for.
overlapping_routes() {
  local used=$1 routes dst addr len n want r m
  if have ip; then
    routes=$(ip -4 route show 2>/dev/null | awk '{ print $1 }') || routes=""
  elif have netstat; then
    routes=$(netstat -rn -f inet 2>/dev/null | awk '$1 ~ /^[0-9]/ { print $1 }') || routes=""
  else
    return 0
  fi
  want=$(ip_int "${SUBNET%/24}")
  for dst in $routes; do
    case $dst in *[!0-9./]*) continue ;; esac
    addr=${dst%%/*}
    n=$(printf '%s' "$addr" | awk -F. '{ print NF }')
    [ "$n" -ge 1 ] && [ "$n" -le 4 ] || continue
    if [ "$dst" != "$addr" ]; then len=${dst#*/}; else len=$((n * 8)); fi
    case $len in "" | *[!0-9]*) continue ;; esac
    [ "$len" -ge 1 ] && [ "$len" -le 32 ] || continue
    while [ "$n" -lt 4 ]; do
      addr=$addr.0
      n=$((n + 1))
    done
    case $addr in 127.* | 169.254.*) continue ;; esac
    in_list "$dst" "$used" && continue
    # Overlap: the shorter prefix of the two is the same.
    m=$len
    [ "$m" -le 24 ] || m=24
    r=$(((0xFFFFFFFF << (32 - m)) & 0xFFFFFFFF))
    [ $(($(ip_int "$addr") & r)) -eq $((want & r)) ] && printf '%s\n' "$dst"
  done
  return 0
}

choose_subnet() {
  local used n old
  old=$(kv_get "$DIR/.env" POLVO_NET_SUBNET)
  if [ -n "$SUBNET" ]; then
    :
  elif [ -n "$old" ]; then
    SUBNET=$old
    return 0
  else
    SUBNET=172.30.44.0/24
  fi
  used=$(rt network ls -q 2>/dev/null | while read -r id; do
    rt network inspect "$id" --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null
  done | awk -v own="${PROJECT}_polvo_net" '$1 != own { for (i = 2; i <= NF; i++) print $i }')
  if in_list "$SUBNET" "$used"; then
    [ -z "$(kv_get "$DIR/.env" POLVO_NET_SUBNET)" ] || fail "the network $SUBNET is used by another Docker network; choose one with --subnet"
    # 172.30.46 is the development stack's, 172.30.48 the isolation suite's.
    for n in 50 51 52 53 54 55 56 57 58 59; do
      if ! in_list "172.30.$n.0/24" "$used"; then
        step ports warn "the network $SUBNET is taken by another Docker network; using 172.30.$n.0/24"
        SUBNET=172.30.$n.0/24
        warn_routes "$used $old"
        return 0
      fi
    done
    fail "no free 172.30.x.0/24 network; choose one with --subnet"
  fi
  warn_routes "$used $old"
}
warn_routes() {
  local over
  over=$(overlapping_routes "$1" | tr '\n' ' ' | sed 's/ $//')
  [ -z "$over" ] || step ports warn "the network $SUBNET overlaps a route of this machine ($over: a VPN or a LAN?). The app's ports or the agents' traffic may misbehave; if so, run again with another --subnet"
}

# ── 6. Settings (.env) and secrets ──────────────────────────────────────────────────────────
# DATABASE: postgres when the install has postgres.env (every install made before SQLite became
# the default, and --postgres), sqlite otherwise. An existing install keeps its database: moving
# one is export-settings / import-settings (README.md, Database), never a flag.
DATABASE=sqlite
choose_database() {
  CUR_STEP=database
  if [ -f "$DIR/postgres.env" ]; then
    DATABASE=postgres
  elif [ -f "$DIR/polvo.env" ]; then
    [ "$POSTGRES" -eq 0 ] || fail "this install runs on SQLite (it has polvo.env and no postgres.env); --postgres is for a new install. To move it to Postgres: README.md, Database"
    DATABASE=sqlite
  elif [ "$POSTGRES" -eq 1 ]; then
    DATABASE=postgres
  fi
}

write_settings() {
  local env=$DIR/.env old_version old_digest gw
  CUR_STEP=config
  gw=${SUBNET%.0/24}.1
  old_version=$(kv_get "$env" POLVO_VERSION)
  old_digest=$(kv_get "$env" POLVO_IMAGE_DIGEST)
  [ "$DIGEST_SET" -eq 1 ] || [ "$old_version" != "$VERSION" ] || DIGEST=$old_digest
  if [ "$DRY" -eq 0 ] && [ ! -f "$env" ]; then
    printf '# Settings Compose reads for this install (README.md in the repository'"'"'s deploy/workspace,\n# "Settings Compose reads"). Written by install.sh; a re-run keeps what you changed. No secrets here.\n' >"$env"
    chmod 0600 "$env"
  fi
  if [ -n "$old_version" ] && [ "$old_version$old_digest" != "$VERSION$DIGEST" ]; then
    kv_set "$env" POLVO_PREVIOUS_VERSION "$old_version"
    kv_set "$env" POLVO_PREVIOUS_DIGEST "$old_digest"
  fi
  kv_set "$env" COMPOSE_PROJECT_NAME "$PROJECT"
  kv_set "$env" POLVO_INSTALL_ID "$INSTALL_ID"
  [ "$LEGACY" -eq 0 ] || kv_set "$env" POLVO_INSTALL_LEGACY 1
  kv_set "$env" POLVO_VERSION "$VERSION"
  kv_set "$env" POLVO_IMAGE "$IMAGE"
  kv_set "$env" POLVO_IMAGE_DIGEST "$DIGEST"
  kv_set "$env" POLVO_HOST_PORT "$PORT"
  kv_set "$env" POLVO_HOST_PAGES_PORT "$PAGES_PORT"
  [ -z "$VOICE_PORT" ] || kv_set "$env" POLVO_HOST_VOICE_PORT "$VOICE_PORT"
  kv_set "$env" POLVO_NET_SUBNET "$SUBNET"
  kv_set "$env" POLVO_NET_GATEWAY "$gw"
  [ -n "$(kv_get "$env" POLVO_MEMORY)" ] || kv_set "$env" POLVO_MEMORY "$POLVO_MEMORY"
  [ -n "$(kv_get "$env" POLVO_DATA_VOLUME)" ] || kv_set "$env" POLVO_DATA_VOLUME "${PROJECT}_data"
  [ -n "$(kv_get "$env" POLVO_HARNESS_VOLUME)" ] || kv_set "$env" POLVO_HARNESS_VOLUME "${PROJECT}_harness"
  # The image of test-db (and of the live database on Postgres).
  [ -n "$(kv_get "$env" POLVO_PG_IMAGE)" ] || kv_set "$env" POLVO_PG_IMAGE "$PG_IMAGE_DEFAULT"
  if [ "$DATABASE" = postgres ]; then
    [ -n "$(kv_get "$env" POLVO_PG_VOLUME)" ] || kv_set "$env" POLVO_PG_VOLUME "${PROJECT}_pgdata"
    # bin/polvo adds compose.postgres.yaml itself; a plain `docker compose` in this folder names the
    # same two files (three in the same-path layout, which is kept).
    if same_path; then
      kv_set "$env" COMPOSE_FILE "compose.yaml:compose.postgres.yaml:compose.sandcrab.yaml"
    else
      kv_set "$env" COMPOSE_FILE "compose.yaml:compose.postgres.yaml"
    fi
  fi
  # How the polvo command reaches the runtime: for its own processes only.
  kv_set "$env" POLVO_RUNTIME "$RT_KIND"
  kv_set "$env" POLVO_RUNTIME_CLI "$RT_CLI"
  kv_set "$env" POLVO_DOCKER_CONTEXT "$RT_CONTEXT"
  kv_set "$env" POLVO_DOCKER_HOST "$RT_HOST"
  kv_set "$env" POLVO_COMPOSE "$RT_COMPOSE"
  kv_set "$env" POLVO_RUNTIME_OWNED "$RT_OWNED"
  kv_set "$env" POLVO_SOURCE "$SOURCE"
  step config ok "settings in $env (polvo $VERSION${DIGEST:+@$DIGEST}, project $PROJECT, database $DATABASE)"
}

# Writes the secret files once, 0600: polvo.env and test-postgres.env, and postgres.env on Postgres.
# Secrets go through the environment of awk, never its arguments (visible to ps), and are never
# printed. A re-run never rewrites a secret.
write_secrets() {
  local have_n=0 f pg tpg auth key token stage files="polvo.env test-postgres.env" want=2 list
  CUR_STEP=secrets
  if [ "$DATABASE" = postgres ]; then
    files="polvo.env postgres.env test-postgres.env"
    want=3
  fi
  list=$(printf '%s' "$files" | sed 's/ /, /g')
  for f in $files; do [ -f "$DIR/$f" ] && have_n=$((have_n + 1)); done
  if [ "$have_n" -eq "$want" ]; then
    update_urls
    step secrets ok "kept the existing secrets ($list; never rewritten)"
    return 0
  fi
  [ "$have_n" -eq 0 ] || fail "only some of $list are in $DIR. Not overwriting any: restore the missing ones from your copy, or move them all away to make new ones (saved logins in the database then become unreadable)"
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would generate the database passwords, BETTER_AUTH_SECRET, CREDENTIALS_MASTER_KEY and POLVO_SETUP_TOKEN with openssl rand into $list (0600)"
    return 0
  fi
  pg=$(openssl rand -hex 24)
  tpg=$(openssl rand -hex 24)
  auth=$(openssl rand -hex 32)
  key=$(openssl rand -hex 32)
  token=$(openssl rand -hex 16)
  [ ${#pg} -eq 48 ] && [ ${#tpg} -eq 48 ] && [ ${#auth} -eq 64 ] && [ ${#key} -eq 64 ] && [ ${#token} -eq 32 ] ||
    fail "openssl rand did not give the expected output"
  stage=$(mktemp -d "$DIR/.secrets.XXXXXX")
  SECRETS_STAGE=$stage
  # On SQLite the DATABASE_URL line stays commented out, as env.example has it.
  PG="$pg" TPG="$tpg" AUTH="$auth" KEY="$key" TOKEN="$token" PORT="$PORT" PAGES="$PAGES_PORT" RUNS="$MAX_RUNS" DB="$DATABASE" \
    awk '
      /^#?DATABASE_URL=/ && ENVIRON["DB"] == "postgres" { print "DATABASE_URL=postgres://polvo:" ENVIRON["PG"] "@db:5432/polvo"; next }
      /^POLVO_TEST_PG_URL=/ { print "POLVO_TEST_PG_URL=postgres://postgres:" ENVIRON["TPG"] "@127.0.0.1:5442/postgres"; next }
      /^POLVO_PUBLIC_URL=/ { print "POLVO_PUBLIC_URL=http://localhost:" ENVIRON["PORT"]; next }
      /^POLVO_PAGES_URL=/ { print "POLVO_PAGES_URL=http://localhost:" ENVIRON["PAGES"]; next }
      /^BETTER_AUTH_SECRET=/ { print "BETTER_AUTH_SECRET=" ENVIRON["AUTH"]; next }
      /^CREDENTIALS_MASTER_KEY=/ { print "CREDENTIALS_MASTER_KEY=" ENVIRON["KEY"]; next }
      /^POLVO_SETUP_TOKEN=/ { print "POLVO_SETUP_TOKEN=" ENVIRON["TOKEN"]; next }
      /^POLVO_MAX_RUNS=/ { print "POLVO_MAX_RUNS=" ENVIRON["RUNS"]; next }
      /^#POLVO_REQUIRE_ISOLATION=1/ { print "POLVO_REQUIRE_ISOLATION=1"; next }
      { print }
    ' "$DIR/env.example" >"$stage/polvo.env"
  if [ "$DATABASE" = postgres ]; then
    PG="$pg" awk '/^POSTGRES_PASSWORD=/ { print "POSTGRES_PASSWORD=" ENVIRON["PG"]; next } { print }' "$DIR/postgres.env.example" >"$stage/postgres.env"
  fi
  TPG="$tpg" awk '/^POSTGRES_PASSWORD=/ { print "POSTGRES_PASSWORD=" ENVIRON["TPG"]; next } { print }' "$DIR/test-postgres.env.example" >"$stage/test-postgres.env"
  pg="" tpg="" auth="" key="" token=""
  if ! grep -q '^CREDENTIALS_MASTER_KEY=[0-9a-f]\{64\}$' "$stage/polvo.env" || ! grep -q '^POLVO_REQUIRE_ISOLATION=1$' "$stage/polvo.env"; then
    fail "env.example has an unexpected shape; secrets not written"
  fi
  if [ "$DATABASE" = postgres ]; then
    grep -q '^DATABASE_URL=postgres://polvo:[0-9a-f]\{48\}@db:5432/polvo$' "$stage/polvo.env" || fail "env.example has an unexpected shape; secrets not written"
  else
    ! grep -q '^DATABASE_URL=\|^POLVO_DB=' "$stage/polvo.env" || fail "env.example names a database; on SQLite it must not. Secrets not written"
  fi
  for f in $files; do
    chmod 0600 "$stage/$f"
    mv "$stage/$f" "$DIR/$f"
  done
  rm -rf -- "$stage"
  SECRETS_STAGE=""
  step secrets ok "generated in $DIR ($list; 0600, never printed)"
  step secrets warn "keep a copy of $DIR/polvo.env in your password manager: its CREDENTIALS_MASTER_KEY is the only key to the saved logins, and backups leave it out unless you ask (polvo backup --include-secrets)"
}

# A changed host port changes the addresses in polvo.env (not secrets); only the localhost form
# install.sh wrote is updated, anything you set yourself stays.
update_urls() {
  local f=$DIR/polvo.env cur
  cur=$(kv_get "$f" POLVO_PUBLIC_URL)
  case $cur in http://localhost:[0-9]*) [ "$cur" = "http://localhost:$PORT" ] || kv_set "$f" POLVO_PUBLIC_URL "http://localhost:$PORT" ;; esac
  cur=$(kv_get "$f" POLVO_PAGES_URL)
  case $cur in http://localhost:[0-9]*) [ "$cur" = "http://localhost:$PAGES_PORT" ] || kv_set "$f" POLVO_PAGES_URL "http://localhost:$PAGES_PORT" ;; esac
}

# ── 7. Image, volumes, start, verify ────────────────────────────────────────────────────────
POLVO_CMD=""
start_stack() {
  local v rc env=$DIR/.env
  POLVO_CMD=$DIR/bin/polvo
  CUR_STEP=image
  step image start "Getting the image $IMAGE:$VERSION${DIGEST:+@$DIGEST}"
  run "$POLVO_CMD" pull || fail "the image could not be pulled (see above). Nothing was started; volumes were not created"
  step image ok "image ready"
  CUR_STEP=volumes
  for v in $(run_volume_names); do
    if rt volume inspect "$v" >/dev/null 2>&1; then
      note "volume $v exists and is this install's (kept)"
    elif [ "$DRY" -eq 1 ]; then
      note "[dry-run] would create volume $v (label $INSTALL_LABEL=$INSTALL_ID)"
    else
      rt volume create --label "$INSTALL_LABEL=$INSTALL_ID" --label "$DIR_LABEL=$DIR" "$v" >/dev/null || fail "could not create volume $v"
      note "created volume $v"
    fi
  done
  step volumes ok "volumes ready"
  CUR_STEP=start
  step start start "Starting polvo and waiting for it to be healthy (the first start runs the migrations)"
  rc=0
  run "$POLVO_CMD" start || rc=$?
  # polvo start exits 5, and has stopped the stack, when the API refused to boot because its
  # self-test of the walls failed (POLVO_REQUIRE_ISOLATION=1). Any other failure is stopped here,
  # so `restart: unless-stopped` does not loop it, even across a reboot.
  if [ "$rc" -eq 5 ]; then
    fail "the isolation self-test failed on this runtime ($RT_KIND) when polvo started, so the API refused to run and the stack was stopped: agents would not be walled off. See: $POLVO_CMD logs workspace; $POLVO_CMD doctor shows more." 5
  elif [ "$rc" -ne 0 ]; then
    if run "$POLVO_CMD" stop; then
      fail "polvo did not start, so the stack was stopped (it would restart in a loop). See: $POLVO_CMD logs workspace"
    fi
    fail "polvo did not start, and stopping it failed too; stop it yourself: $POLVO_CMD stop. See: $POLVO_CMD logs workspace"
  fi
  step start ok "healthy"
  CUR_STEP=verify
  step verify start "Checking the walls between agents (the isolation self-test)"
  rc=0
  run "$POLVO_CMD" verify || rc=$?
  if [ "$rc" -ne 0 ]; then
    if run "$POLVO_CMD" stop; then
      fail "the isolation check failed on this runtime ($RT_KIND), so polvo was stopped: agents would not be walled off. The failing line is above. $POLVO_CMD doctor shows more." 5
    fi
    fail "the isolation check failed on this runtime ($RT_KIND), and stopping polvo failed too: stop it yourself ($POLVO_CMD stop). Agents would not be walled off. The failing line is above." 5
  fi
  step verify ok "every wall holds"
}

open_browser() {
  local url=http://localhost:$PORT
  CUR_STEP=open
  if [ "$NO_OPEN" -eq 1 ]; then
    step open skip "not opening the browser (--no-open): $url"
  elif [ "$OS" = macos ] && have open; then
    run open "$url" || true
    step open ok "opened $url"
  elif have xdg-open && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    run xdg-open "$url" >/dev/null 2>&1 || true
    step open ok "opened $url"
  else
    step open skip "no browser here; open $url"
  fi
}

# ── Uninstall ───────────────────────────────────────────────────────────────────────────────
uninstall() {
  local a
  CUR_STEP=uninstall
  [ -x "$DIR/bin/polvo" ] && [ -f "$DIR/.polvo-install" ] || fail "no polvo install at $DIR (give --dir)"
  a=()
  [ "$DELETE_DATA" -eq 0 ] || a+=(--delete-data)
  [ "$YES" -eq 0 ] || a+=(--yes)
  step uninstall start "Removing polvo's containers from $DIR"
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would run: $DIR/bin/polvo uninstall ${a[*]-}"
    note "[dry-run] that stops and removes the containers and network; volumes are deleted only with --delete-data and a second yes"
    exit 0
  fi
  if [ "$JSON" -eq 1 ] || ! interactive; then export POLVO_NONINTERACTIVE=1; fi
  "$DIR/bin/polvo" uninstall ${a[@]+"${a[@]}"} || fail "uninstall stopped (see above)"
  step uninstall finished "the containers are removed"
  exit 0
}

# ── Volumes a removed install left behind (N4) ──────────────────────────────────────────────
# An install whose folder was deleted without `polvo uninstall --delete-data` leaves its three
# volumes, labelled with an id nothing knows any more, so no polvo command deletes them. This
# deletes those of this project's names, and only when each one: carries a polvo install id (32
# hex) that is not this install's; was made for a folder (DIR_LABEL, on volumes made since that
# label exists) that no longer holds an install with that id; and has no container with that id
# left. Unlabelled volumes and any other label are never touched. The names are listed, then you
# type "delete" (--yes is that answer).
delete_orphan_volumes() {
  local vols v label home ids cur_id doomed="" answer
  check_platform
  CUR_STEP=orphans
  detect_runtime || fail "no container runtime answers; nothing was deleted" 3
  CUR_STEP=orphans
  PROJECT=${PROJECT:-$(kv_get "$DIR/.env" COMPOSE_PROJECT_NAME)}
  PROJECT=${PROJECT:-$PROJECT_DEFAULT}
  cur_id=$(kv_get "$DIR/.env" POLVO_INSTALL_ID)
  step orphans start "Volumes of project $PROJECT that a removed polvo install left behind"
  vols=$(rt volume ls -q 2>/dev/null) || fail "cannot list the volumes on the runtime; nothing was deleted"
  for v in $(volume_names); do
    in_list "$v" "$vols" || continue
    if ! label=$(rt volume inspect "$v" --format "{{index .Labels \"$INSTALL_LABEL\"}}" 2>/dev/null); then
      note "$v: cannot be read; kept"
      continue
    fi
    label=$(no_value "$label")
    if [ -z "$label" ]; then
      note "$v: no polvo install label (made before labels, or not polvo's); kept. Not polvo's to delete"
      continue
    fi
    case $label in *[!0-9a-f]*)
      note "$v: its label ($label) is not a polvo install id; kept"
      continue
      ;;
    esac
    if [ "${#label}" -ne 32 ]; then
      note "$v: its label ($label) is not a polvo install id; kept"
      continue
    fi
    if [ "$label" = "$cur_id" ]; then
      note "$v: this install's own (install id $label); kept. To delete it: $DIR/bin/polvo uninstall --delete-data"
      continue
    fi
    home=$(no_value "$(rt volume inspect "$v" --format "{{index .Labels \"$DIR_LABEL\"}}" 2>/dev/null || true)")
    if [ -n "$home" ] && [ "$(kv_get "$home/.env" POLVO_INSTALL_ID)" = "$label" ]; then
      note "$v: the install at $home is still there; kept. To delete it: $home/bin/polvo uninstall --delete-data"
      continue
    fi
    ids=$(rt ps -a -q --filter "label=$INSTALL_LABEL=$label" 2>/dev/null) || fail "cannot list the containers on the runtime; nothing was deleted"
    if [ -n "$ids" ]; then
      note "$v: containers of install $label still exist ($RT_CLI ps -a --filter label=$INSTALL_LABEL=$label); kept"
      continue
    fi
    note "$v: made by polvo install $label${home:+ for $home}, which is gone"
    doomed="$doomed $v"
  done
  if [ -z "$doomed" ]; then
    step orphans finished "no volume to delete"
    exit 0
  fi
  human ""
  human "Deleting these volumes cannot be undone:$doomed"
  human "They hold that install's database (every account, chat and saved login), its repositories,"
  human "memory and agent homes, and its CLIs. Without its folder's postgres.env and polvo.env they"
  human "cannot be used again; a backup file made with polvo backup is the way to keep the data."
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would run: $RT_CLI volume rm$doomed"
    step orphans finished "dry run: nothing deleted"
    exit 0
  fi
  if [ "$YES" -eq 1 ]; then
    answer=delete
  elif interactive; then
    printf 'Type "delete" to delete%s: ' "$doomed" >&2
    read -r answer <"$TTY" || answer=""
  else
    fail "deleting needs a terminal to type \"delete\", or --yes; nothing was deleted"
  fi
  [ "$answer" = delete ] || fail "cancelled; nothing was deleted"
  for v in $doomed; do
    rt volume rm "$v" >/dev/null || fail "could not delete $v (in use?); the ones before it are deleted"
    note "deleted volume $v"
  done
  step orphans finished "deleted:$doomed"
  exit 0
}

# ── The install's lock ──────────────────────────────────────────────────────────────────────
# The same lock as polvo's (bin/polvo, take_lock): one command that changes the stack at a time
# (N8). Under polvo upgrade this script shares the upgrade's (POLVO_LOCK_OWNER); the polvo start it
# runs shares this one. A lock whose pid no longer runs is taken over, with a warning.
LOCK_HELD=0
take_lock() {
  local l=$DIR/.polvo.lock pid
  [ "$DRY" -eq 0 ] && [ "$LOCK_HELD" -eq 0 ] || return 0
  pid=$(cat "$l/pid" 2>/dev/null || true)
  if [ -n "${POLVO_LOCK_OWNER:-}" ] && [ "$pid" = "$POLVO_LOCK_OWNER" ]; then
    LOCK_HELD=1
    return 0
  fi
  if ! mkdir "$l" 2>/dev/null; then
    pid=$(cat "$l/pid" 2>/dev/null || true)
    case $pid in
      "" | *[!0-9]*) fail "another polvo command holds this install's lock ($l, no pid recorded). If none is running, remove it: rm -r $l" ;;
    esac
    if kill -0 "$pid" 2>/dev/null; then
      fail "another polvo command (upgrade, rollback, restore, uninstall, start, stop, restart or install.sh) is running on this install, pid $pid. Wait for it to end, then run this again. If pid $pid is not polvo, remove the lock: rm -r $l"
    fi
    mv "$l" "$l.stale.$$" 2>/dev/null || fail "the lock $l changed while it was checked; run this again"
    if [ "$(cat "$l.stale.$$/pid" 2>/dev/null || true)" != "$pid" ]; then
      mv "$l.stale.$$" "$l" 2>/dev/null || true
      fail "another polvo command took the lock just now; run this again"
    fi
    rm -rf -- "$l.stale.$$"
    step "$CUR_STEP" warn "took over a stale lock: pid $pid, which held it, no longer runs (killed or crashed)"
    mkdir "$l" 2>/dev/null || fail "another polvo command took the lock just now; run this again"
  fi
  LOCK=$l
  LOCK_HELD=1
  echo "$$" >"$LOCK/pid"
  export POLVO_LOCK_OWNER=$$
}

# ── Main ────────────────────────────────────────────────────────────────────────────────────
EXISTING=0
EXISTING_DIR=0
[ ! -f "$DIR/.polvo-install" ] || EXISTING_DIR=1
main() {
  [ "$UNINSTALL" -eq 0 ] || uninstall
  [ "$ORPHANS" -eq 0 ] || delete_orphan_volumes
  [ "$DRY" -eq 0 ] || human "Dry run: nothing will be changed; every change is printed instead."
  check_platform
  check_tools
  choose_source
  PROJECT=${PROJECT:-$(kv_get "$DIR/.env" COMPOSE_PROJECT_NAME)}
  PROJECT=${PROJECT:-$PROJECT_DEFAULT}
  IMAGE=${IMAGE:-$(kv_get "$DIR/.env" POLVO_IMAGE)}
  IMAGE=${IMAGE:-$DEFAULT_IMAGE}
  # A different version on an install that runs goes through polvo upgrade: backup first, and back
  # to this version when the new one fails.
  local installed
  installed=$(kv_get "$DIR/.env" POLVO_VERSION)
  if [ "$FROM_UPGRADE" -eq 0 ] && [ "$NO_START" -eq 0 ] && [ -n "$installed" ] && [ "$installed" != "$VERSION" ] && [ -x "$DIR/bin/polvo" ]; then
    CUR_STEP=upgrade
    step upgrade start "polvo $installed is installed here; upgrading to $VERSION with polvo upgrade"
    if [ "$DRY" -eq 1 ]; then
      note "[dry-run] would run: $DIR/bin/polvo upgrade $VERSION${DIGEST:+ --digest $DIGEST}"
      exit 0
    fi
    exec "$DIR/bin/polvo" upgrade "$VERSION" ${DIGEST:+--digest "$DIGEST"}
  fi
  # Before anything changes: --postgres on a SQLite install is refused here.
  choose_database
  # An existing install is locked before anything is read for a change; a new one once its
  # folder exists (a lock inside an empty folder would make it look taken).
  [ "$EXISTING_DIR" -eq 0 ] || take_lock
  if ! detect_runtime; then
    install_runtime
  fi
  check_ownership
  size_resources
  prepare_dir
  take_lock
  fetch_files
  choose_ports
  choose_subnet
  write_settings
  write_secrets
  if [ "$NO_START" -eq 1 ]; then
    CUR_STEP=finish
    step finish finished "files and settings written (--no-start)"
    exit 0
  fi
  start_stack
  open_browser
  CUR_STEP=finish
  step finish finished "polvo $VERSION runs at http://localhost:$PORT"
  [ "$DRY" -eq 0 ] || exit 0
  human ""
  human "Next:"
  human "  1. Open http://localhost:$PORT and enter the one-time setup code. It is the POLVO_SETUP_TOKEN"
  human "     line of $DIR/polvo.env (readable by you only):"
  human "       grep '^POLVO_SETUP_TOKEN=' $DIR/polvo.env"
  human "  2. Install Claude Code or Cursor from the plugin's page and paste its token or key."
  human "  3. The polvo command: $DIR/bin/polvo help. To type just \`polvo\`, add this line to your"
  human "     shell's startup file (~/.zshrc on a Mac) yourself:"
  human "       export PATH=\"$DIR/bin:\$PATH\""
}

main
