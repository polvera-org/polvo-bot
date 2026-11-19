#!/usr/bin/env bash
# polvo-restore: put a backup made by polvo-backup back on this machine.
# Installed by `deploy.sh install` as /usr/local/sbin/polvo-restore. README.md, "Restore", has the
# whole procedure, including restoring onto a new machine.
#
#   polvo-restore --db <file.dump> [--data <file.tar.gz>]
#   polvo-restore --data <file.tar.gz>
#   restore.sh --volume <file.tar> [--force] [--yes]
#                       the container install (deploy/workspace), from `polvo backup`'s archive;
#                       `polvo restore` runs it. See "Volume mode" below.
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
#
# Volume mode (--volume), for an install whose data is a named volume. Runs as you, on macOS (bash
# 3.2) or Linux, with the settings `polvo restore` passes (POLVO_COMPOSE_FILE, POLVO_CONFIG_DIR,
# POLVO_DATA_VOLUME, POLVO_PG_IMAGE, POLVO_DOCKER_BIN, POLVO_COMPOSE_BIN, POLVO_BACKUP_DIR,
# POLVO_HEALTH_URL, POLVO_COMPOSE_PROJECT) and the runtime from DOCKER_CONTEXT/DOCKER_HOST. In order:
#   1. reads the archive (only its four known members), checks the dump and the data archive;
#   2. refuses when this install already has an account, unless --force; with --force it first
#      takes a full backup of this install (polvo backup) into POLVO_BACKUP_DIR;
#   3. prints the plan, including whether the archive's master key matches this install's, and
#      asks you to type "restore" (--yes skips the question, for a script or a GUI);
#   4. stops workspace and test-db; the database as in step 2 above (renamed, not deleted);
#   5. empties the data volume and unpacks the archive into it, keeping numeric owners;
#   6. with secrets.env in the archive: puts its two keys into polvo.env (the old polvo.env is kept
#      as polvo.env.before-restore-<time>);
#   7. starts the whole stack and waits for health.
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
usage() { die "usage: polvo-restore [--db <file.dump>] [--data <file.tar.gz>]  (at least one) | --volume <file.tar> [--force] [--yes]"; }

# Renames the live database aside, creates an empty one and loads the dump into it; puts the old
# one back when loading fails. Uses compose() and psql_admin() of the mode that calls it.
# restore_database <dump> <old name> <what to say when it failed>
restore_database() {
  local dump=$1 old=$2 failed=$3
  log "renaming database polvo -> $old"
  psql_admin <<SQL
select pg_terminate_backend(pid) from pg_stat_activity where datname = 'polvo' and pid <> pg_backend_pid();
alter database polvo rename to $old;
create database polvo owner polvo;
SQL

  log "loading $dump"
  if ! compose exec -T db pg_restore -U polvo -d polvo --no-owner --exit-on-error --single-transaction <"$dump"; then
    warn "loading failed; putting the previous database back"
    psql_admin <<SQL
drop database if exists polvo;
alter database $old rename to polvo;
SQL
    die "$failed"
  fi
  log "database restored"
}

sha256_stdin() { if command -v sha256sum >/dev/null; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }

# ── Volume mode ───────────────────────────────────────────────────────────────────────────
volume_restore() {
  local file=$1 force=$2 yes=$3
  local compose_file=${POLVO_COMPOSE_FILE:-} conf=${POLVO_CONFIG_DIR:-}
  local vol=${POLVO_DATA_VOLUME:-polvo_data} img=${POLVO_PG_IMAGE:-pgvector/pgvector:0.8.0-pg17}
  local docker=${POLVO_DOCKER_BIN:-docker} bdir=${POLVO_BACKUP_DIR:-}
  local health=${POLVO_HEALTH_URL:-http://127.0.0.1:4420/health}
  local work m accounts fp_archive fp_here key_line has_secrets=0 ts old_db safety="" answer ok i
  local -a vcompose
  read -r -a vcompose <<<"${POLVO_COMPOSE_BIN:-docker compose}"
  [[ -r $compose_file ]] || die "POLVO_COMPOSE_FILE must name the install's compose.yaml (run it as: polvo restore)"
  [[ -r $conf/polvo.env ]] || die "POLVO_CONFIG_DIR must hold polvo.env (run it as: polvo restore)"
  [[ -r $file ]] || die "cannot read $file"
  [[ -n $bdir ]] || bdir=$(dirname "$compose_file")/backups
  compose() { "${vcompose[@]}" --project-directory "$(dirname "$compose_file")" -f "$compose_file" ${POLVO_COMPOSE_PROJECT:+-p "$POLVO_COMPOSE_PROJECT"} "$@"; }
  psql_admin() { compose exec -T db psql -U polvo -d postgres -v ON_ERROR_STOP=1 -q; }

  # 1. Only the four names polvo backup writes; nothing with a path in it is ever unpacked.
  for m in $(tar -tf "$file" 2>/dev/null) ; do
    case $m in manifest | db.dump | data.tar.gz) ;; secrets.env) has_secrets=1 ;; *) die "$file holds $m, which no polvo backup has; not using it" ;; esac
  done
  mkdir -p "$bdir"
  work=$(mktemp -d "$bdir/.polvo-restore.XXXXXX")
  # shellcheck disable=SC2064 # the path is fixed now
  trap "rm -rf -- '$work'" EXIT
  if [[ $has_secrets -eq 1 ]]; then
    tar -xf "$file" -C "$work" manifest db.dump data.tar.gz secrets.env || die "$file cannot be read"
  else
    tar -xf "$file" -C "$work" manifest db.dump data.tar.gz || die "$file is not a polvo backup (manifest, db.dump, data.tar.gz)"
  fi
  grep -qx 'format=polvo-volume-backup/1' "$work/manifest" || die "$file is not a polvo volume backup (manifest format)"
  tar -tzf "$work/data.tar.gz" >/dev/null || die "the data archive in $file is not readable"

  if [[ -z $(compose ps --status running -q db 2>/dev/null) ]]; then
    log "starting the database"
    compose up -d --wait --no-build db || die "the database did not start"
  fi
  compose exec -T db pg_restore --list <"$work/db.dump" >/dev/null || die "the dump in $file is not a readable pg_dump -Fc file"

  # 2. An install with an account is not empty.
  accounts=$(compose exec -T db psql -U polvo -d polvo -tA -c 'select count(*) from "user"' 2>/dev/null | tr -d '[:space:]') || accounts=0
  case $accounts in "" | *[!0-9]*) accounts=0 ;; esac
  if [[ $accounts -gt 0 && $force -eq 0 ]]; then
    die "this install has $accounts account(s); a restore replaces all of its data. Nothing was changed. To replace it anyway: polvo restore $file --force (a backup of this install is taken first)"
  fi

  # 3. The plan.
  fp_archive=$(sed -n 's/^master_key_fingerprint=//p' "$work/manifest")
  key_line=$(sed -n 's/^CREDENTIALS_MASTER_KEY=//p' "$conf/polvo.env" | tail -n 1)
  if [[ -n $key_line ]]; then fp_here=$(printf 'polvo-master-key:%s' "$key_line" | sha256_stdin | cut -c1-16); else fp_here=none; fi
  key_line=""
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  old_db=polvo_before_restore_$(date -u +%Y%m%d_%H%M%S)
  echo
  echo "polvo restore will, from $file ($(sed -n 's/^created=//p' "$work/manifest"), polvo $(sed -n 's/^polvo_version=//p' "$work/manifest")):"
  if [[ $accounts -gt 0 ]]; then
    safety=$bdir/pre-restore-$ts.tar
    [[ ! -e $safety ]] || safety=$bdir/pre-restore-$ts-$$.tar
    echo "  0. back up this install first: $safety"
  fi
  echo "  1. stop workspace and test-db (agent runs in progress end)"
  echo "  2. rename database polvo -> $old_db, create an empty polvo and load the backup's dump"
  echo "  3. EMPTY the volume $vol and unpack the backup's data into it"
  if [[ $has_secrets -eq 1 ]]; then
    echo "  4. put the backup's CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET into polvo.env"
    echo "     (the current file is kept as polvo.env.before-restore-$ts)"
  elif [[ $fp_archive != "$fp_here" ]]; then
    echo "  4. WARNING: the backup was made with another CREDENTIALS_MASTER_KEY and does not hold it."
    echo "     Saved logins (Claude token, Cursor key, GitHub, Slack) will be unreadable until you"
    echo "     put that key into polvo.env, or save them again in the app."
  else
    echo "  4. the master key matches this install's: saved logins stay readable"
  fi
  echo "  5. start the stack and wait for $health"
  echo
  if [[ $yes -eq 0 ]]; then
    { : </dev/tty; } 2>/dev/null || die "needs a terminal to confirm, or --yes"
    printf 'Type "restore" to continue: ' >/dev/tty
    read -r answer </dev/tty
    [[ $answer == restore ]] || die "cancelled; nothing was changed"
  fi

  if [[ -n $safety ]]; then
    log "backing up this install first"
    POLVO_VERSION_LABEL=${POLVO_VERSION_LABEL:-unknown} bash "$(dirname "$0")/backup.sh" --volume --out "$safety" ||
      die "the safety backup failed; nothing was changed"
  fi

  log "stopping workspace and test-db"
  compose stop workspace test-db
  restore_database "$work/db.dump" "$old_db" \
    "restore of the database failed; the previous database is back and the data volume untouched. Start again with: polvo start"

  log "replacing the contents of the volume $vol"
  "$docker" run --rm -i --network none --entrypoint sh -v "$vol:/var/lib/polvo" "$img" -c \
    'set -e; find /var/lib/polvo -mindepth 1 -delete; tar --extract --gzip --file - --numeric-owner --same-permissions --acls --xattrs -C /var/lib/polvo' \
    <"$work/data.tar.gz" || die "unpacking the data failed; the volume may be partly restored. ${safety:+The install as it was: $safety. }The database is restored; polvo is stopped."
  log "data volume restored"

  if [[ $has_secrets -eq 1 ]]; then
    cp -p "$conf/polvo.env" "$conf/polvo.env.before-restore-$ts"
    chmod 0600 "$conf/polvo.env.before-restore-$ts"
    awk -v src="$work/secrets.env" '
      BEGIN { while ((getline l < src) > 0) { k = substr(l, 1, index(l, "=") - 1); v[k] = l } }
      { k = substr($0, 1, index($0, "=") - 1) }
      (k in v) { print v[k]; seen[k] = 1; next }
      { print }
      END { for (k in v) if (!(k in seen)) print v[k] }
    ' "$conf/polvo.env" >"$conf/polvo.env.new.$$"
    chmod 0600 "$conf/polvo.env.new.$$"
    mv -- "$conf/polvo.env.new.$$" "$conf/polvo.env"
    log "polvo.env now has the backup's CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET (everyone signs in again)"
  fi

  log "starting the stack"
  compose up -d --wait --no-build || warn "the stack did not report healthy: polvo logs workspace"
  ok=0
  for ((i = 0; i < 60; i++)); do
    if curl -fsS --max-time 3 -o /dev/null "$health"; then
      ok=1
      break
    fi
    sleep 2
  done
  if [[ $ok -eq 1 ]]; then log "polvo is healthy"; else warn "$health did not answer within 120 s: polvo logs workspace"; fi
  echo
  log "kept for you to check, then remove when you are satisfied:"
  log "  database $old_db:"
  log "    ${vcompose[*]} --project-directory $(dirname "$compose_file") exec -T db dropdb -U polvo $old_db"
  log "    (with the same DOCKER_CONTEXT or DOCKER_HOST as POLVO_DOCKER_CONTEXT/POLVO_DOCKER_HOST in .env)"
  [[ -z $safety ]] || log "  the install as it was before: $safety"
  [[ $has_secrets -eq 0 ]] || log "  the previous settings: $conf/polvo.env.before-restore-$ts (holds the old secrets)"
}

db_file=""
data_file=""
volume_file=""
force=0
yes=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --volume)
      [[ $# -ge 2 ]] || usage
      volume_file=$2
      shift
      ;;
    --force) force=1 ;;
    --yes) yes=1 ;;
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
if [[ -n $volume_file ]]; then
  [[ -z $db_file && -z $data_file ]] || usage
  volume_restore "$volume_file" "$force" "$yes"
  exit 0
fi
# On purpose there is no --yes here: a restore replaces what the app shows.
[[ $force -eq 0 && $yes -eq 0 ]] || usage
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

  restore_database "$db_file" "$old_db" \
    "restore of the database failed; the previous database is back, polvo-api is stopped (start it with: systemctl start polvo-api)"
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
