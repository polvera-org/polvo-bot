#!/usr/bin/env bash
# polvo-restore: put a backup made by polvo-backup back on this machine.
# Installed by `deploy.sh install` as /usr/local/sbin/polvo-restore. README.md, "Restore", has the
# whole procedure, including restoring onto a new machine.
#
#   polvo-restore --db <file.dump> [--data <file.tar.gz>]
#   polvo-restore --data <file.tar.gz>
#
# What it does, in order (it prints this plan and asks you to type "restore" first):
#   1. stops polvo-api (active agent runs end);
#   2. --db: dumps the current database (label pre-restore), renames it to
#      polvo_before_restore_<time>, creates an empty `polvo` and loads the dump into it.
#      If loading fails, the new database is dropped and the old one renamed back;
#   3. --data: moves /var/lib/polvo to /var/lib/polvo.before-restore-<time> and unpacks the
#      archive into a new /var/lib/polvo, keeping numeric owners;
#   4. starts polvo-api (which runs migrations first) and waits for /health.
#
# Nothing is deleted: the previous database and data directory are kept under the names above
# until you remove them yourself (the script prints the commands). Needs free space for a second
# copy of each.
#
# Requirements: the same POLVO_AGENT_POOL as when the backup was taken (the archive stores
# numeric uids), and the same CREDENTIALS_MASTER_KEY in /etc/polvo/polvo.env (else saved secrets
# cannot be decrypted). Never prints secrets.
set -euo pipefail
umask 077

COMPOSE_FILE=${POLVO_COMPOSE_FILE:-/opt/polvo/stack/compose.yaml}
DATA_DIR=${POLVO_DATA_DIR:-/var/lib/polvo}
HEALTH_URL=http://127.0.0.1:4420/health

log() { printf 'polvo-restore: %s\n' "$*"; }
warn() { printf 'polvo-restore: WARN: %s\n' "$*" >&2; }
die() {
  printf 'polvo-restore: ERROR: %s\n' "$*" >&2
  exit 1
}
usage() { die "usage: polvo-restore [--db <file.dump>] [--data <file.tar.gz>]  (at least one)"; }

db_file=""
data_file=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --db)
      [[ $# -ge 2 ]] || usage
      db_file=$2
      shift
      ;;
    --data)
      [[ $# -ge 2 ]] || usage
      data_file=$2
      shift
      ;;
    *) usage ;;
  esac
  shift
done
[[ -n $db_file || -n $data_file ]] || usage

[[ $EUID -eq 0 ]] || die "run as root (sudo polvo-restore ...)"
[[ -r $COMPOSE_FILE ]] || die "$COMPOSE_FILE missing (run deploy.sh install first)"
command -v docker >/dev/null || die "docker not found"
# Through `compose exec`, never the host port: POLVO_PG_PORT (the .env beside the compose file)
# does not matter here.
compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
psql_admin() { compose exec -T db psql -U polvo -d postgres -v ON_ERROR_STOP=1 -q; }

if [[ -n $db_file ]]; then
  [[ -r $db_file ]] || die "cannot read $db_file"
  systemctl is-active --quiet polvo-db || die "polvo-db is not running: sudo systemctl start polvo-db"
  compose exec -T db pg_restore --list <"$db_file" >/dev/null || die "$db_file is not a readable pg_dump -Fc file"
fi
if [[ -n $data_file ]]; then
  [[ -r $data_file ]] || die "cannot read $data_file"
  tar --list --gzip --file "$data_file" >/dev/null || die "$data_file is not a readable .tar.gz"
  getent passwd polvo >/dev/null || die "user polvo missing: run deploy.sh install first"
fi

ts=$(date -u +%Y%m%dT%H%M%SZ)
# Lower case: Postgres folds unquoted names, and dropdb quotes the name it is given.
old_db=polvo_before_restore_$(date -u +%Y%m%d_%H%M%S)
old_data=$DATA_DIR.before-restore-$ts

cat <<EOF

polvo-restore will:
  1. stop polvo-api (agent runs in progress end; their checkouts are kept)
EOF
if [[ -n $db_file ]]; then
  cat <<EOF
  2. dump the current database (polvo-backup --db-only --label pre-restore)
     rename database polvo -> $old_db
     create an empty polvo and load: $db_file
EOF
fi
if [[ -n $data_file ]]; then
  cat <<EOF
  3. move $DATA_DIR -> $old_data
     unpack into a new $DATA_DIR: $data_file
EOF
fi
cat <<EOF
  4. start polvo-api and wait for $HEALTH_URL

The current database and data directory are kept, not deleted. Changes made since the backup
was taken are no longer what the app shows.

EOF
# On purpose there is no --yes: a restore replaces what the app shows. ssh -t gives a terminal.
{ : </dev/tty; } 2>/dev/null || die "needs a terminal to confirm (ssh -t)"
printf 'Type "restore" to continue: ' >/dev/tty
read -r answer </dev/tty
[[ $answer == restore ]] || die "cancelled; nothing was changed"

log "stopping polvo-api"
systemctl stop polvo-api

if [[ -n $db_file ]]; then
  log "safety dump of the current database"
  /usr/local/sbin/polvo-backup --db-only --label pre-restore

  log "renaming database polvo -> $old_db"
  psql_admin <<SQL
select pg_terminate_backend(pid) from pg_stat_activity where datname = 'polvo' and pid <> pg_backend_pid();
alter database polvo rename to $old_db;
create database polvo owner polvo;
SQL

  log "loading $db_file"
  if ! compose exec -T db pg_restore -U polvo -d polvo --no-owner --exit-on-error --single-transaction <"$db_file"; then
    warn "loading failed; putting the previous database back"
    psql_admin <<SQL
drop database if exists polvo;
alter database $old_db rename to polvo;
SQL
    die "restore of the database failed; the previous database is back, polvo-api is stopped (start it with: systemctl start polvo-api)"
  fi
  log "database restored"
fi

if [[ -n $data_file ]]; then
  if [[ -e $DATA_DIR ]]; then
    log "moving $DATA_DIR -> $old_data"
    mv -- "$DATA_DIR" "$old_data"
  fi
  install -d -o polvo -g polvo -m 0711 "$DATA_DIR"
  log "unpacking $data_file"
  tar --extract --gzip --file "$data_file" \
    --numeric-owner --same-permissions --acls --xattrs \
    -C "$DATA_DIR"
  # The archive's top directory entry carries the original owner and mode; make sure of them.
  chown polvo:polvo "$DATA_DIR"
  chmod 0711 "$DATA_DIR"
  # runs/ is never archived.
  install -d -o polvo -g polvo -m 0711 "$DATA_DIR/runs"
  log "data directory restored"
fi

log "starting polvo-api"
systemctl start polvo-api
ok=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 3 -o /dev/null "$HEALTH_URL"; then
    ok=1
    break
  fi
  sleep 2
done
if [[ $ok -eq 1 ]]; then
  log "polvo-api is healthy"
else
  warn "polvo-api did not answer $HEALTH_URL within 120 s: journalctl -u polvo-api -n 100"
fi

echo
log "kept for you to check, then remove when you are satisfied:"
if [[ -n $db_file ]]; then
  log "  database $old_db:"
  log "    sudo docker compose -f $COMPOSE_FILE exec -T db dropdb -U polvo $old_db"
fi
if [[ -n $data_file && -e $old_data ]]; then
  log "  directory $old_data:"
  log "    sudo rm -rf -- $old_data"
fi
