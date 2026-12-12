#!/bin/bash
# entrypoint.sh: start the workspace container (docs/plans/workspace-container.design.md 3.1,
# with the amendments of section 14). Runs as root holding exactly the capabilities compose grants
# (SETUID SETGID SETPCAP KILL CHOWN NET_ADMIN), in this order:
#
#   1. polvo's uid and gid: rewrite that one passwd/group line when POLVO_UID/POLVO_GID differ
#      from the image's (data mounted in place from an older install, design 5.3).
#   2. The data folder: the top level as root (chmod BEFORE chown: root has no CAP_FOWNER once
#      polvo owns it, spike S1 item 5), every missing subfolder as polvo. Nothing recursive.
#      The harness install root, when root owns it (a new host folder), is given to polvo the same way.
#   3. Render polvo.nft from POLVO_AGENT_POOL, POLVO_UNTRUSTED_POOL, POLVO_MAX_RUNS,
#      POLVO_TEST_PG_URL and the container's ephemeral port range, then nft -c, nft -f and
#      nft list. Any failure exits non-zero: no harness ever runs without the filter.
#   4. umask 0007.
#   5. Set POLVO_WORKSPACE=container (only reached when 3 succeeded) and exec the command as
#      polvo with exactly five ambient capabilities and no-new-privs. NET_ADMIN leaves every set,
#      the bounding set included, so nothing in the container can change the table afterwards.
#
# The command: `serve` (the image's default) runs `polvo migrate`, then the API. Anything else is run as given, after the same steps (checks and one-off commands).
#
# This is the template's only renderer (polvo.nft's header says what fills each placeholder);
# scripts/polvo-nft-render.test.mjs runs its sed lines.
set -euo pipefail
umask 022

WS=/opt/polvo/workspace
DATA=/var/lib/polvo
HARNESS=/opt/polvo-harness
CAPS=+setuid,+setgid,+setpcap,+kill,+chown
SETPRIV=/usr/bin/setpriv
NFT=/usr/sbin/nft
RENDERED=/run/polvo/polvo.nft

log() { printf '[polvo-entrypoint] %s\n' "$*"; }
die() {
  printf '[polvo-entrypoint] ERROR: %s\n' "$*" >&2
  exit 1
}

# Set only below, after the firewall loaded; never trusted from outside.
unset POLVO_WORKSPACE POLVO_HARNESS_CHECK_UID POLVO_HARNESS_LOGIN_UID

[[ $(id -u) -eq 0 ]] || die "must start as root (it loads the firewall, then drops to polvo); do not set a user on the container"
# shellcheck source=/dev/null  # written by the Dockerfile
. "$WS/image.env"
# The harness check uid (Dockerfile CHECK_UID): outside both image ranges, so no pool can hold it.
[[ ${IMAGE_CHECK_UID:-} =~ ^[0-9]+$ ]] || die "image.env has no IMAGE_CHECK_UID: rebuild the image"
for r in "$IMAGE_AGENT_UIDS" "$IMAGE_UNTRUSTED_UIDS"; do
  ((IMAGE_CHECK_UID < ${r%-*} || IMAGE_CHECK_UID > ${r#*-})) || die "the harness check uid $IMAGE_CHECK_UID lies inside $r"
done
# The harness sign-in uid (Dockerfile LOGIN_UID): the same, and not the check uid.
[[ ${IMAGE_LOGIN_UID:-} =~ ^[0-9]+$ ]] || die "image.env has no IMAGE_LOGIN_UID: rebuild the image"
for r in "$IMAGE_AGENT_UIDS" "$IMAGE_UNTRUSTED_UIDS"; do
  ((IMAGE_LOGIN_UID < ${r%-*} || IMAGE_LOGIN_UID > ${r#*-})) || die "the harness sign-in uid $IMAGE_LOGIN_UID lies inside $r"
done
((IMAGE_LOGIN_UID != IMAGE_CHECK_UID)) || die "the harness sign-in uid is the check uid"

# The data path is fixed: Claude and Cursor key their stored chats by absolute paths (design 5.1).
[[ ${POLVO_DATA_DIR:-$DATA} == "$DATA" ]] || die "POLVO_DATA_DIR must be $DATA inside the container (got \"$POLVO_DATA_DIR\")"
export POLVO_DATA_DIR=$DATA

# Design 3.2: hard links to files of another uid stay refused (a host or VM sysctl). And polvo
# never follows a pool uid's symbolic link in a sticky world-writable folder (/tmp is shared by
# every space and by polvo: foundation review m6).
for s in protected_hardlinks protected_symlinks; do
  [[ $(cat /proc/sys/fs/$s) == 1 ]] || die "fs.$s is not 1 on this host; refusing to start"
done

# Node's compile cache lives in $TMPDIR/node-compile-cache/<version>-<uid>/. In the shared /tmp,
# whichever uid made that folder first would decide what every other uid's node (polvo's own
# included) loads as code cache (dev-harness review M2). Root makes it first, 0755: every uid then
# fails to make its subfolder and node runs without a cache. /tmp is a fresh tmpfs at each start
# (compose.yaml); a folder already there that root does not own is refused, not cleaned (root
# cannot remove another uid's entries from the sticky /tmp).
cache=/tmp/node-compile-cache
[[ -e $cache || -L $cache ]] || install -d -o root -g root -m 0755 "$cache"
[[ ! -L $cache && -d $cache && $(stat -c %u:%a "$cache") == 0:755 ]] ||
  die "$cache exists and is not root's 0755 folder; refusing to start"

# parse_range <NAME> <value> <allowed first-last>: sets RANGE_FIRST/RANGE_LAST, or dies.
parse_range() {
  local name=$1 v=$2 allowed=$3
  [[ $v =~ ^([0-9]+)-([0-9]+)$ ]] || die "$name must look like 61001-61008 (got \"$v\")"
  RANGE_FIRST=$((10#${BASH_REMATCH[1]}))
  RANGE_LAST=$((10#${BASH_REMATCH[2]}))
  ((RANGE_FIRST <= RANGE_LAST)) || die "$name: first uid is above the last"
  ((RANGE_FIRST >= ${allowed%-*} && RANGE_LAST <= ${allowed#*-})) ||
    die "$name must lie inside $allowed, the users this image has (design 5.3)"
}

# ── 1. polvo's uid and gid ─────────────────────────────────────────────────────────────────────
want_uid=${POLVO_UID:-$IMAGE_POLVO_UID}
want_gid=${POLVO_GID:-$IMAGE_POLVO_GID}
for v in "$want_uid" "$want_gid"; do
  [[ $v =~ ^[0-9]+$ ]] && ((v >= 1 && v <= 65533)) || die "POLVO_UID and POLVO_GID must be numbers from 1 to 65533 (got \"$v\")"
  ((v < ${IMAGE_AGENT_UIDS%-*} || v > ${IMAGE_AGENT_UIDS#*-})) || die "POLVO_UID/POLVO_GID $v is a pool uid"
  ((v < ${IMAGE_UNTRUSTED_UIDS%-*} || v > ${IMAGE_UNTRUSTED_UIDS#*-})) || die "POLVO_UID/POLVO_GID $v is a sandbox uid"
  ((v != IMAGE_CHECK_UID)) || die "POLVO_UID/POLVO_GID $v is the harness check uid"
  ((v != IMAGE_LOGIN_UID)) || die "POLVO_UID/POLVO_GID $v is the harness sign-in uid"
done
cur_uid=$(id -u polvo)
cur_gid=$(getent group polvo | cut -d: -f3)
if [[ $want_gid != "$cur_gid" ]]; then
  [[ -z $(getent group "$want_gid") ]] || die "gid $want_gid already belongs to group $(getent group "$want_gid" | cut -d: -f1)"
  sed -i "s/^polvo:\([^:]*\):$cur_gid:/polvo:\1:$want_gid:/" /etc/group
  log "polvo's group: $cur_gid -> $want_gid"
fi
if [[ $want_uid != "$cur_uid" || $want_gid != "$cur_gid" ]]; then
  if [[ $want_uid != "$cur_uid" ]]; then
    [[ -z $(getent passwd "$want_uid") ]] || die "uid $want_uid already belongs to user $(getent passwd "$want_uid" | cut -d: -f1)"
  fi
  sed -i "s/^polvo:\([^:]*\):$cur_uid:$cur_gid:/polvo:\1:$want_uid:$want_gid:/" /etc/passwd
  # The harness install root follows its owner (top folder only; CAP_CHOWN, no recursion).
  chown polvo:polvo "$HARNESS"
  log "polvo: $cur_uid:$cur_gid -> $want_uid:$want_gid"
fi
[[ $(id -u polvo) == "$want_uid" && $(id -g polvo) == "$want_gid" ]] || die "could not set polvo to $want_uid:$want_gid"

# ── 2. The data folder ─────────────────────────────────────────────────────────────────────────
[[ -d $DATA ]] || mkdir -m 0711 "$DATA"
owner=$(stat -c %u "$DATA")
if [[ $owner == 0 ]]; then
  # A fresh volume: root owns it. Mode first, then owner (no CAP_FOWNER after the chown).
  chmod 0711 "$DATA"
  chown polvo:polvo "$DATA"
  log "$DATA: new, given to polvo (0711)"
elif [[ $owner != "$want_uid" ]]; then
  die "$DATA belongs to uid $owner, but polvo is $want_uid: set POLVO_UID and POLVO_GID to the owner of the data (design 5.3)"
fi
# The harness install root, by the same rule: a named volume starts as the image's polvo-owned
# folder, but a server install binds the host folder /opt/polvo-harness (compose.sandcrab.yaml),
# which install.sh makes root 0755. polvo installs the harness CLIs into it and builds the page
# toolchain there, so a root-owned one is new and becomes polvo's (top folder only). Any other
# owner is left as it is; `polvo verify` says when polvo cannot write it.
if [[ $(stat -c %u "$HARNESS") == 0 ]]; then
  chmod 0755 "$HARNESS"
  chown polvo:polvo "$HARNESS"
  log "$HARNESS: new, given to polvo (0755)"
fi

parse_range POLVO_AGENT_POOL "${POLVO_AGENT_POOL:-}" "$IMAGE_AGENT_UIDS"
pool_first=$RANGE_FIRST
pool_last=$RANGE_LAST
ufirst=0
ulast=0
if [[ -n ${POLVO_UNTRUSTED_POOL:-} ]]; then
  parse_range POLVO_UNTRUSTED_POOL "$POLVO_UNTRUSTED_POOL" "$IMAGE_UNTRUSTED_UIDS"
  ufirst=$RANGE_FIRST
  ulast=$RANGE_LAST
fi

# The data folder's roots, created as polvo when missing; existing ones are left exactly as they
# are. "<path> <mode>" pairs.
dirs=()
for d in repos checkouts scratch memory agent-home harness-state runs untrusted authority; do dirs+=("$d 0711"); done
if ((ufirst)); then
  for ((uid = ufirst; uid <= ulast; uid++)); do dirs+=("untrusted/slot-$uid 0711"); done
  dirs+=("untrusted/bin 0755")
fi
dirs+=("pages 0700" "policy 0700")
# shellcheck disable=SC2016  # the script expands its own arguments
"$SETPRIV" --reuid=polvo --regid=polvo --init-groups --no-new-privs \
  --inh-caps=-all --ambient-caps=-all --bounding-set=-all -- \
  /bin/bash -c '
    set -eu
    for spec in "${@:2}"; do
      d="$1/${spec% *}"
      [[ -e $d ]] || mkdir -m "${spec#* }" "$d"
      [[ -d $d ]] || { echo "$d exists and is not a folder" >&2; exit 1; }
    done' _ "$DATA" "${dirs[@]}" || die "could not create the data folders as polvo under $DATA"

# polvo's TMPDIR (review N4, N7): its own tmpfs (compose.yaml), polvo 0700. Never the /tmp every
# run user shares, never in the data volume, which is backed up and outlives the container.
TMP_DIR=/run/polvo-tmp
[[ -d $TMP_DIR && ! -L $TMP_DIR ]] && mountpoint -q "$TMP_DIR" && [[ $(stat -f -c %T "$TMP_DIR") == tmpfs ]] ||
  die "$TMP_DIR is not a tmpfs mount (compose.yaml tmpfs:); refusing to start"
# Mode first, then owner (no CAP_FOWNER after the chown).
chmod 0700 "$TMP_DIR"
chown polvo:polvo "$TMP_DIR"
[[ $(stat -c %u:%a "$TMP_DIR") == "$want_uid:700" ]] || die "$TMP_DIR is not polvo's 0700 folder; refusing to start"
log "TMPDIR $TMP_DIR: tmpfs, polvo 0700"
# An earlier image kept it in the data volume: emptied as polvo (find follows no link), then gone.
if [[ -d $DATA/tmp && ! -L $DATA/tmp ]]; then
  "$SETPRIV" --reuid=polvo --regid=polvo --init-groups --no-new-privs \
    --inh-caps=-all --ambient-caps=-all --bounding-set=-all -- \
    /bin/sh -c '/usr/bin/find "$1" -xdev -mindepth 1 -delete && rmdir "$1"' _ "$DATA/tmp" ||
    die "could not remove the old $DATA/tmp"
  log "$DATA/tmp: removed (polvo's TMPDIR is $TMP_DIR now)"
fi

# ── 3. The firewall table ──────────────────────────────────────────────────────────────────────
maxruns=${POLVO_MAX_RUNS:-4}
[[ $maxruns =~ ^[0-9]+$ ]] && ((maxruns >= 1 && maxruns <= 64)) || die "POLVO_MAX_RUNS must be a whole number from 1 to 64 (got \"$maxruns\")"
run_first=20000
run_last=$((run_first + 100 * maxruns - 1))

# The test Postgres shares this container's network namespace (compose test-db), so its URL
# names a loopback address; its port is the one polvo.nft opens. The URL is never printed.
testport=""
if [[ -n ${POLVO_TEST_PG_URL:-} ]]; then
  [[ $POLVO_TEST_PG_URL =~ ^postgres(ql)?://[^@/]*@(127\.0\.0\.1|localhost|\[::1\])(:([0-9]+))?/ ]] ||
    die "POLVO_TEST_PG_URL must name a loopback address (127.0.0.1, localhost or [::1]): the test Postgres shares this container's network"
  testport=${BASH_REMATCH[4]:-5432}
  ((testport >= 1024 && testport <= 65535)) || die "the POLVO_TEST_PG_URL port must be from 1024 to 65535 (got $testport)"
  ((testport < run_first || testport > run_last)) || die "the POLVO_TEST_PG_URL port must lie outside the run slots' ports $run_first-$run_last"
fi

read -r eph_first eph_last </proc/sys/net/ipv4/ip_local_port_range || die "cannot read /proc/sys/net/ipv4/ip_local_port_range"
if [[ ! $eph_first =~ ^[0-9]+$ || ! $eph_last =~ ^[0-9]+$ ]] || ((eph_first < 1024 || eph_first > eph_last || eph_last > 65535)); then
  die "net.ipv4.ip_local_port_range is \"$eph_first $eph_last\": expected two ports from 1024 to 65535, low first"
fi
overlaps() { (($1 <= eph_last && $2 >= eph_first)); }
! overlaps 4420 4430 || die "the ephemeral port range $eph_first-$eph_last overlaps polvo's ports 4420-4430"
# The voice listener (4440, compose.voice.yaml) listens only when polvo.env sets POLVO_VOICE_URL.
[[ -z ${POLVO_VOICE_URL:-} ]] || ! overlaps 4440 4440 || die "the ephemeral port range $eph_first-$eph_last holds the voice listener's port 4440"
[[ -z $testport ]] || ! overlaps "$testport" "$testport" || die "the ephemeral port range $eph_first-$eph_last holds the test Postgres port $testport"
! overlaps "$run_first" "$run_last" || die "the ephemeral port range $eph_first-$eph_last overlaps the run slots' ports $run_first-$run_last (lower POLVO_MAX_RUNS)"

untrusted_sed=(-e '/@UNTRUSTED_/d')
((ufirst)) && untrusted_sed=(-e "s/@UNTRUSTED_FIRST@/$ufirst/g" -e "s/@UNTRUSTED_LAST@/$ulast/g")
testpg_sed=(-e '/@TEST_PG_PORT@/d')
[[ -n $testport ]] && testpg_sed=(-e "s/@TEST_PG_PORT@/$testport/g")
install -d -m 0755 "${RENDERED%/*}"
sed -e "s/@POOL_FIRST@/$pool_first/g" -e "s/@POOL_LAST@/$pool_last/g" "${untrusted_sed[@]}" "${testpg_sed[@]}" \
  -e "s/@RUN_PORT_FIRST@/$run_first/g" -e "s/@RUN_PORT_LAST@/$run_last/g" \
  -e "s/@EPHEMERAL_FIRST@/$eph_first/g" -e "s/@EPHEMERAL_LAST@/$eph_last/g" \
  -e "s/@CHECK_UID@/$IMAGE_CHECK_UID/g" -e "s/@LOGIN_UID@/$IMAGE_LOGIN_UID/g" "$WS/polvo.nft" >"$RENDERED"
chmod 0644 "$RENDERED"
! grep -q '@POOL_\|@UNTRUSTED_\|@TEST_PG_PORT@\|@RUN_PORT_\|@EPHEMERAL_\|@CHECK_UID@\|@LOGIN_UID@' "$RENDERED" || die "polvo.nft: a placeholder was left unreplaced"
"$NFT" -c -f "$RENDERED" || die "nft -c failed (a bad table, or no NET_ADMIN: nft needs it even to check); nothing loaded, not starting"
"$NFT" -f "$RENDERED" || die "nft could not load the table (does the container have NET_ADMIN?); not starting"
"$NFT" list table inet polvo >/dev/null || die "the table inet polvo is not loaded after nft -f; not starting"
sandbox=none
((ufirst)) && sandbox=$ufirst-$ulast
log "firewall loaded: pool $pool_first-$pool_last, sandbox $sandbox, check uid $IMAGE_CHECK_UID (refused everything), sign-in uid $IMAGE_LOGIN_UID (egress proxy only), test Postgres ${testport:-none}, run slots $run_first-$run_last, ephemeral $eph_first-$eph_last"

# ── 4 and 5. Drop to polvo and run ─────────────────────────────────────────────────────────────
umask 0007
# The harness installer's `--version` check runs as this uid (review M3), the image's own.
export POLVO_HARNESS_CHECK_UID=$IMAGE_CHECK_UID
# "Log in with your Claude account" runs the CLI's sign-in as this uid, the image's own.
export POLVO_HARNESS_LOGIN_UID=$IMAGE_LOGIN_UID
# TMPDIR: polvo's private tmpfs (checked above). What polvo and the CLIs it checks write as temp
# files never sits where a pool uid could have made the name first (review N4), nor on disk (N7).
export HOME=$DATA USER=polvo LOGNAME=polvo POLVO_WORKSPACE=container NODE_DISABLE_COMPILE_CACHE=1
export TMPDIR=$TMP_DIR
if [[ $# -eq 0 || $1 == serve ]]; then
  set -- /bin/sh -c 'node /opt/polvo/current/apps/api/bin/polvo.mjs migrate && exec node /opt/polvo/current/apps/api/dist/main.js'
fi
log "starting as polvo ($want_uid:$want_gid) with $CAPS"
exec "$SETPRIV" --reuid=polvo --regid=polvo --init-groups --no-new-privs \
  --inh-caps="-all,$CAPS" --ambient-caps="-all,$CAPS" --bounding-set="-all,$CAPS" \
  -- "$@"
