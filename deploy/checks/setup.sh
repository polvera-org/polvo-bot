#!/usr/bin/env bash
# One-time setup of the check host for polvo-checks (the launcher next to this file). Run it as
# root from a checkout you trust, after reading both files: it is the one time repository code
# runs as root for the checks. Running it again updates the launcher and Node (when it changed),
# and leaves the mirror, the clone and the runs alone: safe while a check runs.
#
#   sudo deploy/checks/setup.sh --fetch-user nicolas [--node /opt/polvo/work/node]
#                               [--origin git@github.com:polvera-org/polvo-bot.git] [--uid 63999]
#
#   --fetch-user   who refreshes the mirror from origin: a user with read access to the repository
#                  (an ssh key or a credential helper). Written to /etc/polvo-checks.conf.
#   --node         a Node install (bin/node, bin/pnpm) to copy, root-owned, to /opt/polvo/checks/node
#   --origin       the repository the mirror fetches (default: the URL above)
#   --uid          polvo-checks' uid and gid (default 63999): one no container on the host uses
#
# It makes:
#   - the system user polvo-checks, uid 63999 (its own group only: never docker, sudo or adm), HOME
#     /opt/polvo/checks/home, no login shell;
#   - /opt/polvo/checks (root 0755) with node/ (root), mirror.git/ (the fetch user's bare mirror,
#     branches only), repo/ (polvo-checks' clone of the mirror), out/, tmp/ and home/
#     (polvo-checks), run/ (root: the launcher's Postgres request FIFO and answer);
#   - /usr/local/sbin/polvo-checks (root 0755), a copy of the launcher; /etc/polvo-checks.conf;
#     /opt/polvo/checks.lock.
# Until dev has scripts/checks.mjs, check a branch that has it out once:
#   sudo -u polvo-checks git -C /opt/polvo/checks/repo checkout --detach origin/<branch>
# Remove: rm -rf /opt/polvo/checks /usr/local/sbin/polvo-checks /etc/polvo-checks.conf;
# userdel polvo-checks.
set -euo pipefail

BASE=/opt/polvo/checks
CHECKS_USER=polvo-checks
CHECKS_UID=63999
HERE=$(cd "$(dirname "$0")" && pwd)
fetch_user=""
node=/opt/polvo/work/node
origin=git@github.com:polvera-org/polvo-bot.git

die() {
  echo "setup: $*" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case $1 in
    --fetch-user) fetch_user=${2:?}; shift 2 ;;
    --node) node=${2:?}; shift 2 ;;
    --origin) origin=${2:?}; shift 2 ;;
    --uid) CHECKS_UID=${2:?}; shift 2 ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
[ "$(id -u)" = 0 ] || die "run it as root"
[ -n "$fetch_user" ] || die "--fetch-user is required"
[[ $fetch_user =~ ^[a-z_][a-z0-9_-]*$ ]] && id "$fetch_user" >/dev/null 2>&1 || die "no user $fetch_user"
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

# The mirror: the fetch user's, branches only.
if [ ! -d "$BASE/mirror.git" ]; then
  install -d -o "$fetch_user" -g "$(id -g "$fetch_user")" -m 0755 "$BASE/mirror.git"
  as "$fetch_user" git init --quiet --bare "$BASE/mirror.git"
  as "$fetch_user" git --git-dir="$BASE/mirror.git" remote add origin "$origin"
  as "$fetch_user" git --git-dir="$BASE/mirror.git" config remote.origin.fetch '+refs/heads/*:refs/heads/*'
fi
as "$fetch_user" git --git-dir="$BASE/mirror.git" fetch --quiet --prune origin
# A clone of the mirror checks out dev.
as "$fetch_user" git --git-dir="$BASE/mirror.git" symbolic-ref HEAD refs/heads/dev

# The clone: the checks user's, from the mirror (another user's repository: safe.directory).
if ! as "$CHECKS_USER" git config --global --get-all safe.directory | grep -qx "$BASE/mirror.git"; then
  as "$CHECKS_USER" git config --global --add safe.directory "$BASE/mirror.git"
fi
if [ ! -d "$BASE/repo" ]; then
  install -d -o "$CHECKS_USER" -g "$CHECKS_USER" -m 0755 "$BASE/repo"
  as "$CHECKS_USER" git clone --quiet "$BASE/mirror.git" "$BASE/repo"
fi

install -o root -g root -m 0755 "$HERE/polvo-checks" /usr/local/sbin/polvo-checks
printf 'FETCH_USER=%s\n' "$fetch_user" >/etc/polvo-checks.conf
chmod 0644 /etc/polvo-checks.conf
touch /opt/polvo/checks.lock
chown root:root /opt/polvo/checks.lock
chmod 0644 /opt/polvo/checks.lock

echo "polvo-checks is set up: $(id "$CHECKS_USER")"
echo "  run:  polvo-checks --ref origin/<branch> --detach"
