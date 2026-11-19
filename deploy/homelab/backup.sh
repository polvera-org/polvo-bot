#!/usr/bin/env bash
# polvo-backup: back up the polvo database and data directory on this machine.
# Installed by `deploy.sh install` as /usr/local/sbin/polvo-backup; polvo-backup.timer runs it nightly.
#
#   polvo-backup                         database dump + data archive, then retention
#   polvo-backup --db-only [--label x]   database dump only (deploy.sh takes one before every release)
#
# Writes (root-only, mode 0600, in directories of mode 0700):
#   /var/backups/polvo/db/scheduled/polvo-db-<UTC time>.dump     pg_dump -Fc, newest POLVO_BACKUP_KEEP_DB kept
#   /var/backups/polvo/db/manual/polvo-db-<UTC time>-<label>.dump   --label dumps, newest 10 kept
#   /var/backups/polvo/data/polvo-data-<UTC time>.tar.gz          data directory, newest POLVO_BACKUP_KEEP_DATA kept
#
# The data archive holds repos/, memory/, pages/, agent-home/, harness-state/, checkouts/, scratch/
# and policy/, with numeric owners kept. runs/ is left out: per-run files, removed when a run ends.
# tmp/ is left out too: an older install kept polvo's TMPDIR there (git keys, probe HOMEs); it is
# /run/polvo now, and `deploy.sh install` removes the old folder.
# Neither file holds /etc/polvo/polvo.env: CREDENTIALS_MASTER_KEY must be kept elsewhere, or the
# saved secrets in the dump cannot be decrypted after a restore.
#
# This copies to the same disk only. Copy /var/backups/polvo off the machine (README.md, Backups).
# Never prints secrets. Reads nothing from /etc/polvo/polvo.env.
set -euo pipefail
umask 077

COMPOSE_FILE=${POLVO_COMPOSE_FILE:-/opt/polvo/stack/compose.yaml}
DATA_DIR=${POLVO_DATA_DIR:-/var/lib/polvo}
OUT=${POLVO_BACKUP_DIR:-/var/backups/polvo}
KEEP_DB=${POLVO_BACKUP_KEEP_DB:-7}
KEEP_DATA=${POLVO_BACKUP_KEEP_DATA:-3}
KEEP_MANUAL=10

log() { printf 'polvo-backup: %s\n' "$*"; }
warn() { printf 'polvo-backup: WARN: %s\n' "$*" >&2; }
die() {
  printf 'polvo-backup: ERROR: %s\n' "$*" >&2
  exit 1
}

usage() { die "usage: polvo-backup [--db-only [--label <name>]]"; }

db_only=0
label=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --db-only) db_only=1 ;;
    --label)
      [[ $# -ge 2 ]] || usage
      label=$2
      shift
      ;;
    -h | --help) usage ;;
    *) usage ;;
  esac
  shift
done
if [[ -n $label ]]; then
  [[ $label =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "label may use letters, digits, '.', '_' and '-' only"
fi

[[ $EUID -eq 0 ]] || die "run as root: the data directory holds files of every harness user"
[[ -r $COMPOSE_FILE ]] || die "$COMPOSE_FILE missing (run deploy.sh install)"
for n in KEEP_DB KEEP_DATA; do
  [[ ${!n} =~ ^[1-9][0-9]*$ ]] || die "POLVO_BACKUP_$n must be a whole number of at least 1"
done

# The dump goes through `compose exec`, never the host port, so POLVO_PG_PORT does not matter
# here; Compose still reads the .env beside the compose file, so it sees the same service as
# polvo-db.service and never wants to recreate it.
compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

# Keep the newest $3 files matching $2 in directory $1 (names sort by time), delete the rest.
prune() {
  local dir=$1 pattern=$2 keep=$3 n i
  local -a files
  mapfile -t files < <(find "$dir" -maxdepth 1 -type f -name "$pattern" -printf '%f\n' | LC_ALL=C sort)
  n=${#files[@]}
  ((n > keep)) || return 0
  for ((i = 0; i < n - keep; i++)); do
    rm -f -- "${dir:?}/${files[i]}"
    log "removed old ${files[i]}"
  done
}

tmp_files=()
cleanup() {
  local f
  for f in "${tmp_files[@]}"; do rm -f -- "$f"; done
}
trap cleanup EXIT

ts=$(date -u +%Y%m%dT%H%M%SZ)
install -d -m 0700 -o root -g root "$OUT" "$OUT/db" "$OUT/db/scheduled" "$OUT/db/manual" "$OUT/data"

# ── Database ──────────────────────────────────────────────────────────────────────────────
# pg_dump runs inside the container, so its version always matches the server's.
if [[ -n $label ]]; then
  db_dir=$OUT/db/manual
  db_file=$db_dir/polvo-db-$ts-$label.dump
else
  db_dir=$OUT/db/scheduled
  db_file=$db_dir/polvo-db-$ts.dump
fi
tmp=$db_file.partial
tmp_files+=("$tmp")
log "dumping database to $db_file"
compose exec -T db pg_dump -U polvo -d polvo -Fc >"$tmp" || die "pg_dump failed (is polvo-db running? systemctl status polvo-db)"
[[ -s $tmp ]] || die "pg_dump wrote nothing"
# A dump that pg_restore cannot list is not a backup.
compose exec -T db pg_restore --list <"$tmp" >/dev/null || die "the new dump does not read back; kept nothing"
mv -- "$tmp" "$db_file"
log "database dump ok ($(du -h "$db_file" | cut -f1))"

if [[ -n $label ]]; then
  prune "$db_dir" 'polvo-db-*.dump' "$KEEP_MANUAL"
else
  prune "$db_dir" 'polvo-db-*.dump' "$KEEP_DB"
fi

if [[ $db_only -eq 1 ]]; then
  log "done (database only)"
  exit 0
fi

# ── Data directory ────────────────────────────────────────────────────────────────────────
[[ -d $DATA_DIR ]] || die "$DATA_DIR does not exist"
data_file=$OUT/data/polvo-data-$ts.tar.gz
tmp=$data_file.partial
tmp_files+=("$tmp")
log "archiving $DATA_DIR to $data_file"
# Runs may be writing while this reads: GNU tar exits 1 when a file changed while it was read.
# That archive is still usable (the changed file may be partial), so 1 is a warning, not a failure.
rc=0
tar --create --gzip --file "$tmp" \
  --numeric-owner --acls --xattrs \
  --exclude=./runs \
  --exclude=./tmp \
  --warning=no-file-changed --warning=no-file-removed \
  -C "$DATA_DIR" . || rc=$?
case $rc in
  0) ;;
  1) warn "some files changed while being archived (an agent was working); the archive is kept" ;;
  *) die "tar failed with exit code $rc; kept nothing" ;;
esac
mv -- "$tmp" "$data_file"
log "data archive ok ($(du -h "$data_file" | cut -f1))"
prune "$OUT/data" 'polvo-data-*.tar.gz' "$KEEP_DATA"

log "done. Copy $OUT off this machine; it is only as safe as this disk."
