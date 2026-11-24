#!/usr/bin/env bash
# deploy.sh: set up and update polvo-bot on one Linux machine. README.md in this folder is the
# procedure; this script does the repeatable parts of it.
#
#   sudo ./deploy.sh install [--yes]          system setup: users, groups, directories, units,
#                                             firewall table, Postgres. Root. Safe to rerun.
#   ./deploy.sh release <git-ref> [--yes]     build <git-ref> from this clone and switch to it.
#                                             Your admin user, NOT root (uses sudo for 4 steps).
#   ./deploy.sh rollback [--yes]              switch back to the release before the current one.
#   ./deploy.sh status                        which release runs, unit states, health.
#   sudo ./deploy.sh verify                   checks: isolation, firewall, listeners (read-only but a probe folder).
#
# Promises: idempotent (running a command twice leaves the same state); prints what it will do
# before doing it; asks before replacing a changed file, restarting the app, or deleting old
# release folders (--yes answers "yes" to those, never to anything else); never touches the
# Postgres volume (no `down`, no `volume rm`); never prints a secret.
#
# Layout it manages (README.md, "What goes where"):
#   /opt/polvo/releases/<sha12>/   built code, owned by the admin user, read-only to polvo
#   /opt/polvo/current             symlink to the active release (units run from here)
#   /opt/polvo/stack/compose.yaml  Postgres and the test Postgres; /opt/polvo/stack/.env (rendered,
#                                  root-only) holds their ports and the test server's password
#   /etc/polvo/                    polvo.env, postgres.env (you write them), polvo.nft (rendered)
#
# Unattended (over SSH, no terminal): pass --yes. `install` runs under `sudo -S`. `release` calls
# sudo four times; with no terminal it needs SUDO_ASKPASS (a helper that prints the password),
# and it checks that up front, before building anything (README.md, "Running it unattended").
#   /var/lib/polvo/                data directory (POLVO_DATA_DIR)
#   /var/backups/polvo/            backups (polvo-backup)
set -euo pipefail
umask 022

PREFIX=/opt/polvo
RELEASES=$PREFIX/releases
CURRENT=$PREFIX/current
STACK=$PREFIX/stack
ETC=/etc/polvo
ENV_FILE=$ETC/polvo.env
PG_ENV_FILE=$ETC/postgres.env
DATA=/var/lib/polvo
BACKUPS=/var/backups/polvo
UNIT_DIR=/etc/systemd/system
UNITS=(polvo-api.service polvo-db.service polvo-firewall.service polvo-backup.service polvo-backup.timer)
PG_VOLUME=polvo_pgdata
STACK_ENV=$STACK/.env
HEALTH_URL=http://127.0.0.1:4420/health
KEEP_RELEASES=3
# The Node major the unit, the build and the sandbox need (package.json engines, .nvmrc).
NODE_MAJOR=26
POOL_MAX=99
# The app's own loopback ports (API, MCP proxy, egress proxy, model proxy, pages); the Postgres
# host port (POLVO_PG_PORT) is added where it is known.
APP_PORTS=(4420 4421 4422 4423 4430)

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ME=$(basename "$0")

log() { printf '[%s] %s\n' "$ME" "$*"; }
warn() { printf '[%s] WARN: %s\n' "$ME" "$*" >&2; }
die() {
  printf '[%s] ERROR: %s\n' "$ME" "$*" >&2
  exit 1
}
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "missing command: $1 (README.md, Prerequisites)"; }

ASSUME_YES=0
# True when this process has a controlling terminal. `[[ -r /dev/tty ]]` is not enough: the device
# node is mode 0666 everywhere, and opening it fails only when there is no terminal (ssh host cmd).
have_tty() { { : </dev/tty; } 2>/dev/null; }

# confirm "<question>": yes/no on the terminal. --yes answers yes. No terminal and no --yes: stop.
# The only place this script ever waits for input.
confirm() {
  if [[ $ASSUME_YES -eq 1 ]]; then
    log "$1 -> yes (--yes)"
    return 0
  fi
  have_tty || die "$1: needs a terminal to answer, or --yes"
  local a
  printf '[%s] %s [y/N] ' "$ME" "$1" >/dev/tty
  read -r a </dev/tty
  [[ $a == y || $a == Y || $a == yes ]]
}

# sudo for the admin-user commands. With SUDO_ASKPASS set, -A: the helper gives the password, so
# no terminal is needed (README.md, "Running it unattended"). -n never: it would fail on a
# password-protected sudo instead of asking.
as_root() {
  if [[ -n ${SUDO_ASKPASS:-} ]]; then sudo -A "$@"; else sudo "$@"; fi
}

# Value of KEY in the env file, without sourcing it (never executes or prints the file).
env_get() {
  local key=$1 v
  v=$(sed -n "s/^[[:space:]]*${key}=//p" "$ENV_FILE" | tail -n 1)
  v=${v%$'\r'}
  v=${v#\"}
  v=${v%\"}
  printf '%s' "$v"
}

pool_users() { getent passwd | awk -F: '$1 ~ /^polvo-agent-[0-9]+$/ { print $1 }'; }
untrusted_users() { getent passwd | awk -F: '$1 ~ /^polvo-untrusted-[0-9]+$/ { print $1 }'; }

# parse_range <NAME> <value>: sets RANGE_FIRST/RANGE_LAST from "first-last", or dies.
RANGE_FIRST=0
RANGE_LAST=0
parse_range() {
  local name=$1 v=$2
  [[ $v =~ ^([0-9]+)-([0-9]+)$ ]] || die "$name must look like 61001-61008 in $ENV_FILE (got \"$v\")"
  RANGE_FIRST=${BASH_REMATCH[1]}
  RANGE_LAST=${BASH_REMATCH[2]}
  ((RANGE_FIRST <= RANGE_LAST)) || die "$name: first uid is above the last"
  ((RANGE_FIRST > 60000 && RANGE_LAST < 65534)) || die "$name must sit between 60001 and 65533 (outside login users and nobody)"
  ((RANGE_LAST - RANGE_FIRST + 1 <= POOL_MAX)) || die "$name holds more than $POOL_MAX users"
}

# The Postgres host port: POLVO_PG_PORT in polvo.env (root reads it), else the rendered stack
# .env (what the running container uses), else 5432.
pg_port() {
  local p=""
  [[ -r $ENV_FILE ]] && p=$(env_get POLVO_PG_PORT)
  [[ -n $p || ! -r $STACK_ENV ]] || p=$(sed -n 's/^POLVO_PG_PORT=//p' "$STACK_ENV" | tail -n 1)
  printf '%s' "${p:-5432}"
}

# ensure_user <name> <uid> <comment>: a no-login user with a group of the same number.
ensure_user() {
  local name=$1 uid=$2 comment=$3 owner gname
  owner=$(getent passwd "$uid" | cut -d: -f1 || true)
  [[ -z $owner || $owner == "$name" ]] || die "uid $uid already belongs to '$owner'; choose another range"
  gname=$(getent group "$uid" | cut -d: -f1 || true)
  [[ -z $gname || $gname == "$name" ]] || die "gid $uid already belongs to group '$gname'; choose another range"
  if getent passwd "$name" >/dev/null; then
    [[ $(id -u "$name") == "$uid" ]] || die "$name exists with uid $(id -u "$name"), expected $uid; fix by hand"
    log "  exists: $name ($uid)"
  else
    [[ -n $gname ]] || groupadd --gid "$uid" "$name"
    # Locked password (useradd's default), no shell, no home: setpriv starts the CLI directly,
    # and the engine passes the HOME it wants in the child env.
    useradd --uid "$uid" --gid "$uid" --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin --comment "$comment" "$name"
    log "  created: $name ($uid)"
  fi
}

wait_health() {
  local i
  for ((i = 0; i < $1; i += 2)); do
    curl -fsS --max-time 3 -o /dev/null "$HEALTH_URL" 2>/dev/null && return 0
    sleep 2
  done
  return 1
}

# install_file <src> <dest> <mode> [owner:group] [secret]: copy when missing; when different, show
# the diff and ask. Same content: nothing happens. With "secret" the diff is never shown.
CHANGED=0
install_file() {
  local src=$1 dest=$2 mode=$3 owner=${4:-root:root} secret=${5:-}
  if [[ -f $dest ]] && cmp -s "$src" "$dest"; then
    chmod "$mode" "$dest"
    chown "$owner" "$dest"
    log "  same: $dest"
    return 0
  fi
  if [[ -f $dest ]]; then
    if [[ -n $secret ]]; then
      log "  $dest differs from the rendered one (it holds a secret: no diff shown)"
    else
      diff -u "$dest" "$src" || true
    fi
    confirm "replace $dest with the version above?" || {
      warn "kept the old $dest"
      return 0
    }
  fi
  install -m "$mode" -o "${owner%%:*}" -g "${owner##*:}" "$src" "$dest"
  CHANGED=1
  log "  wrote: $dest"
}

# ensure_dir <path> <owner:group> <mode>: create or correct the top directory only (never recursive).
ensure_dir() {
  local path=$1 owner=$2 mode=$3
  if [[ -d $path ]]; then
    log "  exists: $path ($owner $mode enforced)"
  else
    log "  create: $path ($owner $mode)"
  fi
  install -d -o "${owner%%:*}" -g "${owner##*:}" -m "$mode" "$path"
}

# ─────────────────────────────────────────────────────────────────────────────────────────
# install (root)
# ─────────────────────────────────────────────────────────────────────────────────────────
cmd_install() {
  [[ $EUID -eq 0 ]] || die "install needs root: sudo $0 install"
  local admin=${POLVO_ADMIN:-${SUDO_USER:-}}
  [[ -n $admin && $admin != root ]] || die "run it with sudo from your own (admin) user, or set POLVO_ADMIN=<user>; releases are built as that user, not as root"
  id "$admin" >/dev/null 2>&1 || die "user $admin does not exist"

  # ── Preflight ──
  [[ -d /run/systemd/system ]] || die "systemd is not running"
  [[ -x /usr/bin/setpriv ]] || die "/usr/bin/setpriv missing (package util-linux)"
  [[ -x /usr/bin/python3 ]] || die "/usr/bin/python3 missing (package python3): every run-user child starts through it, unable to create a user namespace"
  for c in nft docker git curl node getent useradd groupadd usermod sed awk diff cmp ss; do need_cmd "$c"; done
  docker compose version >/dev/null 2>&1 || die "docker compose v2 missing (package docker-compose-plugin)"
  check_node /usr/bin/node

  [[ -f $ENV_FILE ]] || die "$ENV_FILE missing: write it first (README.md, step 4)"
  [[ -f $PG_ENV_FILE ]] || die "$PG_ENV_FILE missing: write it first (README.md, step 4)"
  local m
  m=$(stat -c %a "$PG_ENV_FILE")
  [[ $m == 600 || $m == 400 ]] || die "$PG_ENV_FILE has mode $m; it must be 0600 (sudo chmod 600 $PG_ENV_FILE)"
  m=$(stat -c %a "$ENV_FILE")
  [[ ${m: -1} == 0 ]] || die "$ENV_FILE is readable by everyone (mode $m); it must be 0640 root:polvo"
  [[ -n $(sed -n 's/^POSTGRES_PASSWORD=\(.\+\)$/\1/p' "$PG_ENV_FILE") ]] || die "POSTGRES_PASSWORD is empty in $PG_ENV_FILE"

  [[ $(env_get POLVO_ISOLATION) == users ]] || die "POLVO_ISOLATION must be \"users\" in $ENV_FILE on this host"
  [[ $(env_get POLVO_DATA_DIR) == "$DATA" ]] || die "POLVO_DATA_DIR must be $DATA (the unit allows writes only there)"
  local first last ufirst=0 ulast=0 untrusted
  parse_range POLVO_AGENT_POOL "$(env_get POLVO_AGENT_POOL)"
  first=$RANGE_FIRST
  last=$RANGE_LAST
  # Sandboxed checks of Auto fix (design §6.4, S-03): a second range, never overlapping the first.
  untrusted=$(env_get POLVO_UNTRUSTED_POOL)
  if [[ -n $untrusted ]]; then
    parse_range POLVO_UNTRUSTED_POOL "$untrusted"
    ufirst=$RANGE_FIRST
    ulast=$RANGE_LAST
    ((ulast < first || ufirst > last)) || die "POLVO_UNTRUSTED_POOL overlaps POLVO_AGENT_POOL"
  else
    warn "POLVO_UNTRUSTED_POOL is empty: GitHub Auto fix cannot run its sandboxed checks (env.example)"
  fi

  # Postgres host port: polvo.env, compose (via $STACK_ENV) and DATABASE_URL must agree.
  local pgport dburl
  pgport=$(env_get POLVO_PG_PORT)
  pgport=${pgport:-5432}
  if [[ ! $pgport =~ ^[0-9]+$ ]] || ((pgport < 1024 || pgport > 65535)); then
    die "POLVO_PG_PORT must be a port from 1024 to 65535 (got \"$pgport\")"
  fi
  dburl=$(env_get DATABASE_URL)
  [[ $dburl == *"@127.0.0.1:$pgport/"* ]] || die "DATABASE_URL must point at 127.0.0.1:$pgport (POLVO_PG_PORT); fix one of them in $ENV_FILE"
  # Another project's Postgres on the same port would make polvo-db fail to start (or worse,
  # polvo-api talk to the wrong database). Ours is the container polvo-db.
  if ss -H -tln "sport = :$pgport" | grep -q . && ! docker ps --filter name=^polvo-db$ --format '{{.Ports}}' | grep -q ":$pgport->"; then
    die "port $pgport is taken by something other than polvo-db (sudo ss -tlnp 'sport = :$pgport'); set POLVO_PG_PORT to a free port and DATABASE_URL to match"
  fi

  # Run slots (design 8.1, 10.3): POLVO_MAX_RUNS slots of 100 ports each from 20000. polvo.nft
  # opens exactly that range on loopback to the pool users.
  local maxruns run_first=20000 run_last
  maxruns=$(env_get POLVO_MAX_RUNS)
  maxruns=${maxruns:-4}
  if [[ ! $maxruns =~ ^[0-9]+$ ]] || ((maxruns < 1 || maxruns > 64)); then
    die "POLVO_MAX_RUNS must be a whole number from 1 to 64 (got \"$maxruns\")"
  fi
  run_last=$((run_first + 100 * maxruns - 1))

  # The test Postgres (design 10.3): optional, never the live one.
  local testurl testport="" testpw=""
  testurl=$(env_get POLVO_TEST_PG_URL)
  if [[ -n $testurl ]]; then
    testport=$(env_get POLVO_TEST_PG_PORT)
    testport=${testport:-5442}
    testpw=$(env_get POLVO_TEST_PG_PASSWORD)
    if [[ ! $testport =~ ^[0-9]+$ ]] || ((testport < 1024 || testport > 65535)); then
      die "POLVO_TEST_PG_PORT must be a port from 1024 to 65535 (got \"$testport\")"
    fi
    ((testport != pgport)) || die "POLVO_TEST_PG_PORT must differ from POLVO_PG_PORT: the test server is never the live one"
    ((testport < run_first || testport > run_last)) || die "POLVO_TEST_PG_PORT must lie outside the run slots' ports $run_first-$run_last"
    [[ $testpw =~ ^[A-Za-z0-9]{16,}$ ]] || die "POLVO_TEST_PG_PASSWORD must be at least 16 letters or digits (openssl rand -hex 24)"
    [[ $testurl == "postgres://postgres:$testpw@127.0.0.1:$testport/"* ]] ||
      die "POLVO_TEST_PG_URL must be postgres://postgres:<POLVO_TEST_PG_PASSWORD>@127.0.0.1:$testport/postgres (env.example)"
    if ss -H -tln "sport = :$testport" | grep -q . && ! docker ps --filter name=^polvo-test-db$ --format '{{.Ports}}' | grep -q ":$testport->"; then
      die "port $testport is taken by something other than polvo-test-db (sudo ss -tlnp 'sport = :$testport'); set POLVO_TEST_PG_PORT to a free port and POLVO_TEST_PG_URL to match"
    fi
  else
    warn "POLVO_TEST_PG_URL is empty: runs get no test database (env.example)"
  fi

  # The ephemeral port range (review M2): a test server bound to port 0 gets a port from it, and
  # polvo.nft opens it on loopback to the pool. Read, never changed (it is host-wide).
  local eph_first eph_last
  read -r eph_first eph_last </proc/sys/net/ipv4/ip_local_port_range ||
    die "cannot read /proc/sys/net/ipv4/ip_local_port_range"
  if [[ ! $eph_first =~ ^[0-9]+$ || ! $eph_last =~ ^[0-9]+$ ]] || ((eph_first < 1024 || eph_first > eph_last || eph_last > 65535)); then
    die "net.ipv4.ip_local_port_range is \"$eph_first $eph_last\": expected two ports from 1024 to 65535, low first"
  fi
  overlaps() { (($1 <= eph_last && $2 >= eph_first)); }
  ! overlaps 4420 4430 || die "the ephemeral port range $eph_first-$eph_last overlaps polvo's ports 4420-4430 (net.ipv4.ip_local_port_range)"
  ! overlaps "$pgport" "$pgport" || die "the ephemeral port range $eph_first-$eph_last holds POLVO_PG_PORT $pgport: pick a Postgres port below $eph_first"
  [[ -z $testport ]] || ! overlaps "$testport" "$testport" ||
    die "the ephemeral port range $eph_first-$eph_last holds POLVO_TEST_PG_PORT $testport: pick a port below $eph_first"
  ! overlaps "$run_first" "$run_last" ||
    die "the ephemeral port range $eph_first-$eph_last overlaps the run slots' ports $run_first-$run_last (lower POLVO_MAX_RUNS)"

  # The Claude Code binary every pool user runs. ProtectHome=yes hides /home and /root from the
  # service, so a binary (or symlink target) there exists for you and not for polvo-api.
  local claude_bin claude_real
  claude_bin=$(env_get POLVO_CLAUDE_BIN)
  if [[ -z $claude_bin ]]; then
    claude_bin=$(PATH=/usr/local/bin:/usr/bin:/bin command -v claude || true)
    [[ -n $claude_bin ]] || die "no claude on /usr/local/bin:/usr/bin:/bin and POLVO_CLAUDE_BIN is empty (README.md, Prerequisites)"
    warn "POLVO_CLAUDE_BIN is empty; the service will find $claude_bin on its PATH. Setting it is clearer."
  fi
  [[ -x $claude_bin ]] || die "POLVO_CLAUDE_BIN=$claude_bin is not an executable file"
  claude_real=$(readlink -f "$claude_bin")
  case $claude_real in
    /home/* | /root/* | /run/user/*) die "POLVO_CLAUDE_BIN resolves to $claude_real, which polvo-api cannot see (ProtectHome=yes). Install Claude Code system-wide (README.md, Prerequisites)" ;;
  esac
  [[ $(stat -c %A "$claude_real") == *x ]] || die "$claude_real is not executable by other users (the pool users run it)"

  # The fake-GitHub bases are for the live test only: a loopback or http base would send the
  # GitHub token there.
  local k v
  for k in POLVO_GITHUB_API_BASE POLVO_GITHUB_GIT_BASE; do
    v=$(env_get "$k")
    [[ -z $v ]] && continue
    [[ $v == https://* && $v != *127.0.0.1* && $v != *localhost* ]] || die "$k=$v is a test value; remove it from $ENV_FILE (production talks to github.com)"
    warn "$k is set ($v): GitHub calls go there instead of github.com"
  done

  if [[ $(sysctl -n fs.protected_hardlinks 2>/dev/null || echo 0) != 1 ]]; then
    warn "fs.protected_hardlinks is not 1; packages/workspaces relies on it. Set it: echo fs.protected_hardlinks=1 | sudo tee /etc/sysctl.d/60-polvo.conf && sudo sysctl --system"
  fi

  cat <<EOF

install will make sure that (only what is missing or different changes):
  - system user and group 'polvo' exist (no login shell, home $DATA)
  - harness users polvo-agent-01.. exist for uids $first-$last, each with its own group of the
    same number, no login, no password; 'polvo' is a member of every one of those groups
  - $( ((ufirst)) && echo "sandbox users polvo-untrusted-01.. exist for uids $ufirst-$ulast (same shape, polvo in no group of theirs)" || echo "no sandbox users (POLVO_UNTRUSTED_POOL empty)")
  - directories exist with these owners and modes (top level only, never recursive):
      $DATA polvo:polvo 0711, its repos checkouts scratch memory agent-home harness-state runs untrusted 0711,
      pages policy 0700; $BACKUPS root:root 0700; $ETC root:polvo 0750;
      $PREFIX root 0755, $RELEASES $admin 0755, $STACK root 0755
  - $ETC/polvo.nft is rendered from polvo.nft for those uid ranges (checked with nft -c); pool
    users may also reach loopback ports $run_first-$run_last (run slots, POLVO_MAX_RUNS=$maxruns)$( [[ -n $testurl ]] && echo " and $testport (test Postgres)")
  - units in $UNIT_DIR: ${UNITS[*]}
  - /usr/local/sbin/polvo-backup and polvo-restore, $STACK/compose.yaml,
    $STACK_ENV (root-only: Postgres on 127.0.0.1:$pgport$( [[ -n $testurl ]] && echo ", test Postgres on 127.0.0.1:$testport and its password"))
  - the Docker volume $PG_VOLUME exists (created empty if missing, never removed)
  - $( [[ -n $testurl ]] && echo "the test Postgres (container polvo-test-db, data in memory) is started" || echo "no test Postgres (POLVO_TEST_PG_URL empty)")
  - polvo-firewall, polvo-db and polvo-backup.timer are enabled and started;
    polvo-api is enabled (started by 'deploy.sh release')
Changed files are shown as a diff and replaced only if you agree.

EOF
  confirm "go ahead?" || die "cancelled; nothing was changed"

  # ── Users and groups ──
  log "service user"
  if getent passwd polvo >/dev/null; then
    log "  exists: polvo"
  else
    useradd --system --user-group --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin \
      --comment "polvo-bot service" polvo
    log "  created: polvo"
  fi

  log "harness user pool ($first-$last)"
  local uid n name added_group=0
  for ((uid = first; uid <= last; uid++)); do
    n=$((uid - first + 1))
    name=$(printf 'polvo-agent-%02d' "$n")
    # HOME comes from the engine: the space's agent-home/<space>.
    ensure_user "$name" "$uid" "polvo harness user"
    if id -nG polvo | tr ' ' '\n' | grep -qx "$name"; then
      :
    else
      usermod -aG "$name" polvo
      added_group=1
      log "  polvo joined group $name"
    fi
  done
  # Pool users beyond the configured range are left alone (they may own data); say so.
  local u
  while read -r u; do
    uid=$(id -u "$u")
    ((uid >= first && uid <= last)) || warn "$u (uid $uid) is outside POLVO_AGENT_POOL; left as is"
  done < <(pool_users)

  # Sandbox slot users (POLVO_UNTRUSTED_POOL). polvo joins none of their groups: the engine
  # hands each slot two empty folders of its own (CAP_CHOWN) and copies the code in as the slot;
  # it never chowns a checkout.
  if ((ufirst)); then
    log "sandbox user pool ($ufirst-$ulast)"
    for ((uid = ufirst; uid <= ulast; uid++)); do
      name=$(printf 'polvo-untrusted-%02d' "$((uid - ufirst + 1))")
      ensure_user "$name" "$uid" "polvo sandbox slot"
    done
    while read -r u; do
      uid=$(id -u "$u")
      ((uid >= ufirst && uid <= ulast)) || warn "$u (uid $uid) is outside POLVO_UNTRUSTED_POOL; left as is"
    done < <(untrusted_users)
  fi

  # ── Directories ──
  log "directories"
  ensure_dir "$DATA" polvo:polvo 0711
  local d
  for d in repos checkouts scratch memory agent-home harness-state runs untrusted; do ensure_dir "$DATA/$d" polvo:polvo 0711; done
  # Each slot's HOME and work folder are untrusted/slot-<uid>/{home,work}, made 0700 by the
  # engine and emptied around every batch. The slot traverses the levels above them; bin/ holds
  # the engine's pnpm shim, read by every slot.
  if ((ufirst)); then
    for ((uid = ufirst; uid <= ulast; uid++)); do ensure_dir "$DATA/untrusted/slot-$uid" polvo:polvo 0711; done
    ensure_dir "$DATA/untrusted/bin" polvo:polvo 0755
  fi
  for d in pages policy; do ensure_dir "$DATA/$d" polvo:polvo 0700; done
  # An earlier install kept polvo's TMPDIR here (review N7): it now lives in /run/polvo
  # (polvo-api.service, RuntimeDirectory), never in the backed-up data folder. coreutils rm walks
  # without following links.
  if [[ -d $DATA/tmp && ! -L $DATA/tmp ]]; then
    rm -rf --one-file-system -- "$DATA/tmp"
    log "  removed: $DATA/tmp (polvo's TMPDIR is /run/polvo now)"
  fi
  ensure_dir "$BACKUPS" root:root 0700
  ensure_dir "$ETC" root:polvo 0750
  ensure_dir "$PREFIX" root:root 0755
  ensure_dir "$RELEASES" "$admin:$(id -gn "$admin")" 0755
  ensure_dir "$STACK" root:root 0755
  chown root:polvo "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  chown root:root "$PG_ENV_FILE"

  # ── Files ──
  log "firewall table"
  local rendered stackenv
  rendered=$(mktemp)
  stackenv=$(mktemp)
  # shellcheck disable=SC2064  # expand now: the paths are fixed
  trap "rm -f '$rendered' '$stackenv'" EXIT
  local untrusted_sed=(-e '/@UNTRUSTED_/d')
  ((ufirst)) && untrusted_sed=(-e "s/@UNTRUSTED_FIRST@/$ufirst/g" -e "s/@UNTRUSTED_LAST@/$ulast/g")
  local testpg_sed=(-e '/@TEST_PG_PORT@/d')
  [[ -n $testurl ]] && testpg_sed=(-e "s/@TEST_PG_PORT@/$testport/g")
  sed -e "s/@POOL_FIRST@/$first/g" -e "s/@POOL_LAST@/$last/g" "${untrusted_sed[@]}" "${testpg_sed[@]}" \
    -e "s/@RUN_PORT_FIRST@/$run_first/g" -e "s/@RUN_PORT_LAST@/$run_last/g" \
    -e "s/@EPHEMERAL_FIRST@/$eph_first/g" -e "s/@EPHEMERAL_LAST@/$eph_last/g" \
    -e '/@CHECK_UID@/d' -e '/@LOGIN_UID@/d' "$HERE/polvo.nft" >"$rendered"
  # No check or sign-in uid here: only the workspace container installs and signs in harness CLIs
  # (its entrypoint fills them).
  grep -q '@POOL_\|@UNTRUSTED_\|@TEST_PG_PORT@\|@RUN_PORT_\|@EPHEMERAL_\|@CHECK_UID@\|@LOGIN_UID@' "$rendered" && die "polvo.nft: a placeholder was left unreplaced"
  nft -c -f "$rendered" || die "nft rejected the rendered table; nothing loaded"
  CHANGED=0
  install_file "$rendered" "$ETC/polvo.nft" 0644
  local nft_changed=$CHANGED

  log "units and scripts"
  CHANGED=0
  for u in "${UNITS[@]}"; do install_file "$HERE/systemd/$u" "$UNIT_DIR/$u" 0644; done
  local units_changed=$CHANGED
  install_file "$HERE/backup.sh" /usr/local/sbin/polvo-backup 0755
  install_file "$HERE/restore.sh" /usr/local/sbin/polvo-restore 0755
  install_file "$HERE/compose.yaml" "$STACK/compose.yaml" 0644
  # Compose reads .env beside compose.yaml for ${POLVO_PG_PORT}: polvo-db, polvo-backup and
  # polvo-restore all run `docker compose -f $STACK/compose.yaml`, so they all see the same port.
  # It also holds the test Postgres's port and superuser password, so it is root-only (0600):
  # every compose command here runs as root.
  printf '# Rendered by deploy.sh install from %s. Edit that, not this.\nPOLVO_PG_PORT=%s\n' \
    "$ENV_FILE" "$pgport" >"$stackenv"
  [[ -n $testurl ]] && printf 'POLVO_TEST_PG_PORT=%s\nPOLVO_TEST_PG_PASSWORD=%s\n' "$testport" "$testpw" >>"$stackenv"
  local pg_before=""
  [[ -f $STACK_ENV ]] && pg_before=$(sed -n 's/^POLVO_PG_PORT=//p' "$STACK_ENV")
  CHANGED=0
  install_file "$stackenv" "$STACK_ENV" 0600 root:root secret
  local pg_changed=0 testpg_changed=$CHANGED
  [[ $CHANGED -eq 1 && $pg_before != "$pgport" ]] && pg_changed=1

  # ── Postgres volume: create when missing, never anything else ──
  log "database volume"
  if docker volume inspect "$PG_VOLUME" >/dev/null 2>&1; then
    log "  exists: $PG_VOLUME"
  else
    docker volume create "$PG_VOLUME" >/dev/null
    log "  created: $PG_VOLUME (empty; Postgres initialises it on first start)"
  fi

  # ── Enable and start ──
  log "systemd"
  systemctl daemon-reload
  systemctl enable polvo-firewall.service polvo-db.service polvo-backup.timer polvo-api.service >/dev/null
  if [[ $nft_changed -eq 1 ]] && systemctl is-active --quiet polvo-firewall.service; then
    systemctl reload polvo-firewall.service
  else
    systemctl start polvo-firewall.service
  fi
  nft list table inet polvo >/dev/null || die "the firewall table is not loaded: journalctl -u polvo-firewall"
  log "  polvo-firewall active"
  if [[ $pg_changed -eq 1 ]] && systemctl is-active --quiet polvo-db.service; then
    # A new host port needs the container recreated (`up` does that; the volume stays).
    warn "the Postgres port changed to $pgport; polvo-db is restarted, polvo-api must follow"
    systemctl restart polvo-db.service
  else
    systemctl start polvo-db.service
  fi
  log "  polvo-db active (Postgres healthy on 127.0.0.1:$pgport)"
  # The test Postgres: `up` creates it, or recreates it when its port or password changed (its
  # data is in memory anyway). Docker's restart policy brings it back after a reboot; polvo-api
  # makes template1 and the slots' roles again by itself.
  if [[ -n $testurl ]]; then
    docker compose -f "$STACK/compose.yaml" up -d --wait test-db ||
      die "the test Postgres did not become healthy: journalctl CONTAINER_NAME=polvo-test-db -n 50"
    log "  polvo-test-db active (test Postgres healthy on 127.0.0.1:$testport)"
    if [[ $testpg_changed -eq 1 ]] && systemctl is-active --quiet polvo-api.service; then
      warn "the test Postgres's port or password changed: restart polvo-api once polvo.env matches (POLVO_TEST_PG_URL)"
    fi
  elif docker ps -a --filter name=^polvo-test-db$ --format '{{.Names}}' | grep -q .; then
    warn "POLVO_TEST_PG_URL is empty but the container polvo-test-db exists; stop it with: sudo docker compose -f $STACK/compose.yaml stop test-db"
  fi
  systemctl start polvo-backup.timer
  log "  polvo-backup.timer active"

  if systemctl is-active --quiet polvo-api.service; then
    if [[ $units_changed -eq 1 || $added_group -eq 1 || $pg_changed -eq 1 ]]; then
      warn "polvo-api runs with the old unit, group list or database port; a restart applies it and ends active runs"
      if confirm "restart polvo-api now?"; then
        systemctl restart polvo-api.service
        wait_health 120 || die "polvo-api not healthy after restart: journalctl -u polvo-api -n 100"
        log "  polvo-api restarted and healthy"
      fi
    fi
  elif [[ -e $CURRENT ]]; then
    log "  polvo-api is stopped; start it with: sudo systemctl start polvo-api"
  else
    log "  next: build and start a release as $admin: $HERE/deploy.sh release <git-ref>"
  fi
  log "install done. Check isolation with: sudo $0 verify"
}

# ─────────────────────────────────────────────────────────────────────────────────────────
# release (admin user)
# ─────────────────────────────────────────────────────────────────────────────────────────
src_repo() {
  if [[ -n ${POLVO_SRC:-} ]]; then
    printf '%s' "$POLVO_SRC"
  else
    git -C "$HERE" rev-parse --show-toplevel 2>/dev/null ||
      die "run deploy.sh from your git clone of polvo-bot (or set POLVO_SRC=<clone>); /opt/polvo releases have no .git"
  fi
}

# Names of harness processes running right now (a restart ends them).
active_runs() {
  local u users=()
  while read -r u; do users+=("$u"); done < <(pool_users)
  [[ ${#users[@]} -gt 0 ]] || return 0
  local list
  list=$(
    IFS=,
    printf '%s' "${users[*]}"
  )
  pgrep -a -u "$list" 2>/dev/null || true
}

switch_current() {
  local target=$1
  as_root ln -sfn "$target" "$PREFIX/current.new"
  as_root mv -T "$PREFIX/current.new" "$CURRENT"
}

# Before anything changes: sudo must work without a prompt we cannot answer. With a terminal it
# asks once here (and caches); without one it needs SUDO_ASKPASS.
check_sudo() {
  if ! have_tty && [[ -z ${SUDO_ASKPASS:-} ]] && ! sudo -n true 2>/dev/null; then
    die "no terminal for the sudo password: set SUDO_ASKPASS to a helper that prints it (README.md, \"Running it unattended\")"
  fi
  as_root true || die "sudo failed; release needs sudo for 4 steps (README.md, step 6)"
}

# Node at `bin` must be NODE_MAJOR or newer. The unit runs /usr/bin/node; a release builds with the
# `node` on PATH.
check_node() {
  local bin=$1 major
  [[ -x $bin ]] || bin=$(command -v "$bin" 2>/dev/null) || true
  [[ -n $bin && -x $bin ]] || die "$1 missing: the unit runs /usr/bin/node (README.md, Node $NODE_MAJOR)"
  major=$("$bin" -p 'process.versions.node.split(".")[0]')
  [[ $major -ge $NODE_MAJOR ]] || die "Node $NODE_MAJOR or newer needed at $bin, found $major (README.md, Node $NODE_MAJOR)"
}

# pnpm: installed once by the operator, as root, at the version the repo's packageManager field
# pins (`sudo npm install -g pnpm@<version>`, README.md, Prerequisites). Node 26 ships no corepack,
# and nothing here downloads pnpm: the same global pnpm builds releases and runs the sandboxed
# checks of every slot user, who can run it and never write it.
PNPM=()
find_pnpm() {
  command -v pnpm >/dev/null 2>&1 ||
    die "pnpm is not installed: sudo npm install -g pnpm@<packageManager in package.json> (README.md, Prerequisites)"
  PNPM=(pnpm)
}

# The installed pnpm must be the one the release pins, or the build and the sandbox would run a
# different pnpm than CI (and pnpm 10 would fetch the pinned one into your HOME).
check_pnpm_pin() {
  local src=$1 sha=$2 pin have
  pin=$(git -C "$src" show "$sha:package.json" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const pm = String(JSON.parse(s).packageManager ?? "").split("+")[0];
      process.stdout.write(/^pnpm@\d/.test(pm) ? pm.slice(5) : "");
    });') || true
  [[ -n $pin ]] || die "the release's package.json pins no pnpm (packageManager)"
  have=$(cd / && npm_config_manage_package_manager_versions=false pnpm --version 2>/dev/null) || die "pnpm --version failed"
  [[ $have == "$pin" ]] ||
    die "pnpm $have is installed; this release pins pnpm $pin: sudo npm install -g pnpm@$pin (README.md, Prerequisites)"
}

check_installed_copies() {
  local dir=$1 u stale=0
  for u in "${UNITS[@]}"; do
    cmp -s "$dir/deploy/homelab/systemd/$u" "$UNIT_DIR/$u" 2>/dev/null || {
      warn "$UNIT_DIR/$u differs from this release"
      stale=1
    }
  done
  cmp -s "$dir/deploy/homelab/backup.sh" /usr/local/sbin/polvo-backup 2>/dev/null || {
    warn "/usr/local/sbin/polvo-backup differs from this release"
    stale=1
  }
  cmp -s "$dir/deploy/homelab/restore.sh" /usr/local/sbin/polvo-restore 2>/dev/null || {
    warn "/usr/local/sbin/polvo-restore differs from this release"
    stale=1
  }
  cmp -s "$dir/deploy/homelab/compose.yaml" "$STACK/compose.yaml" 2>/dev/null || {
    warn "$STACK/compose.yaml differs from this release"
    stale=1
  }
  [[ $stale -eq 0 ]] || warn "to apply them: sudo $dir/deploy/homelab/deploy.sh install"
}

restart_and_check() {
  log "restarting polvo-api (migrations run first)"
  as_root systemctl restart polvo-api.service
  if wait_health 300; then
    log "polvo-api is healthy"
    return 0
  fi
  return 1
}

cmd_release() {
  [[ $EUID -ne 0 ]] || die "run release as your admin user, not root: it builds code, which must not run as root"
  [[ $# -eq 1 ]] || die "usage: $ME release <git-ref>   (a tag, branch or commit)"
  local ref=$1
  for c in git tar node curl sudo pgrep; do need_cmd "$c"; done
  check_node /usr/bin/node
  check_node node
  find_pnpm
  [[ -d $RELEASES && -w $RELEASES ]] || die "$RELEASES missing or not writable by $(id -un): run sudo $HERE/deploy.sh install first"

  local src sha short dir prev
  src=$(src_repo)
  if [[ -n $(git -C "$src" remote) && ${POLVO_NO_FETCH:-0} != 1 ]]; then
    log "fetching tags and branches in $src"
    # No credential prompt: fail instead of waiting on a terminal that is not there.
    GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND=${GIT_SSH_COMMAND:-ssh -o BatchMode=yes} \
      git -C "$src" fetch --tags --quiet || die "git fetch failed (POLVO_NO_FETCH=1 to build from what is local)"
  fi
  sha=$(git -C "$src" rev-parse --verify --quiet "$ref^{commit}") || die "'$ref' is not a commit in $src"
  check_pnpm_pin "$src" "$sha"
  short=${sha:0:12}
  dir=$RELEASES/$short
  prev=$(readlink "$CURRENT" 2>/dev/null || true)

  cat <<EOF

release will:
  1. $([[ -f $dir/.polvo-release ]] && echo "reuse the build in $dir" || echo "export $ref ($short) to $dir, ${PNPM[*]} install --frozen-lockfile, ${PNPM[*]} build")
  2. dump the database first (sudo polvo-backup --db-only --label pre-$short)
  3. point $CURRENT at $dir (now: ${prev:-nothing})
  4. restart polvo-api: migrations run, then the app starts; active agent runs end
  5. wait for $HEALTH_URL, then offer to remove release folders beyond the newest $KEEP_RELEASES
EOF
  confirm "go ahead?" || die "cancelled; nothing was changed"
  check_sudo

  if [[ ! -f $dir/.polvo-release ]]; then
    local stage=$dir.partial
    rm -rf -- "${stage:?}"
    mkdir -p "$stage"
    log "exporting $short"
    git -C "$src" archive --format=tar "$sha" | tar -x -C "$stage"
    # CI=true: pnpm never asks (e.g. before removing a modules directory). stdin closed for the same.
    log "${PNPM[*]} install --frozen-lockfile"
    (cd "$stage" && CI=true "${PNPM[@]}" install --frozen-lockfile </dev/null)
    log "${PNPM[*]} build"
    # VITE_POLVO_BUILD: the web app's build id (version.json), which an open app compares with its
    # own to notice this release. The export has no .git to read it from.
    (cd "$stage" && CI=true VITE_POLVO_BUILD="$sha" "${PNPM[@]}" build </dev/null)
    printf '%s\n' "$sha" >"$stage/.polvo-release"
    # Readable and traversable by polvo, writable by nobody but you.
    chmod -R a+rX,go-w "$stage"
    mv -T "$stage" "$dir"
  fi
  [[ -f $dir/apps/api/dist/main.js ]] || die "$dir/apps/api/dist/main.js missing: this ref has no server entry (step 'assemble')"
  [[ -f $dir/apps/api/dist/ops/cli.js ]] || die "$dir/apps/api/dist/ops/cli.js missing: the build did not produce the migrate command"
  [[ -f $dir/apps/web/dist/index.html ]] || warn "$dir/apps/web/dist/index.html missing: the web app will not be served"
  check_installed_copies "$dir"

  local runs
  runs=$(active_runs)
  if [[ -n $runs ]]; then
    warn "agents are working right now; a restart ends these runs (their checkouts stay):"
    printf '%s\n' "$runs" >&2
    confirm "restart anyway?" || die "stopped before switching; $dir is built, run release again later"
  fi

  log "database dump before the switch"
  as_root /usr/local/sbin/polvo-backup --db-only --label "pre-$short"

  if [[ $prev != "$dir" ]]; then
    switch_current "$dir"
    [[ -z $prev ]] || printf '%s\n' "$prev" >"$RELEASES/.previous"
    log "current -> $dir"
  else
    log "current already is $dir"
  fi

  if ! restart_and_check; then
    warn "polvo-api did not become healthy. See: journalctl -u polvo-api -n 100"
    [[ -z $prev || $prev == "$dir" ]] || warn "to go back: $HERE/deploy.sh rollback (README.md, Rolling back: migrations may need the pre-$short dump)"
    exit 1
  fi
  prune_releases "$dir" "$prev"
  log "deployed $short${prev:+ (previous: $(basename "$prev"))}"
}

prune_releases() {
  local keep_a=$1 keep_b=${2:-} d
  local -a all old=()
  mapfile -t all < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d ! -name '*.partial' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
  local i=0
  for d in "${all[@]}"; do
    i=$((i + 1))
    [[ $d == "$keep_a" || $d == "$keep_b" ]] && continue
    ((i > KEEP_RELEASES)) && old+=("$d")
  done
  [[ ${#old[@]} -gt 0 ]] || return 0
  log "old release folders (code only, can be rebuilt): ${old[*]}"
  if confirm "remove them?"; then
    for d in "${old[@]}"; do rm -rf -- "${d:?}"; done
    log "removed ${#old[@]} old release(s)"
  fi
}

# ─────────────────────────────────────────────────────────────────────────────────────────
# rollback (admin user)
# ─────────────────────────────────────────────────────────────────────────────────────────
cmd_rollback() {
  [[ $EUID -ne 0 ]] || die "run rollback as your admin user, not root"
  need_cmd sudo
  [[ -f $RELEASES/.previous ]] || die "no previous release recorded in $RELEASES/.previous"
  local prev cur
  prev=$(cat "$RELEASES/.previous")
  cur=$(readlink "$CURRENT" 2>/dev/null || true)
  [[ -d $prev && -f $prev/.polvo-release ]] || die "previous release $prev is gone; deploy it again with: $HERE/deploy.sh release <ref>"
  [[ $prev != "$cur" ]] || die "current already is $prev"

  cat <<EOF

rollback will:
  1. point $CURRENT at $prev (now: ${cur:-nothing})
  2. restart polvo-api; active agent runs end

Database migrations are not undone. If the release you leave ran a migration, the old code may
fail against the newer schema. Then restore the dump taken before that release
(sudo ls /var/backups/polvo/db/manual/, then README.md "Restore").
EOF
  confirm "roll back?" || die "cancelled; nothing was changed"
  check_sudo
  switch_current "$prev"
  [[ -z $cur ]] || printf '%s\n' "$cur" >"$RELEASES/.previous"
  restart_and_check || die "polvo-api did not become healthy after rollback: journalctl -u polvo-api -n 100"
  log "rolled back to $(basename "$prev")"
}

# ─────────────────────────────────────────────────────────────────────────────────────────
# status (anyone)
# ─────────────────────────────────────────────────────────────────────────────────────────
cmd_status() {
  local cur prev u code
  cur=$(readlink "$CURRENT" 2>/dev/null || echo none)
  prev=$(cat "$RELEASES/.previous" 2>/dev/null || echo none)
  printf 'current:  %s\nprevious: %s\n' "$cur" "$prev"
  [[ -f $cur/.polvo-release ]] && printf 'commit:   %s\n' "$(cat "$cur/.polvo-release")"
  for u in "${UNITS[@]}"; do printf '%-24s %s\n' "$u" "$(systemctl is-active "$u" 2>/dev/null || true)"; done
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$HEALTH_URL" || true)
  printf 'health:   %s\n' "${code:-no answer}"
}

# ─────────────────────────────────────────────────────────────────────────────────────────
# verify (root, read-only)
# ─────────────────────────────────────────────────────────────────────────────────────────
FAILS=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() {
  printf 'FAIL  %s\n' "$*"
  FAILS=$((FAILS + 1))
}
note() { printf 'NOTE  %s\n' "$*"; }

# Runs a command as pool user $1 exactly the way the kernel starts a harness.
as_pool() {
  local uid=$1
  shift
  /usr/bin/setpriv --reuid="$uid" --regid="$uid" --clear-groups \
    --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs -- "$@"
}

cmd_verify() {
  [[ $EUID -eq 0 ]] || die "verify needs root: sudo $0 verify"
  local first_user uid caps line
  first_user=$(pool_users | head -n 1)
  [[ -n $first_user ]] || die "no polvo-agent-NN users: run install first"
  uid=$(id -u "$first_user")

  # Firewall table.
  if nft list table inet polvo >/dev/null 2>&1; then pass "nftables table inet polvo is loaded"; else fail "nftables table inet polvo is NOT loaded"; fi

  # polvo's TMPDIR (review N7): systemd's RuntimeDirectory, tmpfs, polvo 0700; never the data folder.
  if systemctl is-active --quiet polvo-api; then
    if [[ $(stat -c %U:%a /run/polvo 2>/dev/null) == polvo:700 && $(findmnt -no FSTYPE -T /run/polvo 2>/dev/null) == tmpfs ]]; then
      pass "polvo's TMPDIR /run/polvo is a tmpfs folder, polvo 0700"
    else fail "/run/polvo is not polvo's 0700 tmpfs folder: is polvo-api.service the one install writes?"; fi
  else note "polvo-api is not running: its TMPDIR /run/polvo was not checked"; fi
  if [[ -e $DATA/tmp ]]; then fail "$DATA/tmp still exists (an older TMPDIR, may hold keys): rerun install"; else pass "no TMPDIR left in the data folder"; fi

  # The exact privilege drop of architecture 14.2, started the way polvo-api starts it: as polvo,
  # with the unit's ambient capabilities and no_new_privs.
  if caps=$(systemd-run --quiet --wait --pipe --collect --uid=polvo --gid=polvo \
    -p NoNewPrivileges=yes \
    -p "AmbientCapabilities=CAP_SETUID CAP_SETGID CAP_SETPCAP CAP_KILL CAP_CHOWN" \
    -p "CapabilityBoundingSet=CAP_SETUID CAP_SETGID CAP_SETPCAP CAP_KILL CAP_CHOWN" \
    /usr/bin/setpriv --reuid="$uid" --regid="$uid" --clear-groups \
    --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs -- \
    /bin/sh -c 'id -u; grep "^Cap" /proc/self/status' 2>&1); then
    if [[ $(head -n 1 <<<"$caps") == "$uid" ]]; then pass "polvo can start a child as $first_user (uid $uid)"; else fail "child runs as uid $(head -n 1 <<<"$caps"), expected $uid"; fi
    local bad=0
    while read -r line; do
      [[ $line =~ ^Cap(Inh|Prm|Eff|Bnd|Amb):[[:space:]]+0+$ ]] || bad=1
    done < <(grep '^Cap' <<<"$caps")
    if [[ $bad -eq 0 ]]; then pass "the child holds no capability (CapInh/Prm/Eff/Bnd/Amb all 0)"; else
      fail "the child still holds capabilities:"
      grep '^Cap' <<<"$caps"
    fi
  else
    fail "polvo could not start a child as $first_user: $caps"
  fi

  # Egress: the pool user reaches the two proxies and nothing else.
  # By address, so the check tests the filter and not only DNS (which is blocked too).
  if as_pool "$uid" curl -sS --max-time 5 -o /dev/null http://1.1.1.1/ 2>/dev/null; then
    fail "$first_user reached http://1.1.1.1 directly"
  else pass "$first_user cannot reach the internet directly"; fi
  if as_pool "$uid" curl -sS --max-time 3 -o /dev/null "$HEALTH_URL" 2>/dev/null; then
    fail "$first_user reached the API on 127.0.0.1:4420"
  else pass "$first_user cannot reach the API port"; fi
  local pgport
  pgport=$(pg_port)
  if as_pool "$uid" bash -c "exec 3<>/dev/tcp/127.0.0.1/$pgport" 2>/dev/null; then
    fail "$first_user reached Postgres on 127.0.0.1:$pgport"
  else pass "$first_user cannot reach Postgres (127.0.0.1:$pgport)"; fi

  # The test Postgres and the run slots' ports (design 10.3, C12).
  local testport maxruns run_last listening
  testport=$(env_get POLVO_TEST_PG_PORT)
  testport=${testport:-5442}
  if [[ -n $(env_get POLVO_TEST_PG_URL) ]]; then
    if as_pool "$uid" bash -c "exec 3<>/dev/tcp/127.0.0.1/$testport" 2>/dev/null; then
      pass "$first_user reaches the test Postgres (127.0.0.1:$testport)"
    else fail "$first_user cannot reach the test Postgres on 127.0.0.1:$testport (container polvo-test-db running? rerun install)"; fi
  else
    note "POLVO_TEST_PG_URL is empty: the test Postgres check was skipped"
  fi
  maxruns=$(env_get POLVO_MAX_RUNS)
  [[ $maxruns =~ ^[0-9]+$ ]] || maxruns=4
  run_last=$((20000 + 100 * maxruns - 1))
  local chain
  chain=$(nft list chain inet polvo harness_out 2>/dev/null || true)
  if grep -q "ip daddr 127.0.0.1 tcp dport 20000-$run_last accept" <<<"$chain"; then
    pass "the run slots' rule opens loopback 20000-$run_last to the pool (POLVO_MAX_RUNS=$maxruns)"
  else fail "the loaded table has no rule for loopback 20000-$run_last: rerun install after changing POLVO_MAX_RUNS"; fi
  # The rule must expose nothing that is already there: no listener in the range. A run's own
  # test server may legitimately listen there while it runs.
  listening=$(ss -H -tln | awk -v last="$run_last" '{ n = split($4, a, ":"); p = a[n] + 0; if (p >= 20000 && p <= last) print "      " $4 }')
  if [[ -z $listening ]]; then pass "nothing listens on a port of the run slots' range (20000-$run_last)"; else
    fail "something listens in the run slots' range 20000-$run_last (fine only if a run's own test server is up right now):"
    printf '%s\n' "$listening"
  fi

  # A pool user's own test server and client (review M1, M2): one process listens on 127.0.0.1
  # and connects to itself, so the server's replies go to the client's ephemeral port. Without
  # the reply rule the SYN-ACK is rejected; without the ephemeral rule a port-0 server is.
  local eph_first eph_last rt_js
  read -r eph_first eph_last </proc/sys/net/ipv4/ip_local_port_range
  if grep -q 'oifname "lo" ct direction reply accept' <<<"$chain"; then
    pass "loopback replies to a pool user's own connections pass (ct direction reply)"
  else fail "the loaded table has no loopback reply rule: rerun install"; fi
  if grep -q "ip daddr 127.0.0.1 tcp dport $eph_first-$eph_last accept" <<<"$chain"; then
    pass "the ephemeral rule opens loopback $eph_first-$eph_last to the pool (ip_local_port_range)"
  else fail "the loaded table has no rule for loopback $eph_first-$eph_last (ip_local_port_range changed? rerun install)"; fi
  # The port rules name 127.0.0.1 only, not the rest of 127.0.0.0/8 (foundation review B1:
  # Docker's resolver listens on 127.0.0.11). The firewall's answer is "No route to host"; without
  # it nothing listens there and the answer would be "Connection refused".
  # Captured first: under pipefail a `| grep -q` takes the failed connect's exit 1 and never passes.
  local refused
  refused=$(as_pool "$uid" bash -c "exec 3<>/dev/tcp/127.0.0.2/$eph_last" 2>&1 || true)
  if grep -q 'No route to host' <<<"$refused"; then
    pass "$first_user is refused 127.0.0.2:$eph_last (the port rules name 127.0.0.1 only)"
  else fail "$first_user was not refused by the firewall on 127.0.0.2:$eph_last: the table predates the 127.0.0.1-only rules (rerun install)"; fi
  rt_js='const net = require("net");
const srv = net.createServer((s) => s.end("ok"));
srv.on("error", (e) => { console.error(e.message); process.exit(2); });
srv.listen(Number(process.argv[1]), "127.0.0.1", () => {
  const c = net.connect(srv.address().port, "127.0.0.1");
  let got = "";
  c.on("data", (d) => (got += d));
  c.on("end", () => process.exit(got === "ok" ? 0 : 1));
  c.on("error", (e) => { console.error(e.message); process.exit(1); });
});
setTimeout(() => { console.error("timed out"); process.exit(1); }, 5000);'
  if ss -H -tln "sport = :$run_last" | grep -q .; then
    note "port $run_last is in use: the same-user round trip on a slot port was skipped"
  elif (cd / && as_pool "$uid" node -e "$rt_js" "$run_last") 2>/dev/null; then
    pass "$first_user reaches its own test server on a slot port (127.0.0.1:$run_last, round trip)"
  else fail "$first_user cannot reach its own test server on 127.0.0.1:$run_last (the reply rule is missing or wrong)"; fi
  if (cd / && as_pool "$uid" node -e "$rt_js" 0) 2>/dev/null; then
    pass "$first_user reaches its own test server on port 0 (an ephemeral port, round trip)"
  else fail "$first_user cannot reach its own test server on port 0 (the ephemeral rule is missing or wrong)"; fi
  # What the ephemeral rule exposes: loopback listeners in that range that are not a pool user's.
  local pool_uids exposed
  pool_uids=$(pool_users | xargs -r -n 1 id -u | tr '\n' ' ')
  exposed=$(ss -H -tlnep | awk -v lo="$eph_first" -v hi="$eph_last" -v pool="$pool_uids" '
    BEGIN { n = split(pool, u, " "); for (i = 1; i <= n; i++) P[u[i]] = 1 }
    {
      k = split($4, a, ":"); port = a[k] + 0; host = substr($4, 1, length($4) - length(a[k]) - 1)
      if (port < lo || port > hi) next
      if (host !~ /^(127\.|\[::1\]|0\.0\.0\.0|\[::\]|\*|\[::ffff:127\.)/) next
      uid = 0; proc = ""
      for (i = 6; i <= NF; i++) { if ($i ~ /^uid:/) uid = substr($i, 5) + 0; if ($i ~ /^users:/) proc = $i }
      if (uid in P) next
      print "      " $4 " uid " uid " " proc
    }')
  if [[ -z $exposed ]]; then pass "no other user listens on loopback in the ephemeral range ($eph_first-$eph_last)"; else
    warn "these loopback listeners in $eph_first-$eph_last are reachable by every pool user (docs/security.md, Orchestration: accepted risks):"
    printf '%s\n' "$exposed"
  fi
  if systemctl is-active --quiet polvo-api; then
    if as_pool "$uid" bash -c 'exec 3<>/dev/tcp/127.0.0.1/4421' 2>/dev/null; then pass "$first_user reaches the MCP proxy (4421)"; else fail "$first_user cannot reach the MCP proxy on 127.0.0.1:4421"; fi
    if as_pool "$uid" bash -c 'exec 3<>/dev/tcp/127.0.0.1/4422' 2>/dev/null; then pass "$first_user reaches the egress proxy (4422)"; else fail "$first_user cannot reach the egress proxy on 127.0.0.1:4422"; fi
    if [[ $(env_get POLVO_MODEL_PROXY | tr '[:upper:]' '[:lower:]') == off ]]; then
      note "POLVO_MODEL_PROXY=off: the model proxy check (4423) was skipped"
    elif as_pool "$uid" bash -c 'exec 3<>/dev/tcp/127.0.0.1/4423' 2>/dev/null; then pass "$first_user reaches the model proxy (4423)"; else fail "$first_user cannot reach the model proxy on 127.0.0.1:4423"; fi
  else
    note "polvo-api is not running: the proxy checks (4421, 4422, 4423) were skipped"
  fi

  # Sandbox slots (POLVO_UNTRUSTED_POOL): no internet, no Postgres, no MCP or model proxy.
  local slot_user suid
  slot_user=$(untrusted_users | head -n 1)
  if [[ -n $slot_user ]]; then
    suid=$(id -u "$slot_user")
    if as_pool "$suid" curl -sS --max-time 5 -o /dev/null http://1.1.1.1/ 2>/dev/null; then fail "$slot_user reached http://1.1.1.1 directly"; else pass "$slot_user cannot reach the internet directly"; fi
    if as_pool "$suid" bash -c "exec 3<>/dev/tcp/127.0.0.1/$pgport" 2>/dev/null; then fail "$slot_user reached Postgres"; else pass "$slot_user cannot reach Postgres"; fi
    if as_pool "$suid" bash -c "exec 3<>/dev/tcp/127.0.0.1/$testport" 2>/dev/null; then fail "$slot_user reached the test Postgres ($testport)"; else pass "$slot_user cannot reach the test Postgres"; fi
    if as_pool "$suid" bash -c 'exec 3<>/dev/tcp/127.0.0.1/4421' 2>/dev/null; then fail "$slot_user reached the MCP proxy (4421)"; else pass "$slot_user cannot reach the MCP proxy"; fi
    if as_pool "$suid" bash -c 'exec 3<>/dev/tcp/127.0.0.1/4423' 2>/dev/null; then fail "$slot_user reached the model proxy (4423)"; else pass "$slot_user cannot reach the model proxy"; fi

    # Its own folders, and nothing of a space's (review R-01, R-04).
    local sdir="$DATA/untrusted/slot-$suid" sd
    if as_pool "$suid" test -x "$sdir"; then pass "$slot_user can enter $sdir"; else fail "$slot_user cannot enter $sdir (rerun install)"; fi
    for sd in home work; do
      if [[ ! -e $sdir/$sd ]]; then
        note "$sdir/$sd does not exist yet (the engine makes it at the first sandboxed check)"
      elif as_pool "$suid" test -w "$sdir/$sd"; then pass "$slot_user can write its $sd/"; else fail "$slot_user cannot write $sdir/$sd (owner $(stat -c %U "$sdir/$sd"))"; fi
    done
    if as_pool "$suid" ls "$DATA/checkouts" >/dev/null 2>&1; then fail "$slot_user can list $DATA/checkouts"; else pass "$slot_user cannot list the checkouts"; fi
    # pnpm as the sandbox finds it (R-04): a global one runs. The engine's shim, last on the
    # PATH, only says that pnpm is missing and exits 127, so this runs pnpm rather than look for it.
    local spnpm
    # From /: pnpm reads the working directory, and a slot user cannot enter the admin's clone.
    if spnpm=$(cd / && as_pool "$suid" env -i PATH="/usr/local/bin:/usr/bin:/bin:$DATA/untrusted/bin" HOME=/nonexistent CI=1 \
      npm_config_manage_package_manager_versions=false pnpm --version 2>/dev/null); then
      pass "pnpm $spnpm runs on the sandbox PATH for $slot_user"
    else fail "no pnpm on the sandbox PATH: sudo npm install -g pnpm@<packageManager in package.json> (README.md, Sandboxed checks)"; fi
    if [[ -x /usr/bin/prlimit ]]; then pass "/usr/bin/prlimit exists (sandbox limits)"; else fail "/usr/bin/prlimit is missing (util-linux)"; fi
    # Nothing of a finished batch lives on (R-08). A fix running right now shows up here too.
    local left=0 su
    while read -r su; do
      if pgrep -u "$su" >/dev/null 2>&1; then
        left=1
        fail "$su has processes left (pgrep -u $su), unless a fix is running right now"
      fi
    done < <(untrusted_users)
    ((left)) || pass "no sandbox slot user has a process left"
  elif [[ -n $(env_get POLVO_UNTRUSTED_POOL) ]]; then
    fail "POLVO_UNTRUSTED_POOL is set but no polvo-untrusted-NN user exists (rerun install)"
  fi

  # An untrusted run's HOME (GitHub review), made exactly the way the engine makes it: the pool
  # user must reach and write it (review R-02). The probe folder is removed again.
  local probe pgid
  pgid=$(id -g "$first_user")
  probe="$DATA/untrusted/verify-probe-$$"
  rm -rf -- "$probe"
  if install -d -o polvo -g "$pgid" -m 0710 "$probe" && install -d -o polvo -g "$pgid" -m 2770 "$probe/home"; then
    if as_pool "$uid" sh -c 'test -w "$1" && : >"$1/.claude.json"' sh "$probe/home" 2>/dev/null; then
      pass "$first_user can write an untrusted run's HOME (untrusted/<run>/home)"
    else fail "$first_user cannot write an untrusted run's HOME: $DATA/untrusted must be 0711 (rerun install)"; fi
  else fail "could not make a probe HOME under $DATA/untrusted"; fi
  rm -rf -- "$probe"

  # Files the pool user must not read.
  if as_pool "$uid" cat "$ENV_FILE" >/dev/null 2>&1; then fail "$first_user can read $ENV_FILE"; else pass "$first_user cannot read $ENV_FILE"; fi
  if as_pool "$uid" ls "$DATA" >/dev/null 2>&1; then fail "$first_user can list $DATA"; else pass "$first_user cannot list $DATA"; fi

  # Group membership and kernel setting.
  local missing=0 u
  while read -r u; do id -nG polvo | tr ' ' '\n' | grep -qx "$u" || missing=1; done < <(pool_users)
  if [[ $missing -eq 0 ]]; then pass "polvo is in every polvo-agent-NN group"; else fail "polvo is missing from some polvo-agent-NN group (rerun install)"; fi
  if [[ $(sysctl -n fs.protected_hardlinks) == 1 ]]; then pass "fs.protected_hardlinks=1"; else fail "fs.protected_hardlinks is not 1"; fi

  # Listeners: everything should be loopback; tailscaled and sshd are yours to judge.
  echo
  note "TCP listeners not on loopback (expect only sshd, tailscaled and what you run yourself):"
  ss -H -tlnp | awk '$4 !~ /^(127\.|\[::1\]|::1)/ { print "      " $4 "  " $6 }' || true
  local ports_re
  ports_re=$(
    IFS='|'
    printf ':(%s)$' "${APP_PORTS[*]}|$pgport|$testport"
  )
  note "polvo's own ports (${APP_PORTS[*]} $pgport $testport) must all be on 127.0.0.1:"
  ss -H -tlnp | awk -v re="$ports_re" '$4 ~ re { print "      " $4 }' || true
  if ss -H -tln | awk -v re="$ports_re" '$4 ~ re && $4 !~ /^127\.0\.0\.1:/ { bad=1 } END { exit bad ? 0 : 1 }'; then
    fail "one of polvo's ports listens beyond 127.0.0.1"
  else pass "polvo's ports listen on 127.0.0.1 only"; fi

  echo
  if [[ $FAILS -eq 0 ]]; then log "all checks passed"; else die "$FAILS check(s) failed"; fi
}

# ─────────────────────────────────────────────────────────────────────────────────────────
cmd=${1:-}
[[ $# -gt 0 ]] && shift
args=()
for a in "$@"; do
  if [[ $a == --yes ]]; then ASSUME_YES=1; else args+=("$a"); fi
done
set -- "${args[@]+"${args[@]}"}"

case $cmd in
  install) cmd_install "$@" ;;
  release) cmd_release "$@" ;;
  rollback) cmd_rollback "$@" ;;
  status) cmd_status "$@" ;;
  verify) cmd_verify "$@" ;;
  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
