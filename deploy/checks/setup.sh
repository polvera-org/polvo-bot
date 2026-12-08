#!/usr/bin/env bash
# One-time setup of a check host for polvo-checks (the launcher next to this file). Run it as
# root from a checkout you trust, after reading both files: it is the one time repository code
# runs as root for the checks. Running it again updates the launcher, the settings and Node (when
# it changed), adds clones for new slots, and leaves the mirror, the clones and the runs alone:
# safe while a check runs.
#
#   sudo deploy/checks/setup.sh --fetch-user nicolas [--node /opt/polvo/work/node]
#                               [--origin git@github.com:polvera-org/polvo-bot.git] [--uid 63999]
#   sudo deploy/checks/setup.sh --push-user ubuntu --node /opt/polvo/node-src/node \
#                               --slots 3 --limit 100% --reserve-mb 3072 --tmpfs-mb 16384
#
#   --fetch-user   who refreshes the mirror from origin at each start: a user with read access to
#                  the repository (an ssh key or a credential helper)
#   --push-user    instead of --fetch-user, on a host that must hold no credential: the mirror is
#                  this user's and nothing on the host fetches; the code arrives by `git push` over
#                  ssh, as this user, into /opt/polvo/checks/mirror.git (scripts/checks-remote.mjs
#                  does it from a laptop)
#   --node         a Node install (bin/node, bin/pnpm) to copy, root-owned, to /opt/polvo/checks/node
#   --origin       the repository the mirror fetches (default: the URL above; --fetch-user only)
#   --uid          polvo-checks' uid and gid (default 63999): one no container on the host uses
#   --slots N      runs at once (default 1): each slot has its own clone, temp folder, lock and
#                  Postgres; a run waits for a free slot
#   --limit P      the default --limit of a run here (default 90%)
#   --reserve-mb M memory a run never takes, whatever the limit (default 1024): ssh, Docker, the
#                  app on a shared host
#   --tmpfs-mb M   put the runs' temp files (SQLite test databases, temp folders) on a tmpfs of M MB,
#                  and each run's Postgres data on a tmpfs too (for a host with slow disks)
#   The settings go to /etc/polvo-checks.conf, which only root writes and the launcher reads.
#
# It makes:
#   - the system user polvo-checks, uid 63999 (its own group only: never docker, sudo or adm), HOME
#     /opt/polvo/checks/home, no login shell;
#   - /opt/polvo/checks (root 0755) with node/ (root), mirror.git/ (the fetch or push user's bare
#     mirror: branches, and refs/polvo-checks/* the laptop pushes), repo/ and repo-<n>/ for slots
#     2 and up (polvo-checks' clones of the mirror), out/, tmp/ and home/ (polvo-checks), run/
#     (root: the launcher's Postgres request FIFOs and answers);
#   - /usr/local/sbin/polvo-checks (root 0755), a copy of the launcher; /etc/polvo-checks.conf;
#     /opt/polvo/checks.lock (slot 1) and /opt/polvo/checks.lock.<n> (slot n);
#   - with --tmpfs-mb, the mount unit opt-polvo-checks-tmp.mount (tmpfs on /opt/polvo/checks/tmp).
# Until the default branch has scripts/checks.mjs, check a branch that has it out once:
#   sudo -u polvo-checks git -C /opt/polvo/checks/repo checkout --detach origin/<branch>
# Remove: systemctl disable --now opt-polvo-checks-tmp.mount; rm -rf /opt/polvo/checks
# /usr/local/sbin/polvo-checks /etc/polvo-checks.conf /opt/polvo/checks.lock*
# /etc/systemd/system/opt-polvo-checks-tmp.mount; userdel polvo-checks.
set -euo pipefail

BASE=/opt/polvo/checks
CHECKS_USER=polvo-checks
CHECKS_UID=63999
HERE=$(cd "$(dirname "$0")" && pwd)
fetch_user=""
push_user=""
node=/opt/polvo/work/node
origin=git@github.com:polvera-org/polvo-bot.git
slots=1
limit=90%
reserve_mb=1024
tmpfs_mb=""

die() {
  echo "setup: $*" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case $1 in
    --fetch-user) fetch_user=${2:?}; shift 2 ;;
    --push-user) push_user=${2:?}; shift 2 ;;
    --node) node=${2:?}; shift 2 ;;
    --origin) origin=${2:?}; shift 2 ;;
    --uid) CHECKS_UID=${2:?}; shift 2 ;;
    --slots) slots=${2:?}; shift 2 ;;
    --limit) limit=${2:?}; shift 2 ;;
    --reserve-mb) reserve_mb=${2:?}; shift 2 ;;
    --tmpfs-mb) tmpfs_mb=${2:?}; shift 2 ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
[ "$(id -u)" = 0 ] || die "run it as root"
[ -z "$fetch_user" ] || [ -z "$push_user" ] || die "--fetch-user or --push-user, not both"
mirror_user=${fetch_user:-$push_user}
[ -n "$mirror_user" ] || die "--fetch-user or --push-user is required"
[[ $mirror_user =~ ^[a-z_][a-z0-9_-]*$ ]] && id "$mirror_user" >/dev/null 2>&1 || die "no user $mirror_user"
[[ $slots =~ ^[1-9]$ ]] || die "--slots $slots: 1 to 9"
[[ $limit =~ ^(100|[1-9][0-9]?)%$ ]] || die "--limit $limit: a share like 90% (1% to 100%)"
[[ $reserve_mb =~ ^[1-9][0-9]*$ ]] || die "--reserve-mb $reserve_mb: a whole number of MB"
[ -z "$tmpfs_mb" ] || [[ $tmpfs_mb =~ ^[1-9][0-9]*$ ]] || die "--tmpfs-mb $tmpfs_mb: a whole number of MB"
[ -x "$node/bin/node" ] && [ -e "$node/bin/pnpm" ] || die "$node has no bin/node and bin/pnpm"
for tool in setpriv systemd-run flock docker git; do
  command -v "$tool" >/dev/null || die "$tool is not installed"
done

as() {
  local user=$1
  shift
  setpriv --reuid="$user" --regid="$(id -g "$user")" --init-groups -- /usr/bin/env -i \
    HOME="$(getent passwd "$user" | cut -d: -f6)" PATH=/usr/local/bin:/usr/bin:/bin "$@"
}

# The user: its own group only, and a uid no container here runs as. A host user sharing a
# container's uid can signal its processes and read their /proc/<pid>/environ (the postgres
# images run as 999, the next free system uid; polvo's image uses 60998-62063).
if ! id "$CHECKS_USER" >/dev/null 2>&1; then
  getent passwd "$CHECKS_UID" >/dev/null && die "uid $CHECKS_UID is taken: pass --uid"
  getent group "$CHECKS_UID" >/dev/null && die "gid $CHECKS_UID is taken: pass --uid"
  [ -z "$(ps -eo uid= | awk -v u="$CHECKS_UID" '$1 == u')" ] || die "uid $CHECKS_UID runs processes: pass --uid"
  groupadd --gid "$CHECKS_UID" "$CHECKS_USER"
  useradd --system --uid "$CHECKS_UID" --gid "$CHECKS_UID" --home-dir "$BASE/home" \
    --no-create-home --shell /usr/sbin/nologin "$CHECKS_USER"
fi
groups=$(id -nG "$CHECKS_USER")
[ "$groups" = "$CHECKS_USER" ] || die "$CHECKS_USER is in more than its own group: $groups"

# The layout: root owns BASE, so nothing in it can be swapped for a link by another user.
install -d -o root -g root -m 0755 /opt/polvo "$BASE"
for d in home tmp; do install -d -o "$CHECKS_USER" -g "$CHECKS_USER" -m 0700 "$BASE/$d"; done
install -d -o "$CHECKS_USER" -g "$CHECKS_USER" -m 0755 "$BASE/out"
install -d -o root -g root -m 0755 "$BASE/run"

# The runs' temp files on a tmpfs: the checks user's, 0700, emptied by a reboot (nothing there
# outlives a run). A changed size applies at the next mount (a reboot), never under a running check.
unit=/etc/systemd/system/opt-polvo-checks-tmp.mount
if [ -n "$tmpfs_mb" ]; then
  cat >"$unit.new" <<UNIT
[Unit]
Description=polvo-checks: the runs' temp files (deploy/checks/setup.sh)

[Mount]
What=tmpfs
Where=$BASE/tmp
Type=tmpfs
Options=size=${tmpfs_mb}m,mode=0700,uid=$(id -u "$CHECKS_USER"),gid=$(id -g "$CHECKS_USER"),nosuid,nodev

[Install]
WantedBy=local-fs.target
UNIT
  if cmp -s "$unit.new" "$unit"; then
    rm -f "$unit.new"
  else
    mv "$unit.new" "$unit"
    systemctl daemon-reload
  fi
  systemctl enable opt-polvo-checks-tmp.mount
  findmnt -n "$BASE/tmp" >/dev/null || systemctl start opt-polvo-checks-tmp.mount
fi

# Node, root-owned: the checks user runs it and cannot change it. Left alone when it is the same
# (no -r diff), so running setup again during a check does not pull Node from under it.
if diff -rq --no-dereference "$node" "$BASE/node" >/dev/null 2>&1; then
  echo "node: unchanged"
else
  rm -rf "$BASE/node.new"
  cp -a "$node" "$BASE/node.new"
  chown -R root:root "$BASE/node.new"
  chmod -R go-w "$BASE/node.new"
  rm -rf "$BASE/node"
  mv "$BASE/node.new" "$BASE/node"
fi

# The mirror: the fetch user's (branches, from origin), or the push user's (what is pushed to it).
if [ ! -d "$BASE/mirror.git" ]; then
  install -d -o "$mirror_user" -g "$(id -g "$mirror_user")" -m 0755 "$BASE/mirror.git"
  as "$mirror_user" git init --quiet --bare "$BASE/mirror.git"
  if [ -n "$fetch_user" ]; then
    as "$fetch_user" git --git-dir="$BASE/mirror.git" remote add origin "$origin"
    as "$fetch_user" git --git-dir="$BASE/mirror.git" config remote.origin.fetch '+refs/heads/*:refs/heads/*'
  fi
fi
[ "$(stat -c %U "$BASE/mirror.git")" = "$mirror_user" ] || die "$BASE/mirror.git is not $mirror_user's"
if [ -n "$fetch_user" ]; then
  as "$fetch_user" git --git-dir="$BASE/mirror.git" fetch --quiet --prune origin
  # >>> mirror HEAD
  # The mirror's HEAD follows origin's default branch, the current version branch (it moves with
  # every release), so a clone of the mirror checks that out. Kept when origin cannot say.
  head=$(as "$fetch_user" timeout 60 git --git-dir="$BASE/mirror.git" \
    ls-remote --symref origin HEAD 2>/dev/null | awk '$1 == "ref:" && $3 == "HEAD" { print $2; exit }') ||
    head=""
  if [[ $head =~ ^refs/heads/[A-Za-z0-9._/-]+$ ]]; then
    as "$fetch_user" git --git-dir="$BASE/mirror.git" symbolic-ref HEAD "$head"
  else
    echo "warning: origin's default branch is unknown: the mirror's HEAD is kept"
  fi
  # <<< mirror HEAD
fi

# The clones, one per slot: the checks user's, from the mirror (another user's repository:
# safe.directory). Each also fetches refs/polvo-checks/*, the commits a laptop pushes to check
# (outside refs/heads, so the fetch user's --prune never removes them).
if ! as "$CHECKS_USER" git config --global --get-all safe.directory | grep -qx "$BASE/mirror.git"; then
  as "$CHECKS_USER" git config --global --add safe.directory "$BASE/mirror.git"
fi
pushed='+refs/polvo-checks/*:refs/remotes/origin/polvo-checks/*'
for n in $(seq "$slots"); do
  repo=$BASE/repo
  lock=/opt/polvo/checks.lock
  if [ "$n" != 1 ]; then
    repo=$BASE/repo-$n
    lock=$lock.$n
  fi
  if [ ! -d "$repo" ]; then
    install -d -o "$CHECKS_USER" -g "$CHECKS_USER" -m 0755 "$repo"
    as "$CHECKS_USER" git -C "$repo" init --quiet
    as "$CHECKS_USER" git -C "$repo" remote add origin "$BASE/mirror.git"
  fi
  if ! as "$CHECKS_USER" git -C "$repo" config --get-all remote.origin.fetch | grep -qxF "$pushed"; then
    as "$CHECKS_USER" git -C "$repo" config --add remote.origin.fetch "$pushed"
  fi
  touch "$lock"
  chown root:root "$lock"
  chmod 0644 "$lock"
done

install -o root -g root -m 0755 "$HERE/polvo-checks" /usr/local/sbin/polvo-checks
{
  if [ -n "$fetch_user" ]; then echo "FETCH_USER=$fetch_user"; else echo "PUSH_USER=$push_user"; fi
  echo "SLOTS=$slots"
  echo "LIMIT=$limit"
  echo "RESERVE_MB=$reserve_mb"
  [ -z "$tmpfs_mb" ] || echo "PG_TMPFS=1"
} >/etc/polvo-checks.conf.new
chmod 0644 /etc/polvo-checks.conf.new
mv /etc/polvo-checks.conf.new /etc/polvo-checks.conf

echo "polvo-checks is set up: $(id "$CHECKS_USER")"
sed 's/^/  /' /etc/polvo-checks.conf
echo "  run:  polvo-checks --ref origin/<branch> --detach"
