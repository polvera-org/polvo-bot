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
# Run it as yourself, not root or sudo (--allow-root overrides on macOS). POLVO_TTY and
# POLVO_NONINTERACTIVE are hooks for its tests: POLVO_TTY (a file of answers) counts only with
# POLVO_INSTALL_TEST=1, and POLVO_NONINTERACTIVE=1 only ever turns the questions off. With
# POLVO_TTY, POLVO_TTY_OUT=1 stands for an output on the terminal too.
#
# Server mode (issue #73): as root on Linux (sudo, or `curl ... | sudo bash`) it installs polvo as
# this server's service instead: the install in /opt/polvo with `polvo` linked into
# /usr/local/bin, the data in the host folders /var/lib/polvo and /opt/polvo-harness
# (compose.sandcrab.yaml), SQLite only. It asks three things (the URL, the pages URL, the Sandcrab
# sandbox; --public-url, --pages-url, --sandbox), shows one summary and asks once before it changes
# the machine; with no terminal it takes every default and the flags. Polvo still listens on
# 127.0.0.1 only: the reverse proxy, or Tailscale, is the public side, and none is installed here.
# A second run repairs, upgrades, or applies a changed flag. POLVO_SERVER_ROOT (with
# POLVO_INSTALL_TEST=1 only) puts every server path under a test folder.
#
# Exit codes: 0 done; 1 failed; 2 bad usage; 3 no usable runtime (none, declined, or not running);
# 4 a runtime was installed and needs a step of yours (licence, group, login) before a re-run;
# 5 the isolation check failed (the stack was stopped, or the message says to stop it); 6 the Compose project or a volume of that
# name exists on the runtime and is not this install's (choose --project); 7 (server) Polvo is
# installed and running, but on users isolation although --sandbox yes asked for the sandbox,
# which could not be turned on (only a yes typed on a terminal accepts that; --yes does not).
set -euo pipefail
umask 077
# A systemd service (polvo-update, which runs polvo upgrade, which runs this) has no HOME: take the
# user's home from the passwd entry, which is what ~ expands to when HOME is unset.
if [ -z "${HOME:-}" ]; then HOME=$(cd ~ 2>/dev/null && pwd) || HOME=/; export HOME; fi

# ── Settings a release or the owner changes ─────────────────────────────────────────────────
# The version a release installs, the image digest it pins and the sha256 of every other file it
# ships: a release's install.sh has all three stamped in by release-assets.sh (run by
# .github/workflows/image.yml). In a clone they stay as below, and API_VERSION in
# apps/api/src/compose.ts is the version; DEFAULT_VERSION is raised with it (a test holds them
# equal), so an unstamped copy, piped or downloaded, fetches the release of this version.
DEFAULT_VERSION=0.4.0
DEFAULT_DIGEST=
RELEASE_SUMS=""
DEFAULT_IMAGE=ghcr.io/polvera-org/polvo
# For a sandboxed install (issue #73), also stamped by release-assets.sh and empty in a clone: the
# sandbox template image's digest (the `base` stage of Dockerfile, linux/amd64, published by the
# same workflow), and the Sandcrab release it runs on, from deploy/sandcrab/sandcrab.pin (x86_64
# Linux only). SANDCRAB_FILES are the Sandcrab files a release ships, as
# <asset name>=<path in deploy/sandcrab/>; RELEASE_SUMS and SHA256SUMS cover them too. A server
# install puts them in <install dir>/sandcrab/<asset name>; `polvo sandbox` reads them there, and
# reads the pins above as text from the install dir's copy of this file.
DEFAULT_SANDBOX_IMAGE=ghcr.io/polvera-org/polvo-isolation
DEFAULT_SANDBOX_DIGEST=
SANDCRAB_VERSION=
SANDCRAB_ARCHIVE=
SANDCRAB_SHA256=
SANDCRAB_FILES="sandcrab-server.toml=server.toml sandcrab-server.service=sandcrab-server.service sandcrab-polvo.conf=polvo.conf sandcrab-template.toml=templates/polvo/sandcrab.toml"
# Release assets live at <base>/v<version>/<file>, with SHA256SUMS and its signature bundle
# SHA256SUMS.sigstore.json beside them (a GitHub artifact attestation made by the workflow below,
# on the tag v<version>). With the GitHub CLI (gh) present the signature is checked; without it the
# installer says so. Setting POLVO_RELEASE_BASE_URL fetches from elsewhere (tests, mirrors): the
# embedded sums and the signature still apply.
RELEASE_BASE_URL=${POLVO_RELEASE_BASE_URL:-https://github.com/polvera-org/polvo-bot/releases/download}
RELEASE_REPO=polvera-org/polvo-bot
RELEASE_WORKFLOW=.github/workflows/image.yml
# A pre-release build of a version branch vX.Y.Z (X.Y.Z-pre.<commits>.g<commit, 12 hex>) is
# published by its own workflow on that branch, as the GitHub release prerelease-<version>, with
# the same files and signature a release has (docs/releasing.md, "Pre-releases"). The same regular
# expression is in polvo and prerelease.yml.
PRE_WORKFLOW=.github/workflows/prerelease.yml
PRE_VERSION_RE='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-pre\.([1-9][0-9]*)\.g([0-9a-f]{12})$'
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
SHIPPED_FILES="compose.yaml compose.postgres.yaml compose.sandcrab.yaml compose.voice.yaml seccomp.json env.example postgres.env.example test-postgres.env.example polvo install.sh backup.sh restore.sh polvo-update.path polvo-update.service"

# ── Output ──────────────────────────────────────────────────────────────────────────────────
JSON=0
DRY=0
# fd 3 is the original stdout: the JSON lines go there. With --json, stdout is sent to stderr
# (after the flags are read), so nothing else, not even a command's own output, lands among them.
exec 3>&1
human() { printf '%s\n' "$*"; }
json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\t\n' '  '; }
# release_tag <version>: the GitHub tag a version's files are published under; release_url
# <version>: their folder. signer_of and source_ref_of: what its signature must name.
release_tag() { if [[ $1 =~ $PRE_VERSION_RE ]]; then printf 'prerelease-%s' "$1"; else printf 'v%s' "$1"; fi; }
release_url() { printf '%s/%s' "$RELEASE_BASE_URL" "$(release_tag "$1")"; }
signer_of() { if [[ $1 =~ $PRE_VERSION_RE ]]; then printf '%s' "$PRE_WORKFLOW"; else printf '%s' "$RELEASE_WORKFLOW"; fi; }
source_ref_of() { if [[ $1 =~ $PRE_VERSION_RE ]]; then printf 'refs/heads/v%s' "${1%%-*}"; else printf 'refs/tags/v%s' "$1"; fi; }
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
# terminal_out: stdout and stderr are both a terminal, so nothing printed lands in a kept log
# (`| tee install.log`, `2>&1 >file`). With the test hook POLVO_TTY, POLVO_TTY_OUT=1 says so.
terminal_out() {
  if [ -n "$TEST_TTY" ]; then
    [ "${POLVO_TTY_OUT:-}" = 1 ]
    return
  fi
  [ -t 1 ] && [ -t 2 ]
}
# ask <question>: yes with --yes; else the answer typed on the terminal; no terminal: no.
ask() {
  local answer
  [ "$YES" -eq 1 ] && return 0
  interactive || return 1
  printf '%s [y/N] ' "$1" >&2
  read -r answer <&4 || answer=""
  case $answer in y | Y | yes | Yes) return 0 ;; esac
  return 1
}
# ask_explicit <question>: like ask, but --yes does not count.
ask_explicit() {
  local answer
  interactive || return 1
  printf '%s [y/N] ' "$1" >&2
  read -r answer <&4 || answer=""
  case $answer in y | Y | yes | Yes) return 0 ;; esac
  return 1
}

# ── Flags ───────────────────────────────────────────────────────────────────────────────────
DIR=${POLVO_HOME:-$HOME/.polvo}
VERSION=""
DIGEST=""
DIGEST_SET=0
DIGEST_FROM_RELEASE=0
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
PUBLIC_URL_ARG=""
PAGES_URL_ARG=""
SANDBOX_ARG=""
DIR_ARG=0
# A server install's answers (#73): the two addresses, whether they were given this run, and
# whether polvo must restart to read a changed polvo.env.
PUBLIC_URL=""
PAGES_URL=""
URLS_GIVEN=0
RESTART=0

usage() {
  cat <<'EOF'
install.sh: install, repair, upgrade or remove polvo in a container (deploy/workspace/README.md).

  --dir <path>              install dir (default ~/.polvo; POLVO_HOME sets it too)
  --version <v>             polvo version (default: the clone's, or this release's)
  --digest sha256:<hex>     pin the image to this digest (from the release notes; a release's
                            install.sh has its own version's built in)
  --digest-from-release     with --digest, on a release: that digest was read from the release's
                            install.sh (polvo upgrade does this); it must be the one in the
                            install.sh downloaded and checked here, else nothing is installed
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
  --allow-root              macOS: run as root anyway (refused by default: the install lands in
                            your HOME, and must be yours). On Linux, root is the server install

As root on Linux (a server; the install is /opt/polvo, the data /var/lib/polvo):
  --public-url <url>        the address Polvo is reached at: localhost (default; through an SSH
                            tunnel), a name (polvo.example.com, served as https://) or
                            https://<name>[:port]. http:// only for localhost
  --pages-url <url>         the address of published pages: another origin (default: worked out
                            from --public-url: https://pages.<name>, or <name>:8443 for a *.ts.net
                            name or an IP address, or localhost's pages port)
  --sandbox yes|no          run each agent run in its own Sandcrab sandbox (default yes where the
                            server supports it and has 4 GB of memory or more). When yes cannot
                            be turned on, Polvo runs on users isolation and the run exits 7,
                            unless you answer y or yes to "Continue without the sandbox?
                            [y/N]" on a terminal (Enter means no; --yes does not answer it)
  With no terminal every default is taken, and --yes takes them on a terminal too. Docker is
  installed only with --install-runtime=get-docker.

Exit codes: 0 done; 1 failed; 2 bad usage; 3 no usable container runtime; 4 a runtime was
installed and needs a step of yours, then a re-run; 5 the isolation check failed (the stack was
stopped); 6 a project, volume or folder of that name is not this install's; 7 running on users
isolation although --sandbox yes asked for the sandbox.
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
    --dir | --version | --digest | --image | --project | --port | --pages-port | --subnet | --source | --install-runtime | --public-url | --pages-url | --sandbox)
      if [ -z "$val" ]; then
        [ $# -ge 2 ] || usage_fail "$opt needs a value"
        val=$2
        shift
      fi
      ;;
  esac
  case $opt in
    --dir)
      DIR=$val
      DIR_ARG=1
      ;;
    --public-url) PUBLIC_URL_ARG=$val ;;
    --pages-url) PAGES_URL_ARG=$val ;;
    --sandbox) SANDBOX_ARG=$val ;;
    --version) VERSION=$val ;;
    --digest)
      DIGEST=$val
      DIGEST_SET=1
      ;;
    --digest-from-release) DIGEST_FROM_RELEASE=1 ;;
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
# The answers are read in order from one open terminal (fd 4), so a file of answers in the tests
# reads line by line, as typing does. Opened only when there is one; every read is behind
# interactive.
if interactive; then exec 4<"$TTY"; fi
[ "$ORPHANS" -eq 0 ] || [ "$UNINSTALL" -eq 0 ] || usage_fail "--delete-orphan-volumes is a command of its own; not with --uninstall"

case $INSTALL_RUNTIME in "" | colima | docker-desktop | get-docker | none) ;; *) usage_fail "--install-runtime is colima, docker-desktop, get-docker or none" ;; esac
case $WAIT_RUNTIME in "" | *[!0-9]*) [ -z "$WAIT_RUNTIME" ] || usage_fail "--wait-runtime takes seconds" ;; esac
for p in "$PORT" "$PAGES_PORT"; do
  case $p in "") ;; *[!0-9]*) usage_fail "a port is a number" ;; *) [ "$p" -ge 1024 ] && [ "$p" -le 65535 ] || usage_fail "ports must be 1024-65535" ;; esac
done
case $PROJECT in "") ;; *[!a-z0-9_-]* | [!a-z0-9]*) usage_fail "--project: lower-case letters, digits, '-' and '_', starting with a letter or digit" ;; esac
[ -z "$DIGEST" ] || [[ $DIGEST =~ ^sha256:[0-9a-f]{64}$ ]] || usage_fail "--digest is sha256:<64 hex>"
[ "$DIGEST_FROM_RELEASE" -eq 0 ] || [ -n "$DIGEST" ] || usage_fail "--digest-from-release needs --digest sha256:<64 hex>"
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

# Server mode (#73): root on Linux. Its paths are fixed; POLVO_SERVER_ROOT moves them all under a
# test folder, and counts only under POLVO_INSTALL_TEST=1 (like POLVO_TTY). What it prints names
# the real paths (SHOWN_*).
SRV_ROOT=""
if [ "${POLVO_INSTALL_TEST:-}" = 1 ] && [ -n "${POLVO_SERVER_ROOT:-}" ]; then SRV_ROOT=${POLVO_SERVER_ROOT%/}; fi
SHOWN_DIR=/opt/polvo
SHOWN_DATA=/var/lib/polvo
SHOWN_HARNESS=/opt/polvo-harness
SERVER_DIR=$SRV_ROOT$SHOWN_DIR
SERVER_LINK=$SRV_ROOT/usr/local/bin/polvo
# The same test folder for the polvo commands this script runs (polvo's own hook).
[ -z "$SRV_ROOT" ] || export POLVO_SANDBOX_ROOT=$SRV_ROOT
SERVER=0
if [ "$(id -u)" -eq 0 ] && [ "$(uname -s)" = Linux ]; then SERVER=1; fi
case $SANDBOX_ARG in "" | yes | no) ;; *) usage_fail "--sandbox is yes or no" ;; esac
if [ "$SERVER" -eq 1 ]; then
  if [ "$DIR_ARG" -eq 1 ] && [ "$DIR" != "$SERVER_DIR" ]; then
    usage_fail "a server install (root on Linux) lives in $SHOWN_DIR; --dir is for an install as yourself"
  fi
  DIR=$SERVER_DIR
  [ "$POSTGRES" -eq 0 ] || usage_fail "--postgres is not offered on a server install in this release: Postgres has not been tried with the host-folder layout. Run it again without --postgres (SQLite)"
else
  [ -z "$PUBLIC_URL_ARG$PAGES_URL_ARG" ] || usage_fail "--public-url and --pages-url are for a server install (as root on Linux: sudo bash install.sh); an install as yourself is reached at http://localhost:<port>"
  [ -z "$SANDBOX_ARG" ] || usage_fail "--sandbox: sandboxes need a root install on Linux (sudo bash install.sh)"
fi
# The files a run fetches: a server install also takes the release's Sandcrab files.
SANDCRAB_ASSETS=""
for e in $SANDCRAB_FILES; do SANDCRAB_ASSETS="$SANDCRAB_ASSETS ${e%%=*}"; done
FETCH_FILES=$SHIPPED_FILES
[ "$SERVER" -eq 0 ] || FETCH_FILES="$SHIPPED_FILES$SANDCRAB_ASSETS"

# m8: as yourself. Under sudo the install would be root's, in your HOME.
if [ "$SERVER" -eq 0 ] && [ "$(id -u)" -eq 0 ] && [ "$ALLOW_ROOT" -eq 0 ]; then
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
SB_TMP=""
SB_CHECK_TMP=""
cleanup() {
  [ -z "$STAGE" ] || rm -rf -- "$STAGE"
  [ -z "$SECRETS_STAGE" ] || rm -rf -- "$SECRETS_STAGE"
  [ -z "$GD_TMP" ] || rm -rf -- "$GD_TMP"
  [ -z "$LOCK" ] || rm -rf -- "$LOCK"
  [ -z "$SB_TMP" ] || rm -f -- "$SB_TMP"
  [ -z "$SB_CHECK_TMP" ] || rm -rf -- "$SB_CHECK_TMP"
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
# version_newer <a> <b>: a is a later release than b, as polvo orders them (polvo's own copy):
# 1.2.10 > 1.2.9, 1.2.3 > 1.2.3-rc.2 > 1.2.3-rc.1. A leading v and +build are ignored. For
# polvo's versions; version_ge is for the tools' (Compose's -desktop.1 is not a pre-release).
version_newer() {
  local a=${1#v} b=${2#v} i x y pa pb
  # [[ > ]] compares by the locale's collation; ASCII order is C's.
  local LC_ALL=C
  a=${a%%+*}
  b=${b%%+*}
  [ "$a" != "$b" ] || return 1
  for i in 1 2 3; do
    x=$(printf '%s' "${a%%-*}" | cut -d. -f"$i")
    y=$(printf '%s' "${b%%-*}" | cut -d. -f"$i")
    x=${x:-0}
    y=${y:-0}
    case $x$y in *[!0-9]*) return 1 ;; esac
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
  done
  pa="" pb=""
  case $a in *-*) pa=${a#*-} ;; esac
  case $b in *-*) pb=${b#*-} ;; esac
  [ -n "$pa" ] || { [ -n "$pb" ] && return 0; return 1; }
  [ -n "$pb" ] || return 1
  # Dot by dot: numbers as numbers and below words, words in ASCII order, a longer list later.
  while :; do
    x=${pa%%.*}
    y=${pb%%.*}
    if [ "$x" != "$y" ]; then
      case $x in
        *[!0-9]* | "") case $y in *[!0-9]* | "") [[ $x > $y ]]; return ;; *) return 0 ;; esac ;;
        *) case $y in *[!0-9]* | "") return 1 ;; *) [ "$x" -gt "$y" ]; return ;; esac ;;
      esac
    fi
    [ "$pa" != "$x" ] || return 1
    [ "$pb" != "$y" ] || return 0
    pa=${pa#*.}
    pb=${pb#*.}
  done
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

# docker_denied: on Linux, the engine's socket refused this user (permission denied): Docker runs,
# and starting it would not help. Sets STOPPED_HINT to what would.
docker_denied() {
  local err
  [ "$OS" = linux ] || return 1
  err=$(rt info --format '{{.ServerVersion}}' 2>&1 >/dev/null || true)
  # The socket's own refusal only ("dial unix ...: connect: permission denied"): an unreadable
  # ~/.docker/config.json also says "permission denied", in a warning, with a stopped daemon.
  case $err in *"connect: permission denied"*) ;; *) return 1 ;; esac
  STOPPED_HINT="Docker runs, but this user cannot reach it (permission denied on its socket): you are not in the docker group, or joined it after logging in. Either add yourself: sudo usermod -aG docker \"\$USER\", then log out and in again (the docker group is root-equivalent: your call); or use rootless Docker; or install polvo as this server's service, as root: sudo bash install.sh"
  return 0
}

# Tries the docker CLI at the user's own current endpoint (DOCKER_HOST, else the current context).
# 0: it answers; 1: no docker; 2: installed, not running; 3: running, but this user may not use it.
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
    docker_denied && return 3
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
  docker_denied && return 3
  STOPPED_HINT=$(hint_for_docker "$RT_CONTEXT")
  return 2
}

detect_runtime() {
  local rc stopped=0 hint="" waited=0 denied=""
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
    [ "$rc" -ne 3 ] || denied=$STOPPED_HINT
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
      [ "$rc" -ne 3 ] || denied=$STOPPED_HINT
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
    # Running, but refused to this user: no wait can fix that.
    [ -z "$denied" ] || fail "$denied" 3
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
    printf 'Install which? [colima/docker-desktop/none] (Enter: %s) ' "$def" >&2
  else
    printf 'Install Docker Engine with get.docker.com? [get-docker/none] (Enter: %s) ' "$def" >&2
  fi
  # Enter takes the suggested one, which the prompt names; a terminal closed without an answer is
  # none. On Linux get-docker still asks before it runs Docker's script with sudo; on macOS the
  # answer here is the only one: colima or docker-desktop is installed with Homebrew right away.
  read -r answer <&4 || answer=none
  case $answer in
    colima | docker-desktop | get-docker) echo "$answer" ;;
    "" | y | Y | yes) echo "$def" ;;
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
  if [ "$SERVER" -eq 1 ]; then
    # Already root: no sudo (a fresh server may not even have it).
    note "the command: sh $script"
    if [ "$INSTALL_RUNTIME" != get-docker ] && ! ask_explicit "Run it now?"; then
      fail "not run, and the download was removed. To install Docker later: run this installer again with --install-runtime=get-docker" 3
    fi
    sh "$script" || fail "Docker's install script failed"
    rm -rf -- "$tmpd"
    GD_TMP=""
    # Root needs no docker group, so the install carries on.
    step runtime-install ok "Docker Engine is installed"
    return 0
  fi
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
    # A server takes this installer's own version: a newer release's install.sh upgrades it.
    if [ "$SERVER" -eq 0 ] && [ "$FROM_UPGRADE" -eq 0 ] && [ -f "$DIR/.env" ] && [ "$SOURCE" = release ]; then
      VERSION=$(kv_get "$DIR/.env" POLVO_VERSION)
    fi
    if [ -z "$VERSION" ]; then
      if [ "$SOURCE" = release ]; then VERSION=$DEFAULT_VERSION; else VERSION=$(clone_version "$SOURCE"); fi
    fi
  fi
  [ -n "$VERSION" ] || fail "could not tell which version to install; give --version"
  [[ $VERSION =~ $VERSION_RE ]] || fail "the version \"$VERSION\" is not like 1.2.3; give --version"
  [ "$SOURCE" = release ] || [ "$DIGEST_FROM_RELEASE" -eq 0 ] || usage_fail "--digest-from-release is for a release install; the source here is the clone at $SOURCE"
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

# sandcrab_path <asset name>: its path in deploy/sandcrab/ (SANDCRAB_FILES); fails for any other.
sandcrab_path() {
  local e
  for e in $SANDCRAB_FILES; do [ "${e%%=*}" != "$1" ] || {
    echo "${e#*=}"
    return 0
  }; done
  return 1
}
src_path() {
  local p
  if p=$(sandcrab_path "$1"); then echo "$SOURCE/deploy/sandcrab/$p"; else echo "$SOURCE/deploy/workspace/$1"; fi
}
dest_path() {
  local p
  if [ "$1" = polvo ]; then
    echo "$DIR/bin/polvo"
  elif sandcrab_path "$1" >/dev/null; then
    echo "$DIR/sandcrab/$1"
  else
    echo "$DIR/$1"
  fi
}

fetch_files() {
  local stage f url
  CUR_STEP=files
  if [ "$SOURCE" = release ]; then
    step files start "Fetching the files of polvo $VERSION from $(release_url "$VERSION")/ (source: $SOURCE_WHY)"
  else
    step files start "Copying the files of polvo $VERSION from the clone at $SOURCE (source: $SOURCE_WHY; no release checks apply to a clone)"
  fi
  if [ "$DRY" -eq 1 ]; then
    for f in $FETCH_FILES; do
      if [ "$SOURCE" = release ]; then note "[dry-run] would download $(release_url "$VERSION")/$f -> $(dest_path "$f")"; else note "[dry-run] would copy $(src_path "$f") -> $(dest_path "$f")"; fi
    done
    return 0
  fi
  stage=$(mktemp -d "$DIR/.stage.XXXXXX")
  STAGE=$stage
  if [ "$SOURCE" = release ]; then
    for f in SHA256SUMS $FETCH_FILES; do
      url=$(release_url "$VERSION")/$f
      curl -fsSL --proto '=https' --tlsv1.2 -o "$stage/$f" "$url" ||
        fail "cannot download $url. Either release $(release_tag "$VERSION") does not exist (or is still a draft), or this machine is offline. From a clone, run deploy/workspace/install.sh there; or set POLVO_RELEASE_BASE_URL."
    done
    verify_release "$stage"
    check_release_digest "$stage"
  else
    for f in $FETCH_FILES; do
      cp "$(src_path "$f")" "$stage/$f" || fail "cannot read $(src_path "$f")"
    done
  fi
  for f in $FETCH_FILES; do
    case $f in polvo | *.sh) chmod 0700 "$stage/$f" ;; *) chmod 0600 "$stage/$f" ;; esac
    if [ -f "$(dest_path "$f")" ] && cmp -s "$stage/$f" "$(dest_path "$f")"; then continue; fi
    mkdir -p "$(dirname "$(dest_path "$f")")"
    # By rename: a script that is running (polvo upgrade) keeps reading its own copy.
    mv "$stage/$f" "$(dest_path "$f")"
    note "wrote $(dest_path "$f")"
  done
  rm -rf -- "$stage"
  STAGE=""
  step files ok "files of $VERSION in place"
}

# The sandbox pins this run knows before anything is fetched (for the wizard): this install.sh's
# own, stamped, for its own version. A clone's install.sh has none (and a clone publishes no
# template image), nor does this file for another version, so the sandbox is not offered then.
PIN_SANDBOX_DIGEST=""
PIN_SC_VERSION=""
preflight_pins() {
  PIN_SANDBOX_DIGEST=""
  PIN_SC_VERSION=""
  [ "$SOURCE" = release ] && [ "$VERSION" = "$DEFAULT_VERSION" ] || return 0
  [[ $DEFAULT_SANDBOX_DIGEST =~ ^sha256:[0-9a-f]{64}$ ]] && [[ $SANDCRAB_SHA256 =~ ^[0-9a-f]{64}$ ]] &&
    [ "$SANDCRAB_ARCHIVE" = "sandcrab-$SANDCRAB_VERSION-x86_64-unknown-linux-gnu.tar.gz" ] || return 0
  PIN_SANDBOX_DIGEST=$DEFAULT_SANDBOX_DIGEST
  PIN_SC_VERSION=$SANDCRAB_VERSION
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
#      the file you fetched over TLS anchors every other file;
#   2. SHA256SUMS, fetched beside them: catches a broken download only, as it comes from the same
#      place;
#   3. the signature: a GitHub artifact attestation of SHA256SUMS made by image.yml on the tag
#      v<version> (a pre-release's: by prerelease.yml on its branch vX.Y.Z), checked with gh when
#      it is installed. Without gh this says plainly that the signature was not checked, except
#      for a pre-release this file does not anchor: that is refused unless --allow-unverified.
# check_stamped <stage> <sums> <whose>: every fetched file other than install.sh (the Sandcrab
# files too, on a server) against "<sha256>:<file> ..." sums.
check_stamped() {
  local stage=$1 sums=$2 f want sum entry
  for f in $FETCH_FILES; do
    [ "$f" != install.sh ] || continue
    want=""
    for entry in $sums; do [ "${entry#*:}" != "$f" ] || want=${entry%%:*}; done
    sum=$(sha256_of "$stage/$f")
    [[ $want =~ ^[0-9a-f]{64}$ ]] && [ "$want" = "$sum" ] || fail "$f does not match the checksum built into $3; the release's files were changed after it was made. Nothing was installed."
  done
}

# gh_attests: gh is installed and has `gh attestation verify`. Its own help is the probe (the
# exit code alone is not: a CLI may answer an unknown command's --help with its general help).
gh_attests() {
  local help
  have gh || return 1
  help=$(gh attestation verify --help 2>&1) || return 1
  case $help in *"attestation verify"*) return 0 ;; esac
  return 1
}

verify_release() {
  local stage=$1 f want sum anchored=0 out new_sums new_version signer ref
  signer=$(signer_of "$VERSION")
  ref=$(source_ref_of "$VERSION")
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
  for f in $FETCH_FILES; do
    want=$(awk -v f="$f" '$2 == f || $2 == "*" f { print $1; exit }' "$stage/SHA256SUMS")
    sum=$(sha256_of "$stage/$f")
    [ -n "$want" ] && [ "$want" = "$sum" ] || fail "$f does not match the release's SHA256SUMS; nothing was installed"
  done
  # gh before 2.49 (Ubuntu 24.04's own package is 2.45) has no `attestation` command: that is a
  # gh that cannot check, like no gh, not a signature that failed.
  if gh_attests; then
    curl -fsSL --proto '=https' --tlsv1.2 -o "$stage/SHA256SUMS.sigstore.json" "$(release_url "$VERSION")/SHA256SUMS.sigstore.json" 2>/dev/null || rm -f "$stage/SHA256SUMS.sigstore.json"
    if [ -f "$stage/SHA256SUMS.sigstore.json" ] && out=$(gh attestation verify "$stage/SHA256SUMS" --repo "$RELEASE_REPO" \
      --bundle "$stage/SHA256SUMS.sigstore.json" --signer-workflow "$RELEASE_REPO/$signer" \
      --source-ref "$ref" --deny-self-hosted-runners 2>&1); then
      if [ "${ref#refs/tags/}" != "$ref" ]; then
        step files ok "signature verified: SHA256SUMS was signed by $signer on the tag ${ref#refs/tags/} of $RELEASE_REPO"
      else
        step files ok "signature verified: SHA256SUMS was signed by $signer on the branch ${ref#refs/heads/} of $RELEASE_REPO"
      fi
    else
      printf '%s\n' "${out:-the release has no SHA256SUMS.sigstore.json}" | sed 's/^/      /'
      [ "$ALLOW_UNVERIFIED" -eq 1 ] || fail "the release's signature did not verify with gh (above), so nothing was installed: the release's files may have been changed after it was made, or gh could not reach GitHub to check. To install with checksums only: --allow-unverified"
      step files warn "--allow-unverified: the release's signature was NOT verified"
    fi
  else
    # (No case inside $(...): bash 3.2, the Mac's, cannot parse it.)
    out=""
    [ "$anchored" -ne 1 ] || out="the checksums built into this install.sh and "
    [ "$anchored" -ne 2 ] || out="the checksums built into the release's own install.sh and "
    # A pre-release's tag (prerelease-<version>) has no ruleset behind it the way v* has: whoever
    # can write to the repository can publish one, with an install.sh, sums and digest of their
    # own. So a pre-release this file does not anchor (polvo upgrade --branch, --version) installs
    # only with its signature checked. A pre-release's own install.sh (anchored 1) is that anchor
    # itself, which the owner checked before running it: a forged one would not carry this check.
    if [[ $VERSION =~ $PRE_VERSION_RE ]] && [ "$anchored" -ne 1 ] && [ "$ALLOW_UNVERIFIED" -ne 1 ]; then
      fail "a pre-release is installed only with its signature checked, and this machine cannot check it: gh 2.49 or newer is needed (https://cli.github.com). Nothing was installed. Install gh and run this again; to install it with checksums only, give install.sh --allow-unverified"
    fi
    if have gh; then
      step files warn "NOT verified: this gh ($(gh --version 2>/dev/null | awk 'NR == 1 { print $1, $2, $3 }')) has no attestation command (gh 2.49 or newer has), so the release's signature was not checked. The files match ${out}SHA256SUMS, which catches a broken download, not a changed release. To check the signature: upgrade gh (https://cli.github.com) and run this again"
    else
      step files warn "NOT verified: the GitHub CLI (gh) is not installed, so the release's signature was not checked. The files match ${out}SHA256SUMS, which catches a broken download, not a changed release. To check the signature: install gh (https://cli.github.com) and run this again"
    fi
  fi
}

# check_release_digest <stage>: with --digest-from-release, the digest given was read by polvo
# upgrade from a download of the release's install.sh that nothing checked. The install.sh in the
# stage is the one verify_release just checked (SHA256SUMS lists it; the signature covers that), so
# the image pinned must be the one it stamps, or a host that served two different install.sh would
# choose the image. An explicit --digest from the operator (a re-pin) is not checked.
check_release_digest() {
  local staged
  [ "$DIGEST_FROM_RELEASE" -eq 1 ] || return 0
  staged=$(sed -n 's/^DEFAULT_DIGEST=//p' "$1/install.sh" | head -n 1)
  [ "$staged" = "$DIGEST" ] ||
    fail "the image digest read from release $(release_tag "$VERSION")'s install.sh before the upgrade ($DIGEST) is not the one in its install.sh downloaded and checked now (${staged:-none}): the release served two different install.sh. Nothing was installed. Report it; to pin a digest yourself, from the release notes: polvo upgrade $VERSION --digest sha256:..."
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
  # Given in the environment: kept in .env, where polvo reads it for the template.
  [ -z "${POLVO_SANDBOX_MEMORY_MB:-}" ] || kv_set "$env" POLVO_SANDBOX_MEMORY_MB "$(sandbox_memory_mb)"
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
  if [ "$SERVER" -eq 1 ]; then
    # Host folders, always (compose.sandcrab.yaml), whatever the isolation: turning the sandbox
    # on or off later never moves data. `users` until `polvo sandbox on` switches it, and kept as
    # it is afterwards (an upgrade too). What is installed for the sandbox (POLVO_SANDCRAB_*,
    # POLVO_SANDBOX_*, POLVO_PREVIOUS_SANDBOX_DIGEST) is polvo's to record, never this script's.
    kv_set "$env" COMPOSE_FILE "compose.yaml:compose.sandcrab.yaml"
    kv_set "$env" POLVO_LAYOUT host-folders
    [ -n "$(kv_get "$env" POLVO_ISOLATION)" ] || kv_set "$env" POLVO_ISOLATION users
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
  PG="$pg" TPG="$tpg" AUTH="$auth" KEY="$key" TOKEN="$token" RUNS="$MAX_RUNS" DB="$DATABASE" \
    PUB="${PUBLIC_URL:-http://localhost:$PORT}" PAGES="${PAGES_URL:-http://localhost:$PAGES_PORT}" \
    awk '
      /^#?DATABASE_URL=/ && ENVIRON["DB"] == "postgres" { print "DATABASE_URL=postgres://polvo:" ENVIRON["PG"] "@db:5432/polvo"; next }
      /^POLVO_TEST_PG_URL=/ { print "POLVO_TEST_PG_URL=postgres://postgres:" ENVIRON["TPG"] "@127.0.0.1:5442/postgres"; next }
      /^POLVO_PUBLIC_URL=/ { print "POLVO_PUBLIC_URL=" ENVIRON["PUB"]; next }
      /^POLVO_PAGES_URL=/ { print "POLVO_PAGES_URL=" ENVIRON["PAGES"]; next }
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
  # The run limit just written, so `polvo sandbox on|off` may size it again for the isolation it
  # switches to; one changed by hand in polvo.env no longer matches this and is kept.
  [ "$SERVER" -eq 0 ] || kv_set "$DIR/.env" POLVO_MAX_RUNS_AUTO "$MAX_RUNS"
  step secrets ok "generated in $DIR ($list; 0600, never printed)"
  step secrets warn "keep a copy of $DIR/polvo.env in your password manager: its CREDENTIALS_MASTER_KEY is the only key to the saved logins, and backups leave it out unless you ask (polvo backup --include-secrets)"
}

# A changed host port changes the addresses in polvo.env (not secrets); only the localhost form
# install.sh wrote is updated, anything you set yourself stays. On a server, an address given
# this run (--public-url, --pages-url) wins over what is there.
update_urls() {
  local f=$DIR/polvo.env cur
  if [ "$URLS_GIVEN" -eq 1 ]; then
    [ "$(kv_get "$f" POLVO_PUBLIC_URL)" = "$PUBLIC_URL" ] || kv_set "$f" POLVO_PUBLIC_URL "$PUBLIC_URL"
    [ "$(kv_get "$f" POLVO_PAGES_URL)" = "$PAGES_URL" ] || kv_set "$f" POLVO_PAGES_URL "$PAGES_URL"
    return 0
  fi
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
  if [ "$SERVER" -eq 1 ]; then
    make_data_folders
    write_vapid
  fi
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
  # A server run that changed polvo.env (an address) restarts, so the container reads it again.
  if [ "$RESTART" -eq 1 ]; then run "$POLVO_CMD" restart || rc=$?; else run "$POLVO_CMD" start || rc=$?; fi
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
  [ "$SERVER" -eq 0 ] || unlink_command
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
  human "cannot be used again; a backup file made with polvo backup --full is the way to keep all of the"
  human "data (polvo backup alone keeps the database and user data, not the agent homes or checkouts)."
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would run: $RT_CLI volume rm$doomed"
    step orphans finished "dry run: nothing deleted"
    exit 0
  fi
  if [ "$YES" -eq 1 ]; then
    answer=delete
  elif interactive; then
    printf 'Type "delete" to delete%s: ' "$doomed" >&2
    read -r answer <&4 || answer=""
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

# ── Server mode (#73) ───────────────────────────────────────────────────────────────────────
# Root on Linux: the design on issue #73 ("The first public install"), sections 2 to 8. Every step
# before the summary only reads; the summary lists what will change, and one "Go ahead?" covers it.

# ask_default_yes <question>: yes with --yes or with no terminal (the default); else what is typed,
# where only n or no says no.
ask_default_yes() {
  local answer
  [ "$YES" -eq 1 ] && return 0
  interactive || return 0
  printf '%s [Y/n] ' "$1" >&2
  read -r answer <&4 || answer=""
  case $answer in n | N | no | No | NO) return 1 ;; esac
  return 0
}
# ask_default_no <question>: no with no terminal, yes with --yes; else only y or yes says yes.
ask_default_no() { ask "$1"; }
# asking: the wizard asks (a terminal, and no --yes); otherwise it takes the defaults and the flags.
asking() { [ "$YES" -eq 0 ] && interactive; }
# ask_value <question> <default>: ANSWER is the line typed, or the default for an empty one.
ANSWER=""
ask_value() {
  local answer
  printf '%s [%s] ' "$1" "$2" >&2
  read -r answer <&4 || answer=""
  ANSWER=${answer:-$2}
}
commas() { printf '%s' "$1" | tr '\n' ' ' | sed -e 's/  */ /g' -e 's/^ //' -e 's/ $//' -e 's/ /, /g'; }

# ── The two addresses ──
# parse_url <text>: an origin, as U_SCHEME (empty when not written), U_HOST (lower case) and
# U_PORT (empty when not written); 1 with the reason in U_ERR when it is not one.
U_SCHEME=""
U_HOST=""
U_PORT=""
U_ERR=""
parse_url() {
  local s=$1 rest
  U_SCHEME=""
  U_HOST=""
  U_PORT=""
  U_ERR=""
  s=${s%/}
  case $s in "" | *[[:space:]]* | *[[:cntrl:]]*)
    U_ERR="\"$1\" is not an address"
    return 1
    ;;
  esac
  case $s in
    http://*)
      U_SCHEME=http
      rest=${s#http://}
      ;;
    https://*)
      U_SCHEME=https
      rest=${s#https://}
      ;;
    *://*)
      U_ERR="$s: an address here starts with https:// (or http:// for localhost)"
      return 1
      ;;
    *) rest=$s ;;
  esac
  case $rest in */* | *\?* | *#* | *@* | *\[*)
    U_ERR="$s: give the address only, like https://polvo.example.com (no path, no user name, no IPv6 address)"
    return 1
    ;;
  esac
  U_HOST=$(printf '%s' "${rest%%:*}" | tr '[:upper:]' '[:lower:]')
  if [ "${rest#*:}" != "$rest" ]; then
    U_PORT=${rest#*:}
    case $U_PORT in "" | *[!0-9]*)
      U_ERR="$s: the port is not a number"
      return 1
      ;;
    esac
    [ "${#U_PORT}" -le 5 ] && [ "$((10#$U_PORT))" -ge 1 ] && [ "$((10#$U_PORT))" -le 65535 ] || {
      U_ERR="$s: the port must be 1-65535"
      return 1
    }
    U_PORT=$((10#$U_PORT))
  fi
  if [ "${#U_HOST}" -gt 253 ] || ! [[ $U_HOST =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$ ]]; then
    U_ERR="$s: \"$U_HOST\" is not a host name"
    return 1
  fi
  if [[ $U_HOST =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && ! is_ipv4 "$U_HOST"; then
    U_ERR="$s: \"$U_HOST\" is not an IPv4 address"
    return 1
  fi
}
is_loopback() { [ "$1" = localhost ] || [ "$1" = 127.0.0.1 ]; }
is_ipv4() {
  local IFS=. o
  [[ $1 =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || return 1
  # shellcheck disable=SC2086 # split on the dots on purpose
  for o in $1; do [ "$((10#$o))" -le 255 ] || return 1; done
}
# url_of <scheme> <host> <port or empty>: the origin as polvo.env has it; the scheme's own port
# is left out.
url_of() {
  case "$1:$3" in
    https:443 | http:80 | *:) printf '%s://%s' "$1" "$2" ;;
    *) printf '%s://%s:%s' "$1" "$2" "$3" ;;
  esac
}
# public_from <text>: CAND is the URL for POLVO_PUBLIC_URL; 1 with the sentence in U_ERR. A bare
# name gets https://; http:// is refused for anything but localhost (sign-in needs https there).
CAND=""
public_from() {
  parse_url "$1" || return 1
  if is_loopback "$U_HOST"; then
    CAND=$(url_of "${U_SCHEME:-http}" "$U_HOST" "${U_PORT:-$PORT}")
    return 0
  fi
  if [ "$U_SCHEME" = http ]; then
    U_ERR="$(url_of http "$U_HOST" "$U_PORT") would not work: sign-in needs https on any address other than localhost. Give the https address your proxy will serve, like $(url_of https "$U_HOST" "$U_PORT")."
    return 1
  fi
  CAND=$(url_of https "$U_HOST" "$U_PORT")
}
# pages_from <text>: CAND for POLVO_PAGES_URL, by the same rules, on an origin of its own.
pages_from() {
  parse_url "$1" || return 1
  if is_loopback "$U_HOST"; then
    CAND=$(url_of "${U_SCHEME:-http}" "$U_HOST" "${U_PORT:-$PAGES_PORT}")
  elif [ "$U_SCHEME" = http ]; then
    U_ERR="$(url_of http "$U_HOST" "$U_PORT") would not work: sign-in needs https on any address other than localhost. Give the https address your proxy will serve, like $(url_of https "$U_HOST" "$U_PORT")."
    return 1
  else
    CAND=$(url_of https "$U_HOST" "$U_PORT")
  fi
  if [ "$CAND" = "$PUBLIC_URL" ]; then
    U_ERR="Pages need an origin of their own: another name, or another port."
    return 1
  fi
}
# The pages address worked out from PUBLIC_URL: localhost's pages port; pages.<name>; for a
# *.ts.net name (which cannot have a sub-name) or an IP address, the same host on port 8443.
pages_default() {
  parse_url "$PUBLIC_URL" || return 0
  if is_loopback "$U_HOST"; then
    url_of "$U_SCHEME" "$U_HOST" "$PAGES_PORT"
  elif is_ipv4 "$U_HOST"; then
    url_of https "$U_HOST" 8443
  else
    case $U_HOST in
      *.ts.net) url_of https "$U_HOST" 8443 ;;
      *) url_of https "pages.$U_HOST" "$U_PORT" ;;
    esac
  fi
}
# This server's own addresses, one per line; never asked of a third party.
own_addresses() {
  if have hostname && hostname -I >/dev/null 2>&1; then
    hostname -I | tr ' ' '\n' | sed '/^$/d' | sort -u
  elif have ip; then
    ip -o addr show 2>/dev/null | awk '{ sub("/.*", "", $4); print $4 }' | sort -u
  fi
}
# dns_check <url>: warnings only, never a refusal.
dns_check() {
  local host addrs own a match=0
  parse_url "$1" || return 0
  host=$U_HOST
  is_loopback "$host" && return 0
  if is_ipv4 "$host"; then
    step urls warn "$host is an IP address: most proxies need a domain name to get a certificate"
    return 0
  fi
  if ! have getent; then
    note "getent is not here, so the DNS record of $host was not checked"
    return 0
  fi
  addrs=$(getent ahosts "$host" 2>/dev/null | awk '{ print $1 }' | sort -u) || addrs=""
  if [ -z "$addrs" ]; then
    step urls warn "$host has no DNS record yet. Add one pointing at this server before you set up the proxy, or it cannot get a certificate."
    return 0
  fi
  own=$(own_addresses || true)
  [ -n "$own" ] || return 0
  for a in $addrs; do in_list "$a" "$own" && match=1; done
  [ "$match" -eq 1 ] ||
    step urls warn "$host points at $(commas "$addrs"); this server's own addresses are $(commas "$own"). If your provider maps a public address to this server, that can be right; otherwise fix the record."
}

# ── The sandbox ──
# Whether this server can run Polvo's sandboxes: `polvo sandbox check` says (exit 0 yes, 10 no
# with the one sentence on stdout), read only. Before the first install there is no installed
# polvo, so the release's own `polvo` is fetched into a temp folder, checked against the sums
# stamped into this file, and run there with a minimal install folder (the runtime only). The
# release's pins come first: without them (a clone, another version) there is no sandbox to offer.
# Memory is not polvo's question: the default under 4 GB is decided below. SB_SUPPORTED 1 or 0;
# SB_REASON the sentence without its tail.
SB_SUPPORTED=0
SB_REASON=""
SB_TAIL=", so each agent run will use users isolation instead: its own user inside Polvo's container."
SB_NO_DOCKER="Sandcrab needs rootful Docker, and Docker does not answer here"
sandbox_support() {
  local cmd home want entry rc=0 out
  SB_SUPPORTED=0
  SB_REASON=""
  if [ -z "$PIN_SANDBOX_DIGEST" ] || [ -z "$PIN_SC_VERSION" ]; then
    if [ "$SOURCE" != release ]; then
      SB_REASON="An install from a clone has no published sandbox template image"
    else
      SB_REASON="This install.sh has no sandbox pins for polvo $VERSION (that release's own install.sh has them)"
    fi
    return 0
  fi
  if [ "$RERUN" -eq 1 ] && [ -x "$DIR/bin/polvo" ]; then
    cmd=$DIR/bin/polvo
    home=$DIR
  else
    home=$(mktemp -d "${TMPDIR:-/tmp}/polvo-check.XXXXXX")
    SB_CHECK_TMP=$home
    want=""
    for entry in $RELEASE_SUMS; do [ "${entry#*:}" != polvo ] || want=${entry%%:*}; done
    curl -fsSL --proto '=https' --tlsv1.2 -o "$home/polvo" "$(release_url "$VERSION")/polvo" ||
      fail "cannot download $(release_url "$VERSION")/polvo to check the sandbox. Either release $(release_tag "$VERSION") does not exist (or is still a draft), or this machine is offline."
    [[ $want =~ ^[0-9a-f]{64}$ ]] && [ "$(sha256_of "$home/polvo")" = "$want" ] ||
      fail "polvo does not match the checksum built into this install.sh; the release's files were changed after it was made. Nothing was installed."
    cmd=$home/polvo
    printf 'polvo install folder made by install.sh only to run polvo sandbox check\n' >"$home/.polvo-install"
    printf 'POLVO_VERSION=%s\nPOLVO_RUNTIME=%s\nPOLVO_RUNTIME_CLI=%s\nPOLVO_DOCKER_CONTEXT=%s\nPOLVO_DOCKER_HOST=%s\nPOLVO_COMPOSE=%s\nCOMPOSE_PROJECT_NAME=%s\n' \
      "$VERSION" "$RT_KIND" "${RT_CLI:-docker}" "$RT_CONTEXT" "$RT_HOST" "${RT_COMPOSE:-plugin}" "$PROJECT" >"$home/.env"
  fi
  out=$(POLVO_HOME=$home bash "$cmd" sandbox check 2>&1) || rc=$?
  [ -z "$SB_CHECK_TMP" ] || rm -rf -- "$SB_CHECK_TMP"
  SB_CHECK_TMP=""
  out=$(printf '%s\n' "$out" | sed '/^$/d' | tail -n 1)
  case $rc in
    0) SB_SUPPORTED=1 ;;
    10)
      SB_REASON=${out%"$SB_TAIL"}
      # Docker comes later, from get.docker.com, and that one is rootful: polvo sandbox on decides.
      if [ "$NEED_DOCKER" -eq 1 ] && [ "$SB_REASON" = "$SB_NO_DOCKER" ]; then
        SB_SUPPORTED=1
        SB_REASON=""
      fi
      ;;
    *) SB_REASON="polvo sandbox check failed (exit $rc: ${out:-no output})" ;;
  esac
}
# Each sandbox takes POLVO_SANDBOX_MEMORY_MB (.env, default 2048) outside Polvo's own memory limit.
# A server sold as 4 GB reports about 3.8 GiB (the kernel keeps its share), so with 2 GB sandboxes
# "under 4 GB" is under 3.5 GiB here; a larger sandbox raises the line by as much.
LOW_MEMORY_KB=3670016
# sandbox_memory_mb: POLVO_SANDBOX_MEMORY_MB from the environment (a first install) or an install's
# .env, else (or when it is not a whole number from 512) 2048, the template's.
sandbox_memory_mb() {
  local mb=${POLVO_SANDBOX_MEMORY_MB:-}
  [ -n "$mb" ] || mb=$(kv_get "$DIR/.env" POLVO_SANDBOX_MEMORY_MB)
  if [[ $mb =~ ^[1-9][0-9]*$ ]] && [ "$mb" -ge 512 ]; then printf '%s' "$mb"; else printf 2048; fi
}
SANDBOX=0
SANDBOX_EXPLICIT=0
wizard_sandbox() {
  local def=1 low="" gb sbmb
  CUR_STEP=sandbox
  # No sandbox wanted: nothing to check.
  if [ "$SANDBOX_ARG" = no ]; then
    SANDBOX=0
    step sandbox ok "users isolation (--sandbox no): each agent run as its own user inside Polvo's container"
    return 0
  fi
  sandbox_support
  if [ "$SB_SUPPORTED" -eq 0 ]; then
    [ "$SANDBOX_ARG" != yes ] ||
      fail "--sandbox yes, but: $SB_REASON. Nothing was changed. Run it again without --sandbox yes to install with users isolation."
    SANDBOX=0
    step sandbox ok "$SB_REASON$SB_TAIL"
    return 0
  fi
  sbmb=$(sandbox_memory_mb)
  if [ "$HOST_MEM_KB" -gt 0 ] && [ "$HOST_MEM_KB" -lt $((LOW_MEMORY_KB + (sbmb - 2048) * 1024)) ]; then
    def=0
    gb=$(((HOST_MEM_KB + 524288) / 1048576))
    low="This server has $gb GB of memory and each sandbox takes $(((sbmb + 512) / 1024)) GB outside Polvo's own limit, so the sandbox is off by default here."
  fi
  case $SANDBOX_ARG in
    yes)
      SANDBOX=1
      SANDBOX_EXPLICIT=1
      ;;
    no) SANDBOX=0 ;;
    *)
      [ -z "$low" ] || note "$low"
      if ! asking; then
        SANDBOX=$def
      elif [ "$def" -eq 1 ]; then
        if ask_default_yes "Run each agent run in its own Sandcrab sandbox?"; then SANDBOX=1; else SANDBOX=0; fi
      else
        if ask_default_no "Run each agent run in its own Sandcrab sandbox?"; then SANDBOX=1; else SANDBOX=0; fi
      fi
      ;;
  esac
  if [ "$SANDBOX" -eq 1 ]; then
    step sandbox ok "each agent run in its own Sandcrab sandbox"
  else
    step sandbox ok "users isolation: each agent run as its own user inside Polvo's container"
  fi
}

# ── Host resources, network ──
HOST_MEM_KB=0
DOCKER_ROOT=""
server_resources() {
  local gib shown p line fs free_kb seen=""
  CUR_STEP=resources
  HOST_MEM_KB=$(awk '/^MemTotal:/ { print $2; exit }' "$SRV_ROOT/proc/meminfo" 2>/dev/null || true)
  case $HOST_MEM_KB in "" | *[!0-9]*) HOST_MEM_KB=0 ;; esac
  if [ "$HOST_MEM_KB" -eq 0 ]; then
    POLVO_MEMORY=6g
    step resources warn "this server's memory could not be read; using the default cap of 6g"
  else
    gib=$(((HOST_MEM_KB + 524288) / 1048576))
    POLVO_MEMORY=$((HOST_MEM_KB * 3 / 4 / 1048576))
    [ "$POLVO_MEMORY" -ge 2 ] || POLVO_MEMORY=2
    [ "$POLVO_MEMORY" -le 6 ] || POLVO_MEMORY=6
    MAX_RUNS=4
    [ "$POLVO_MEMORY" -ge 6 ] || MAX_RUNS=2
    [ "$POLVO_MEMORY" -ge 4 ] || MAX_RUNS=1
    POLVO_MEMORY=${POLVO_MEMORY}g
    step resources ok "$gib GB of memory: polvo gets $POLVO_MEMORY and up to $MAX_RUNS runs at once"
  fi
  DOCKER_ROOT=""
  if [ -n "$RT_CLI" ]; then
    DOCKER_ROOT=$(rt info --format '{{.DockerRootDir}}' 2>/dev/null || true)
    case $DOCKER_ROOT in /*) ;; *) DOCKER_ROOT="" ;; esac
  fi
  # Docker's root (its images) and /var/lib (polvo's data); one disk is checked once.
  for shown in ${DOCKER_ROOT:+"$DOCKER_ROOT"} /var/lib; do
    p=$(existing_parent "$SRV_ROOT$shown")
    line=$(df -Pk "$p" 2>/dev/null | awk 'NR == 2 { print $1, $4 }')
    fs=${line%% *}
    free_kb=${line#* }
    case $free_kb in "" | *[!0-9]*) continue ;; esac
    in_list "$fs" "$seen" && continue
    seen="$seen $fs"
    if [ "$free_kb" -lt 5242880 ]; then
      fail "$((free_kb / 1048576)) GB free on $shown; Polvo needs at least 5 GB (20 GB recommended)"
    elif [ "$free_kb" -lt 20971520 ]; then
      step resources warn "$((free_kb / 1048576)) GB free on $shown; 20 GB or more is recommended (the image, the database, repositories and the CLIs)"
    fi
  done
}
# In sandbox mode the runs' sandboxes sit outside polvo's limit: POLVO_MEMORY plus
# POLVO_SANDBOX_MEMORY_MB (.env, default 2048) a run must fit in the server's memory, from 1 to 2
# runs. polvo's sb_size_runs is the same formula.
size_sandbox_runs() {
  local gib mem sbmb
  [ "$HOST_MEM_KB" -gt 0 ] || return 0
  gib=$((HOST_MEM_KB / 1048576))
  mem=${POLVO_MEMORY%g}
  sbmb=$(sandbox_memory_mb)
  MAX_RUNS=$(((gib - mem) * 1024 / sbmb))
  [ "$MAX_RUNS" -ge 1 ] || MAX_RUNS=1
  [ "$MAX_RUNS" -le 2 ] || MAX_RUNS=2
}
# reachable <host>: any https answer counts (a 404 too); only no answer at all fails.
reachable() { curl -sS -o /dev/null -I --max-time 15 --proto '=https' "https://$1/" >/dev/null 2>&1; }
check_network() {
  local h names=""
  CUR_STEP=network
  if [ "$SOURCE" = release ]; then
    h=${RELEASE_BASE_URL#https://}
    h=${h%%/*}
    reachable "$h" || fail "cannot reach $h, where Polvo's release files are. Check this server's outbound network or DNS, then run this again."
    names=$h
  fi
  case $IMAGE in
    ghcr.io/*)
      reachable ghcr.io || fail "cannot reach ghcr.io, where Polvo's image is. Check this server's outbound network or DNS, then run this again."
      names="${names:+$names and }ghcr.io"
      ;;
  esac
  [ -z "$names" ] || step network ok "$names answer"
}

# ── Folders and the command ──
# Data folders polvo did not make are never adopted (exit 6): a stack run by hand may own them.
# Nor is the install dir: a server install has no --dir to go elsewhere, so it is refused here,
# before any question or change (prepare_dir's check comes after Docker's install).
check_data_folders() {
  local shown d
  CUR_STEP=folders
  if [ -e "$DIR" ] && [ ! -d "$DIR" ]; then fail "$SHOWN_DIR exists and is not a folder; nothing was changed" 6; fi
  if [ -d "$DIR" ] && [ ! -f "$DIR/.polvo-install" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    fail "$SHOWN_DIR exists, is not empty, and is not a polvo install. A server install lives there and nowhere else; nothing was changed. Move it away, or delete it if nothing needs it, then run this again." 6
  fi
  if [ -f "$DIR/.polvo-install" ] && [ "$(kv_get "$DIR/.env" POLVO_LAYOUT)" = host-folders ]; then return 0; fi
  for shown in "$SHOWN_DATA" "$SHOWN_HARNESS"; do
    d=$SRV_ROOT$shown
    if [ -e "$d" ] && [ ! -d "$d" ]; then fail "$shown exists and is not a folder; nothing was changed" 6; fi
    if [ -d "$d" ] && [ -n "$(ls -A "$d" 2>/dev/null)" ]; then
      fail "$shown exists, is not empty, and no polvo install here recorded it. polvo never adopts data it did not create (it may be a stack run by hand); nothing was changed. Move it away, or delete it if nothing needs it, then run this again." 6
    fi
  done
}
# Made root 0755; the container's entrypoint hands each to polvo's uid on its first start, as it
# does with a new volume.
make_data_folders() {
  local shown d
  for shown in "$SHOWN_DATA" "$SHOWN_HARNESS"; do
    d=$SRV_ROOT$shown
    [ ! -d "$d" ] || continue
    run mkdir -p "$d"
    run chmod 0755 "$d"
    note "made $shown"
  done
}
link_command() {
  local target=$DIR/bin/polvo cur
  CUR_STEP=polvo-link
  if [ -L "$SERVER_LINK" ]; then
    cur=$(readlink "$SERVER_LINK")
    [ "$cur" != "$target" ] || return 0
    step polvo-link warn "/usr/local/bin/polvo links to $cur, not to this install; left alone. The command is $SHOWN_DIR/bin/polvo"
    return 0
  fi
  if [ -e "$SERVER_LINK" ]; then
    step polvo-link warn "/usr/local/bin/polvo is there and is not polvo's link; left alone. The command is $SHOWN_DIR/bin/polvo"
    return 0
  fi
  run mkdir -p "$(dirname "$SERVER_LINK")"
  run ln -s "$target" "$SERVER_LINK"
  step polvo-link ok "polvo is on the PATH (/usr/local/bin/polvo -> $SHOWN_DIR/bin/polvo)"
}
# hand_to_upgrade: the upgrade to this version goes through polvo upgrade (a backup first, and
# back to the installed version when the new one fails). The installed polvo runs it, except for
# a pre-release when that polvo predates pre-releases (0.4.0's and older: no release_tag): it and
# its install.sh would fetch v<version>/, which does not exist. This release's own polvo and
# install.sh then run it instead, from a root-private folder in the install dir: polvo is
# downloaded and checked against the sums built into this file; install.sh is this very file, the
# one the owner checked (gh attestation verify) and ran, copied, never a second download. Piped
# (curl | sudo bash) there is no file to copy, so it stops and asks for the file first. The snapshot polvo
# takes first still holds the installed files, so a failed upgrade goes back to them.
hand_to_upgrade() {
  local bridge f want rc=0
  if [[ ! $VERSION =~ $PRE_VERSION_RE ]] || [ "$SOURCE" != release ] || grep -q '^release_tag() {' "$DIR/bin/polvo" 2>/dev/null; then
    exec "$DIR/bin/polvo" upgrade "$VERSION" ${DIGEST:+--digest "$DIGEST"}
  fi
  [ "$VERSION" = "$DEFAULT_VERSION" ] && [ -n "$RELEASE_SUMS" ] && [ -n "$DEFAULT_DIGEST" ] ||
    fail "the polvo installed here predates pre-releases and cannot fetch $VERSION. Run the install.sh of that pre-release itself (it carries what the upgrade needs): curl -fsSLO $(release_url "$VERSION")/install.sh && sudo bash install.sh"
  [ -n "$SELF" ] ||
    fail "the polvo installed here predates pre-releases, so this upgrade needs this install.sh as a file: download install.sh first (curl -fsSLO $(release_url "$VERSION")/install.sh) and run sudo bash install.sh"
  note "the installed polvo predates pre-releases: this upgrade runs with polvo $VERSION's own polvo and this install.sh"
  bridge=$(mktemp -d "$DIR/.bridge.XXXXXX")
  STAGE=$bridge
  cp -- "$SCRIPT_DIR/$(basename "$SELF")" "$bridge/install.sh" || fail "cannot copy $SELF into $bridge"
  curl -fsSL --proto '=https' --tlsv1.2 -o "$bridge/polvo" "$(release_url "$VERSION")/polvo" ||
    fail "cannot download $(release_url "$VERSION")/polvo. Either release $(release_tag "$VERSION") does not exist, or this machine is offline. Nothing was changed."
  want=""
  for f in $RELEASE_SUMS; do [ "${f#*:}" != polvo ] || want=${f%%:*}; done
  [[ $want =~ ^[0-9a-f]{64}$ ]] && [ "$(sha256_of "$bridge/polvo")" = "$want" ] ||
    fail "polvo does not match the checksum built into this install.sh; the release's files were changed after it was made. Nothing was changed."
  [ "$(sed -n 's/^DEFAULT_VERSION=//p' "$bridge/install.sh" | head -n 1)" = "$VERSION" ] &&
    [ "$(sed -n 's/^DEFAULT_DIGEST=//p' "$bridge/install.sh" | head -n 1)" = "$DEFAULT_DIGEST" ] &&
    [ "$(sed -n 's/^RELEASE_SUMS="\(.*\)"$/\1/p' "$bridge/install.sh" | head -n 1)" = "$RELEASE_SUMS" ] ||
    fail "the copy of this install.sh in $bridge does not carry its stamped version, digest and sums (it changed while this ran). Nothing was changed."
  chmod 0700 "$bridge/polvo" "$bridge/install.sh"
  POLVO_HOME=$DIR POLVO_UPGRADE_INSTALLER=$bridge/install.sh bash "$bridge/polvo" upgrade "$VERSION" --digest "$DEFAULT_DIGEST" || rc=$?
  exit "$rc"
}

# Updates from the app (a server install): the polvo-update units watch for a request (the app's
# update screen writes it in a later change; until then it is written by hand)
# and run polvo update-request as root; the status folder /var/lib/polvo-update (root 0755) holds
# its status, read-only in the container (compose.sandcrab.yaml), and helper.env, which tells the
# app the helper is there. Without systemd, when a unit cannot be enabled, or when the status
# folder is on another filesystem than the data, there is no helper.env and one warning says to
# upgrade on the server; the install goes on.
UPD_SHOWN=/var/lib/polvo-update
UPD_UNITS="polvo-update.path polvo-update.service"
install_update_helper() {
  local d=$SRV_ROOT$UPD_SHOWN units=$SRV_ROOT/etc/systemd/system u changed=0 out data_dev upd_dev
  CUR_STEP=updates
  if [ ! -d "$SRV_ROOT/run/systemd/system" ] || ! have systemctl; then
    rm -f -- "$d/helper.env"
    step updates warn "no systemd here, so updating from the app is off; upgrade on the server: sudo polvo upgrade"
    return 0
  fi
  mkdir -p "$d" "$units"
  chmod 0755 "$d"
  # polvo update-request takes a request by renaming it into $d/.requests, and refuses one when
  # that is on another filesystem than the request (a data disk mounted at /var/lib/polvo): every
  # request would then be refused, so the app is not told the helper is there. (A stat that cannot
  # tell, as on a Mac, leaves it to update-request's own check.)
  data_dev=$(stat -c %d -- "$SRV_ROOT$SHOWN_DATA" 2>/dev/null) || data_dev=""
  upd_dev=$(stat -c %d -- "$d" 2>/dev/null) || upd_dev=""
  if [ -n "$data_dev" ] && [ -n "$upd_dev" ] && [ "$data_dev" != "$upd_dev" ]; then
    rm -f -- "$d/helper.env"
    step updates warn "$UPD_SHOWN is on another filesystem than $SHOWN_DATA, so updating from the app is off; upgrade on the server: sudo polvo upgrade"
    return 0
  fi
  for u in $UPD_UNITS; do
    if [ -f "$units/$u" ] && cmp -s "$DIR/$u" "$units/$u"; then continue; fi
    cp "$DIR/$u" "$units/$u.polvo-new" && chmod 0644 "$units/$u.polvo-new" && mv "$units/$u.polvo-new" "$units/$u" ||
      fail "could not write $units/$u"
    changed=1
  done
  if [ "$changed" -eq 1 ] && ! out=$(systemctl daemon-reload 2>&1); then
    rm -f -- "$d/helper.env"
    step updates warn "systemctl daemon-reload failed ($out), so updating from the app is off; upgrade on the server: sudo polvo upgrade"
    return 0
  fi
  # The service is enabled too (no --now): at boot it marks failed a run a crash cut short.
  if ! out=$(systemctl enable polvo-update.service 2>&1) || ! out=$(systemctl enable --now polvo-update.path 2>&1); then
    rm -f -- "$d/helper.env"
    step updates warn "the polvo-update units could not be enabled ($out), so updating from the app is off; upgrade on the server: sudo polvo upgrade"
    return 0
  fi
  printf 'schema=1\nchannel=1\nrepo=%s\n' "$RELEASE_REPO" >"$d/helper.env.new"
  chmod 0644 "$d/helper.env.new"
  mv "$d/helper.env.new" "$d/helper.env"
  step updates ok "updates from the app: polvo-update.path runs polvo update-request when the app asks (journalctl -u polvo-update)"
}

unlink_command() {
  if [ -L "$SERVER_LINK" ] && [ "$(readlink "$SERVER_LINK")" = "$DIR/bin/polvo" ]; then
    rm -f -- "$SERVER_LINK"
    note "removed /usr/local/bin/polvo"
  fi
}

# ── The questions and the summary ──
wizard() {
  local def tries=0
  CUR_STEP=wizard
  if [ -n "$PUBLIC_URL_ARG" ]; then
    public_from "$PUBLIC_URL_ARG" || usage_fail "--public-url: $U_ERR"
  elif asking; then
    while :; do
      ask_value "What URL should your Polvo be reachable from? (example: localhost, or polvo.example.com)" localhost
      public_from "$ANSWER" && break
      human "    $U_ERR"
      tries=$((tries + 1))
      [ "$tries" -lt 5 ] || fail "no usable address after five tries; give one: --public-url <url>"
    done
  else
    public_from localhost
  fi
  PUBLIC_URL=$CAND
  def=$(pages_default)
  tries=0
  if [ -n "$PAGES_URL_ARG" ]; then
    pages_from "$PAGES_URL_ARG" || usage_fail "--pages-url: $U_ERR"
  elif asking; then
    while :; do
      ask_value "Published pages need an address of their own. Pages URL:" "$def"
      pages_from "$ANSWER" && break
      human "    $U_ERR"
      tries=$((tries + 1))
      [ "$tries" -lt 5 ] || fail "no usable pages address after five tries; give one: --pages-url <url>"
    done
  else
    pages_from "$def" || fail "the pages address worked out from $PUBLIC_URL ($def): $U_ERR Give one: --pages-url <url>"
  fi
  PAGES_URL=$CAND
  URLS_GIVEN=1
  step urls ok "URL $PUBLIC_URL, pages $PAGES_URL (Polvo itself listens on 127.0.0.1 only)"
  dns_check "$PUBLIC_URL"
  dns_check "$PAGES_URL"
  wizard_sandbox
}

isolation_words() {
  case $1 in
    sandcrab) echo "Sandcrab sandboxes (one per agent run)" ;;
    *) echo "users (each agent run as its own user inside Polvo's container)" ;;
  esac
}
summary() {
  local w=${#PUBLIC_URL}
  CUR_STEP=summary
  [ "${#PAGES_URL}" -le "$w" ] || w=${#PAGES_URL}
  human ""
  human "Polvo $VERSION will be installed:"
  human "$(printf '  URL         %-*s -> 127.0.0.1:%s on this server' "$w" "$PUBLIC_URL" "$PORT")"
  human "$(printf '  Pages       %-*s -> 127.0.0.1:%s' "$w" "$PAGES_URL" "$PAGES_PORT")"
  human "  Isolation   $(isolation_words "$([ "$SANDBOX" -eq 1 ] && echo sandcrab || echo users)")"
  human "  Files       $SHOWN_DIR (settings and secrets, readable by root only)"
  human "  Command     /usr/local/bin/polvo -> $SHOWN_DIR/bin/polvo"
  human "  Data        $SHOWN_DATA, $SHOWN_HARNESS"
  if [ "$SANDBOX" -eq 1 ]; then
    human "  Sandcrab    $PIN_SC_VERSION: /usr/local/bin/sandcrab, /etc/sandcrab, /var/lib/sandcrab,"
    human "              /srv/sandcrab-scratch, the systemd service sandcrab-server; the template"
    human "              image $DEFAULT_SANDBOX_IMAGE, pinned by digest"
  fi
  [ "$NEED_DOCKER" -eq 0 ] || human "  Docker      Docker Engine, through get.docker.com (its script is shown before it runs)"
  ask_default_yes "Go ahead?" || fail "stopped at your answer; nothing was changed"
}

# ── A second run ──
# An install here (its .polvo-install) of the same version is repaired, or changed by the flags
# given; a newer release upgrades it through polvo upgrade; an older one is refused, a release
# candidate of the version installed among them (0.2.0-rc.1 < 0.2.0-rc.2 < 0.2.0).
RERUN=0
SANDBOX_ACTION=""
server_rerun() {
  local installed
  [ -f "$DIR/.polvo-install" ] || return 0
  installed=$(kv_get "$DIR/.env" POLVO_VERSION)
  # A run cut short before its settings: a new install again.
  [ -n "$installed" ] || return 0
  [ "$(kv_get "$DIR/.env" POLVO_LAYOUT)" = host-folders ] ||
    fail "$SHOWN_DIR holds a polvo install that is not a server install (its .env has no POLVO_LAYOUT=host-folders). Moving an install to server mode is not supported; nothing was changed." 6
  # polvo upgrade runs this for the new version's files: no questions.
  [ "$FROM_UPGRADE" -eq 0 ] || return 0
  CUR_STEP=rerun
  if [ "$installed" = "$VERSION" ]; then
    RERUN=1
    return 0
  fi
  if version_newer "$VERSION" "$installed"; then
    [ "$NO_START" -eq 0 ] || return 0
    [ -z "$PUBLIC_URL_ARG$PAGES_URL_ARG$SANDBOX_ARG" ] ||
      usage_fail "polvo $installed is installed here and this is $VERSION: upgrade first (run this again without --public-url, --pages-url and --sandbox), then give them on a run of their own"
    step upgrade start "polvo $installed is installed here"
    ask_default_yes "Upgrade $installed -> $VERSION?" || fail "not upgraded, at your answer; nothing was changed"
    if [ "$DRY" -eq 1 ]; then
      note "[dry-run] would run: $DIR/bin/polvo upgrade $VERSION${DIGEST:+ --digest $DIGEST}"
      exit 0
    fi
    hand_to_upgrade
  fi
  fail "$installed is installed; this installer is $VERSION. To go back to the version before the last upgrade: polvo rollback."
}
# What a second run of the same version does: the recorded settings, the changes the flags ask
# for, then one question.
rerun_plan() {
  local cur_iso changes=""
  CUR_STEP=rerun
  PUBLIC_URL=$(kv_get "$DIR/polvo.env" POLVO_PUBLIC_URL)
  PAGES_URL=$(kv_get "$DIR/polvo.env" POLVO_PAGES_URL)
  cur_iso=$(kv_get "$DIR/.env" POLVO_ISOLATION)
  if [ -n "$PUBLIC_URL_ARG" ]; then
    public_from "$PUBLIC_URL_ARG" || usage_fail "--public-url: $U_ERR"
    [ "$CAND" = "$PUBLIC_URL" ] || changes="$changes|URL         $PUBLIC_URL -> $CAND"
    PUBLIC_URL=$CAND
    # A new URL without --pages-url takes the pages address worked out from it.
    [ -n "$PAGES_URL_ARG" ] || PAGES_URL_ARG=$(pages_default)
  fi
  if [ -n "$PAGES_URL_ARG" ]; then
    pages_from "$PAGES_URL_ARG" || usage_fail "--pages-url: $U_ERR"
    [ "$CAND" = "$PAGES_URL" ] || changes="$changes|Pages       $PAGES_URL -> $CAND"
    PAGES_URL=$CAND
  fi
  if [ -n "$changes" ]; then
    URLS_GIVEN=1
    RESTART=1
    dns_check "$PUBLIC_URL"
    dns_check "$PAGES_URL"
  fi
  case "$SANDBOX_ARG:$cur_iso" in
    yes:sandcrab | no:users | no: | :*) ;;
    yes:*)
      sandbox_support
      [ "$SB_SUPPORTED" -eq 1 ] ||
        fail "--sandbox yes, but: $SB_REASON. Nothing was changed."
      SANDBOX_ACTION=on
      SANDBOX_EXPLICIT=1
      changes="$changes|Isolation   users -> Sandcrab sandboxes (one per agent run)"
      ;;
    no:*)
      SANDBOX_ACTION=off
      changes="$changes|Isolation   Sandcrab sandboxes -> users (the Sandcrab service stays installed)"
      ;;
  esac
  human ""
  human "Polvo $VERSION is installed here:"
  human "  URL         ${PUBLIC_URL:-(not set yet)}"
  human "  Pages       ${PAGES_URL:-(not set yet)}"
  human "  Isolation   $(isolation_words "$cur_iso")"
  human "  Files       $SHOWN_DIR; data in $SHOWN_DATA, $SHOWN_HARNESS"
  if [ -z "$changes" ]; then
    human "A repair fetches the files again, starts polvo and checks its walls. It changes no setting."
    ask_default_yes "Repair?" || fail "not repaired, at your answer; nothing was changed"
  else
    human "This run changes:"
    printf '%s\n' "${changes#|}" | tr '|' '\n' | sed 's/^/  /'
    ask_default_yes "Go ahead?" || fail "stopped at your answer; nothing was changed"
  fi
}

# ── The sandbox, turned on or off by polvo ──
SANDBOX_STATE=""
SANDBOX_FAIL_REASON=""
SANDBOX_EXIT=0
SANDBOX_HINT=0
server_sandbox() {
  local action=$SANDBOX_ACTION rc out reason
  CUR_STEP=sandbox
  [ "$RERUN" -eq 1 ] || { [ "$SANDBOX" -eq 0 ] || action=on; }
  SANDBOX_STATE=$(kv_get "$DIR/.env" POLVO_ISOLATION)
  # A repair never turns the sandbox on (a run cut short before it did, or --sandbox no): where
  # this server supports it, the end says how, in one line.
  if [ "$RERUN" -eq 1 ] && [ -z "$action" ] && [ "$SANDBOX_STATE" = users ] && [ -x "$DIR/bin/polvo" ]; then
    sandbox_support
    SANDBOX_HINT=$SB_SUPPORTED
  fi
  case $action in
    off)
      step sandbox start "Turning the sandbox off (polvo sandbox off)"
      rc=0
      "$POLVO_CMD" sandbox off || rc=$?
      case $rc in
        0) ;;
        5) fail "polvo sandbox off failed its isolation check; polvo's message above says whether the stack was stopped. $POLVO_CMD doctor shows more." 5 ;;
        *) fail "polvo sandbox off failed (above)" ;;
      esac
      SANDBOX_STATE=users
      step sandbox ok "each agent run now uses users isolation; the Sandcrab service stays installed"
      ;;
    on)
      step sandbox start "Turning the sandbox on (polvo sandbox on): Sandcrab $PIN_SC_VERSION, the template image, the sandcrab-server service"
      SB_TMP=$(mktemp "$DIR/.sandbox.XXXXXX")
      rc=0
      "$POLVO_CMD" sandbox on --yes >"$SB_TMP" 2>&1 || rc=$?
      sed '/^$/d; s/^/      /' "$SB_TMP"
      out=$(cat "$SB_TMP")
      rm -f -- "$SB_TMP"
      SB_TMP=""
      case $rc in
        0)
          SANDBOX_STATE=sandcrab
          step sandbox ok "on: each agent run starts in a Sandcrab sandbox of its own"
          return 0
          ;;
        10 | 11) ;;
        # Not a fallback: Polvo is not running on verified walls. Its isolation check failed (5;
        # polvo says whether its stop of the stack worked), or it did not start again (any other).
        5) fail "polvo sandbox on failed its isolation check on users isolation too, so agents would not be walled off; polvo's message above says whether the stack was stopped. $POLVO_CMD doctor shows more." 5 ;;
        *) fail "polvo sandbox on failed with exit $rc, and Polvo is not known to run on verified walls (the lines above say why). See: $POLVO_CMD status; $POLVO_CMD logs workspace" ;;
      esac
      reason=$(printf '%s\n' "$out" | sed -n 's/^.*The sandbox could not be turned on: \(.*\)\. Polvo runs with users isolation.*$/\1/p' | tail -n 1)
      [ -n "$reason" ] || [ "$rc" -ne 10 ] || reason=$(printf '%s\n' "$out" | sed '/^$/d' | tail -n 1)
      reason=${reason%%"$SB_TAIL"}
      reason=${reason%.}
      [ -n "$reason" ] || reason="polvo sandbox on failed with exit $rc (above)"
      SANDBOX_STATE=fallback
      SANDBOX_FAIL_REASON=$reason
      step sandbox warn "the sandbox could not be turned on: $reason. Polvo runs with users isolation. Fix that and run: sudo polvo sandbox on"
      # You asked for it by name: automation must not believe it got one. Only your y or yes on
      # a terminal accepts users isolation; Enter, no answer and --yes are not that answer (exit 7).
      # The default no is for now: once a dedicated no-sandbox mode exists, the installer will
      # install without the sandbox and warn clearly instead of asking.
      if [ "$SANDBOX_EXPLICIT" -eq 1 ]; then
        if ! asking || ! ask_explicit "Continue without the sandbox?"; then
          SANDBOX_EXIT=7
        fi
      fi
      ;;
  esac
}

# ── The end, word for word (the design's section 7) ──
final_block() {
  local pub=$PUBLIC_URL pages=$PAGES_URL st claimed=0 lh=0 iso upub upages token claim docs_ref
  [ "$DRY" -eq 0 ] || return 0
  pub=${pub:-$(kv_get "$DIR/polvo.env" POLVO_PUBLIC_URL)}
  pages=${pages:-$(kv_get "$DIR/polvo.env" POLVO_PAGES_URL)}
  parse_url "$pages" && upages=${U_PORT:-$PAGES_PORT}
  parse_url "$pub" || true
  if is_loopback "$U_HOST"; then
    lh=1
    upub=${U_PORT:-$PORT}
  fi
  # Claimed already (a repair): no warning. Unknown counts as not claimed.
  st=$(curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/setup" 2>/dev/null || true)
  case $st in *'"needed":false'*) claimed=1 ;; esac
  case $SANDBOX_STATE in
    sandcrab) iso="Sandcrab: each agent run starts in a sandbox of its own" ;;
    fallback) iso="users (the sandbox could not be turned on: $SANDBOX_FAIL_REASON; sudo polvo sandbox on)" ;;
    *) iso="users: each agent run has its own user inside Polvo's container" ;;
  esac
  human ""
  human "Polvo $VERSION is running."
  human ""
  if [ "$lh" -eq 1 ]; then
    human "$(printf '  URL        %-33s  (on this server only)' "$pub")"
  else
    human "$(printf '  URL        %-33s  (served by Polvo on 127.0.0.1:%s)' "$pub" "$PORT")"
  fi
  human "$(printf '  Pages      %-33s  (127.0.0.1:%s)' "$pages" "$PAGES_PORT")"
  human "  Isolation  $iso"
  [ "$SANDBOX_HINT" -eq 0 ] || human "             The sandbox is off, and this server supports it: sudo polvo sandbox on"
  human "  Install    $SHOWN_DIR   (the command: polvo)"
  [ "$claimed" -eq 0 ] || return 0
  human ""
  human "WARNING: this Polvo is not claimed yet."
  if [ "$lh" -eq 1 ]; then
    human "Until you claim it, anyone who can reach port $PORT on this server can open its"
  else
    human "Until you claim it, anyone who can reach $pub can open its"
  fi
  human "setup page, and whoever enters the setup code becomes its owner. Claim it as"
  human "soon as the address works."
  human ""
  # The only secret ever printed, and only to a terminal (both outputs): logs are often kept. It
  # rides after `#` in the claim link: a browser never sends that part to a server or a proxy's
  # log, and the page takes it out of the address once read.
  if interactive && terminal_out; then
    token=$(kv_get "$DIR/polvo.env" POLVO_SETUP_TOKEN)
    human "  Claim it at   $pub/welcome#code=$token"
    token=""
    human "                (the link carries the setup code; later: sudo grep '^POLVO_SETUP_TOKEN=' $SHOWN_DIR/polvo.env)"
    claim="Open the claim link: it fills in the setup code."
  else
    human "  Claim it at   $pub/welcome"
    human "  Setup code    not printed without a terminal; read it with:"
    human "                sudo grep '^POLVO_SETUP_TOKEN=' $SHOWN_DIR/polvo.env"
    claim="Open the claim URL and enter the setup code."
  fi
  human ""
  human "Next:"
  # A pre-release's docs are its branch's (vX.Y.Z), later that version's tag.
  docs_ref=v$VERSION
  [[ ! $VERSION =~ $PRE_VERSION_RE ]] || docs_ref=v${VERSION%%-*}
  if [ "$lh" -eq 1 ]; then
    human "  1. From your computer: ssh -L $upub:127.0.0.1:$PORT -L ${upages:-$PAGES_PORT}:127.0.0.1:$PAGES_PORT <you>@<this server>"
    human "  2. $claim"
  else
    human "  1. Put a reverse proxy with TLS in front of the two ports above:"
    human "     https://github.com/$RELEASE_REPO/blob/$docs_ref/docs/install.md#reverse-proxy-and-tls"
    human "     To keep Polvo private instead, use Tailscale:"
    human "     https://github.com/$RELEASE_REPO/blob/$docs_ref/docs/install.md#private-with-tailscale"
    human "  2. $claim"
    human "  3. On your phone, open $pub and add it to the Home Screen"
    human "     (iPhone: Share, Add to Home Screen; Android: Install app)."
  fi
}

# Web Push keys, once, when the URL is https: made by the image itself (polvo.mjs vapid-keys) in a
# throwaway container with no network, read from its output into polvo.env through awk's
# environment, never printed. A re-run never rewrites a key that is there.
write_vapid() {
  local f=$DIR/polvo.env out pub priv subj stage
  CUR_STEP=vapid
  case $(kv_get "$f" POLVO_PUBLIC_URL) in https://*) ;; *) return 0 ;; esac
  if [ -n "$(kv_get "$f" POLVO_VAPID_PUBLIC_KEY)$(kv_get "$f" POLVO_VAPID_PRIVATE_KEY)" ]; then return 0; fi
  if [ "$DRY" -eq 1 ]; then
    note "[dry-run] would make the Web Push keys with the image (polvo.mjs vapid-keys) into polvo.env"
    return 0
  fi
  subj=$(kv_get "$f" POLVO_PUBLIC_URL)
  if ! out=$(rt run --rm --network none --cap-drop ALL --user 60999:60999 --entrypoint node \
    "$IMAGE:$VERSION${DIGEST:+@$DIGEST}" /opt/polvo/current/apps/api/bin/polvo.mjs vapid-keys 2>/dev/null); then
    step vapid warn "the Web Push keys could not be made, so notifications stay off; polvo.env's comment says how to make them"
    return 0
  fi
  pub=$(printf '%s\n' "$out" | sed -n 's/^POLVO_VAPID_PUBLIC_KEY=\([A-Za-z0-9_-]\{20,\}\)$/\1/p' | head -n 1)
  priv=$(printf '%s\n' "$out" | sed -n 's/^POLVO_VAPID_PRIVATE_KEY=\([A-Za-z0-9_-]\{20,\}\)$/\1/p' | head -n 1)
  out=""
  if [ -z "$pub" ] || [ -z "$priv" ]; then
    step vapid warn "the image's vapid-keys gave an unexpected shape, so notifications stay off"
    return 0
  fi
  stage=$(mktemp "$DIR/.vapid.XXXXXX")
  SECRETS_STAGE=$stage
  PUB="$pub" PRIV="$priv" SUBJ="$subj" awk '
    /^POLVO_VAPID_PUBLIC_KEY=/ { print "POLVO_VAPID_PUBLIC_KEY=" ENVIRON["PUB"]; next }
    /^POLVO_VAPID_PRIVATE_KEY=/ { print "POLVO_VAPID_PRIVATE_KEY=" ENVIRON["PRIV"]; next }
    /^POLVO_VAPID_SUBJECT=/ { print "POLVO_VAPID_SUBJECT=" ENVIRON["SUBJ"]; next }
    { print }
  ' "$f" >"$stage"
  pub=""
  priv=""
  chmod 0600 "$stage"
  mv "$stage" "$f"
  SECRETS_STAGE=""
  step vapid ok "Web Push keys made once into polvo.env (never printed; subject $subj)"
}

NEED_DOCKER=0
main_server() {
  [ "$DRY" -eq 0 ] || human "Dry run: nothing will be changed; every change is printed instead."
  check_platform
  check_tools
  step mode ok "a server install (root on Linux): $SHOWN_DIR, data in $SHOWN_DATA and $SHOWN_HARNESS, SQLite"
  # No terminal: every default and the flags, never a question that waits. Docker still needs
  # --install-runtime=get-docker (ask_explicit ignores this).
  interactive || YES=1
  choose_source
  PROJECT=${PROJECT:-$(kv_get "$DIR/.env" COMPOSE_PROJECT_NAME)}
  PROJECT=${PROJECT:-$PROJECT_DEFAULT}
  IMAGE=${IMAGE:-$(kv_get "$DIR/.env" POLVO_IMAGE)}
  IMAGE=${IMAGE:-$DEFAULT_IMAGE}
  server_rerun
  check_data_folders
  choose_database
  [ "$EXISTING_DIR" -eq 0 ] || take_lock
  if ! detect_runtime; then
    [ "$RERUN" -eq 0 ] && [ "$FROM_UPGRADE" -eq 0 ] || fail "no container runtime answers, and this install needs one. Start Docker (systemctl start docker), then run this again." 3
    NEED_DOCKER=1
    RT_CLI=""
  fi
  [ "$NEED_DOCKER" -eq 1 ] || check_ownership
  if [ "$FROM_UPGRADE" -eq 0 ]; then
    preflight_pins
    server_resources
    check_network
    choose_ports
    if [ "$RERUN" -eq 1 ]; then rerun_plan; else wizard; fi
    if [ "$SANDBOX" -eq 1 ] || [ "$SANDBOX_ACTION" = on ]; then size_sandbox_runs; fi
    if [ "$NEED_DOCKER" -eq 1 ]; then
      CUR_STEP=runtime-install
      explain_runtimes
      step runtime-install ask "no container runtime; suggested here: get-docker"
      case $(choose_runtime) in
        "") fail "no container runtime. Install one, or run again with --install-runtime=get-docker (your consent to install it)" 3 ;;
        get-docker) ;;
        *) fail "no container runtime, and none installed. Run again when you have one." 3 ;;
      esac
    fi
    [ "$RERUN" -eq 1 ] || summary
    if [ "$DRY" -eq 1 ]; then
      CUR_STEP=finish
      step finish finished "dry run: nothing was changed"
      exit 0
    fi
    if [ "$NEED_DOCKER" -eq 1 ]; then
      install_get_docker
      detect_runtime || fail "Docker was installed but does not answer: systemctl status docker" 3
      check_ownership
    fi
  fi
  prepare_dir
  take_lock
  fetch_files
  [ "$FROM_UPGRADE" -eq 0 ] || choose_ports
  choose_subnet
  write_settings
  write_secrets
  link_command
  install_update_helper
  if [ "$NO_START" -eq 1 ]; then
    CUR_STEP=finish
    step finish finished "files and settings written (--no-start)"
    exit 0
  fi
  start_stack
  server_sandbox
  CUR_STEP=finish
  step finish finished "polvo $VERSION runs on 127.0.0.1:$PORT"
  final_block
  exit "$SANDBOX_EXIT"
}

# ── Main ────────────────────────────────────────────────────────────────────────────────────
EXISTING=0
EXISTING_DIR=0
[ ! -f "$DIR/.polvo-install" ] || EXISTING_DIR=1
main() {
  [ "$UNINSTALL" -eq 0 ] || uninstall
  [ "$ORPHANS" -eq 0 ] || delete_orphan_volumes
  [ "$SERVER" -eq 0 ] || main_server
  [ "$DRY" -eq 0 ] || human "Dry run: nothing will be changed; every change is printed instead."
  check_platform
  [ "$OS" != linux ] || note "Sandboxes need a root install: sudo bash install.sh installs polvo as this server's service, in /opt/polvo"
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
    hand_to_upgrade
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
