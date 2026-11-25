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
#   1. reads the archive as untrusted input: only its known members (manifest, data.tar.gz, the
#      database as db.dump or sqlite.tar, secrets.env), each once and each a plain file (no link,
#      folder or device); refuses a backup of a newer polvo than this one, and one of the other
#      database (a Postgres backup onto a SQLite install, or the reverse); in secrets.env takes
#      only CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET, each once and 64 hex (any other line
#      is ignored and named); checks the dump (or the names and kinds in sqlite.tar) and the
#      data archive;
#   2. refuses when this install already has an account, unless --force; with --force it first
#      takes a full backup of this install (polvo backup) into POLVO_BACKUP_DIR. When the
#      accounts cannot be counted (any error but "no such table") it stops;
#   3. prints the plan, including whether the archive's master key matches this install's, and
#      asks you to type "restore" (--yes skips the question, for a script or a GUI);
#   4. stops workspace and test-db; Postgres: the database as in step 2 above (renamed, not
#      deleted). SQLite: unpacks sqlite.tar into the volume's tmp/ and runs `polvo db-restore` in a
#      one-off container of the workspace image, which checks every file, moves db/ aside to
#      db.before-restore-<time>/ and puts the copy in its place (packages/db/src/sqlite/backup.ts);
#   5. empties the data volume but db/ and db.before-restore-*/, and unpacks the archive into it,
#      keeping numeric owners;
#   6. with secrets.env in the archive: puts those two keys, and nothing else, into polvo.env (the
#      old polvo.env is kept as polvo.env.before-restore-<time>);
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

# The archive is untrusted input: someone may hand you a file. These print only what is safe.
printable() { printf '%s' "$1" | tr -cd 'A-Za-z0-9._:/+= -' | cut -c1-80; }
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
# version_ge <a> <b>: a >= b for x.y.z versions; a -suffix is ignored.
version_ge() {
  local a=${1%%-*} b=${2%%-*} i x y
  for i in 1 2 3; do
    x=$(printf '%s' "$a" | cut -d. -f"$i")
    y=$(printf '%s' "$b" | cut -d. -f"$i")
    ((10#$x > 10#$y)) && return 0
    ((10#$x < 10#$y)) && return 1
  done
  return 0
}

# ── Volume mode ───────────────────────────────────────────────────────────────────────────
RESTORE_WORK=""
volume_restore() {
  local file=$1 force=$2 yes=$3
  local compose_file=${POLVO_COMPOSE_FILE:-} conf=${POLVO_CONFIG_DIR:-}
  local vol=${POLVO_DATA_VOLUME:-polvo_data} img=${POLVO_PG_IMAGE:-pgvector/pgvector:0.8.0-pg17}
  local docker=${POLVO_DOCKER_BIN:-docker} bdir=${POLVO_BACKUP_DIR:-}
  local health=${POLVO_HEALTH_URL:-http://127.0.0.1:4420/health} here=${POLVO_VERSION_LABEL:-}
  local work m names listing accounts count_out rc fp_archive fp_here key_line has_secrets=0 ts
  local old_db safety="" answer ok i made made_by ignored="" k has_dump=0 has_sqlite=0
  local database=sqlite db_member=sqlite.tar backup_db stage restored previous=""
  local -a vcompose
  read -r -a vcompose <<<"${POLVO_COMPOSE_BIN:-docker compose}"
  [[ -r $compose_file ]] || die "POLVO_COMPOSE_FILE must name the install's compose.yaml (run it as: polvo restore)"
  [[ -r $conf/polvo.env ]] || die "POLVO_CONFIG_DIR must hold polvo.env (run it as: polvo restore)"
  [[ -f $file && -r $file ]] || die "cannot read $file"
  [[ -n $bdir ]] || bdir=$(dirname "$compose_file")/backups
  # On Postgres (postgres.env beside polvo.env) the install's db service is in compose.postgres.yaml;
  # without it the install runs on SQLite, in the data volume.
  local -a cfiles=(-f "$compose_file")
  if [[ -f $conf/postgres.env ]]; then
    database=postgres
    db_member=db.dump
    [[ -f $(dirname "$compose_file")/compose.postgres.yaml ]] && cfiles+=(-f "$(dirname "$compose_file")/compose.postgres.yaml")
  fi
  compose() { "${vcompose[@]}" --project-directory "$(dirname "$compose_file")" "${cfiles[@]}" ${POLVO_COMPOSE_PROJECT:+-p "$POLVO_COMPOSE_PROJECT"} "$@"; }
  psql_admin() { compose exec -T db psql -U polvo -d postgres -v ON_ERROR_STOP=1 -q; }
  # The in-container polvo command as the API's user: through the running workspace, or a one-off
  # container of its image (same settings and volume) when it is stopped.
  workspace_cli() {
    if [[ -n $(compose ps --status running -q workspace 2>/dev/null) ]]; then
      compose exec -T -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs "$@"
    else
      compose run --rm --no-deps -T workspace node /opt/polvo/current/apps/api/bin/polvo.mjs "$@"
    fi
  }

  # Without --yes the plan is confirmed on the terminal: refuse now, before anything starts.
  if [[ $yes -eq 0 ]]; then
    { : </dev/tty; } 2>/dev/null || die "needs a terminal to confirm, or --yes; nothing was changed"
  fi

  # 1. The archive is untrusted. Only the names polvo backup writes, each once and each a plain
  #    file: nothing with a path, a link, a folder or a device in it is ever unpacked.
  names=$(tar -tf "$file" 2>/dev/null) || die "$file is not a tar archive"
  listing=$(tar -tvf "$file" 2>/dev/null) || die "$file is not a tar archive"
  while IFS= read -r m; do
    case $m in
      manifest | data.tar.gz) ;;
      db.dump) has_dump=1 ;;
      sqlite.tar) has_sqlite=1 ;;
      secrets.env) has_secrets=1 ;;
      *) die "$file holds \"$(printable "$m")\", which no polvo backup has; not using it" ;;
    esac
  done <<<"$names"
  m=$(printf '%s\n' "$names" | awk 'seen[$0]++ { print; exit }')
  [[ -z $m ]] || die "$file holds $m more than once; not using it"
  while IFS= read -r m; do
    [[ ${m:0:1} == - ]] || die "$file holds a member that is not a plain file (a link, a folder or a device); not using it"
  done <<<"$listing"
  # One database, and the one this install runs on.
  [[ $has_dump -eq 0 || $has_sqlite -eq 0 ]] || die "$file holds both db.dump and sqlite.tar, which no polvo backup has; not using it"
  backup_db=none
  [[ $has_dump -eq 0 ]] || backup_db=postgres
  [[ $has_sqlite -eq 0 ]] || backup_db=sqlite
  [[ $backup_db != none ]] || die "$file is not a polvo backup (manifest, db.dump or sqlite.tar, data.tar.gz)"
  if [[ $backup_db != "$database" ]]; then
    die "$file is a backup of a $backup_db install, and this install runs on $database. Restore it onto a $backup_db install$([[ $backup_db == postgres ]] && echo ' (install.sh --postgres)'), or carry the settings across with polvo export-settings and import-settings (README.md, Database). Nothing was changed."
  fi
  mkdir -p "$bdir"
  work=$(mktemp -d "$bdir/.polvo-restore.XXXXXX")
  RESTORE_WORK=$work
  trap 'rm -rf -- "$RESTORE_WORK"' EXIT
  if [[ $has_secrets -eq 1 ]]; then
    tar -xf "$file" -C "$work" manifest "$db_member" data.tar.gz secrets.env || die "$file cannot be read"
  else
    tar -xf "$file" -C "$work" manifest "$db_member" data.tar.gz || die "$file is not a polvo backup (manifest, $db_member, data.tar.gz)"
  fi
  for m in manifest "$db_member" data.tar.gz; do
    [[ -f $work/$m && ! -L $work/$m ]] || die "$file has no plain $m; not using it"
  done
  grep -qx 'format=polvo-volume-backup/1' "$work/manifest" || die "$file is not a polvo volume backup (manifest format)"
  # A manifest without the line is a backup made before SQLite: Postgres.
  m=$(sed -n 's/^database=//p' "$work/manifest" | head -n 1)
  [[ ${m:-postgres} == "$backup_db" ]] || die "$file says database=$(printable "$m") but holds $db_member; not using it"
  if [[ $database == sqlite ]]; then
    # The names polvo db-backup writes, files and folders only: nothing else is unpacked.
    names=$(tar -tf "$work/sqlite.tar" 2>/dev/null) || die "the database copy in $file is not a tar archive"
    listing=$(tar -tvf "$work/sqlite.tar" 2>/dev/null) || die "the database copy in $file is not a tar archive"
    while IFS= read -r m; do
      [[ $m =~ ^(\./?|\./manifest\.json|\./polvo\.db|\./spaces/?|\./spaces/space_[0-9a-f]{32}\.db)$ ]] ||
        die "the database copy in $file holds \"$(printable "$m")\", which no polvo backup has; not using it"
    done <<<"$names"
    while IFS= read -r m; do
      [[ ${m:0:1} == - || ${m:0:1} == d ]] || die "the database copy in $file holds a link or a device; not using it"
    done <<<"$listing"
    grep -qxF './polvo.db' <<<"$names" && grep -qxF './manifest.json' <<<"$names" ||
      die "the database copy in $file has no polvo.db or manifest.json; not using it"
  fi
  tar -tzf "$work/data.tar.gz" >/dev/null || die "the data archive in $file is not readable"
  made=$(printable "$(sed -n 's/^created=//p' "$work/manifest" | head -n 1)")
  made_by=$(printable "$(sed -n 's/^polvo_version=//p' "$work/manifest" | head -n 1)")

  # A backup of a newer polvo holds a schema this version does not know.
  if [[ $made_by =~ $VERSION_RE && $here =~ $VERSION_RE ]]; then
    version_ge "$here" "$made_by" || die "$file was made by polvo $made_by, newer than this install's $here. Upgrade first (polvo upgrade $made_by), then restore. Nothing was changed."
  else
    warn "cannot compare versions (backup: ${made_by:-unknown}, this install: ${here:-unknown}); restoring anyway"
  fi

  # Only the two keys, each once and 64 hex; anything else in secrets.env is ignored, never
  # written anywhere, and named in the plan.
  if [[ $has_secrets -eq 1 ]]; then
    [[ -f $work/secrets.env && ! -L $work/secrets.env ]] || die "$file has no plain secrets.env; not using it"
    for k in CREDENTIALS_MASTER_KEY BETTER_AUTH_SECRET; do
      [[ $(grep -c "^$k=" "$work/secrets.env" || true) -eq 1 && $(grep -cE "^$k=[0-9a-f]{64}\$" "$work/secrets.env" || true) -eq 1 ]] ||
        die "secrets.env in $file does not hold exactly one $k of 64 hex characters; not using it. Nothing was changed."
    done
    grep -E '^(CREDENTIALS_MASTER_KEY|BETTER_AUTH_SECRET)=[0-9a-f]{64}$' "$work/secrets.env" >"$work/secrets.ok"
    ignored=$({ grep -vE '^(CREDENTIALS_MASTER_KEY|BETTER_AUTH_SECRET)=' "$work/secrets.env" || true; } |
      { grep -vE '^[[:space:]]*(#|$)' || true; } | sed 's/=.*//' | tr -cd 'A-Za-z0-9_\n' | cut -c1-64 | sed '/^$/d' | tr '\n' ' ' | sed 's/ $//')
    rm -f -- "$work/secrets.env"
  fi

  if [[ $database == postgres ]]; then
    if [[ -z $(compose ps --status running -q db 2>/dev/null) ]]; then
      log "starting the database"
      compose up -d --wait --no-build db || die "the database did not start"
    fi
    compose exec -T db pg_restore --list <"$work/db.dump" >/dev/null || die "the dump in $file is not a readable pg_dump -Fc file"
  fi

  # 2. An install with an account is not empty. On Postgres only "no such table" counts as none:
  #    any other error stops here, so a broken query never passes for an empty install. On SQLite
  #    polvo db-user-count says 0 for no database or no table itself, and fails on anything else.
  rc=0
  if [[ $database == postgres ]]; then
    count_out=$(compose exec -T db psql -U polvo -d polvo -tA -c 'select count(*) from "user"' 2>&1) || rc=$?
  else
    count_out=$(workspace_cli db-user-count 2>&1) || rc=$?
  fi
  if [[ $rc -eq 0 ]]; then
    accounts=$(printf '%s' "$count_out" | tail -n 1 | tr -d '[:space:]')
    [[ $accounts =~ ^[0-9]+$ ]] || die "could not count this install's accounts (got \"$(printable "$accounts")\"); nothing was changed"
  elif [[ $database == postgres ]] && grep -q 'relation "user" does not exist' <<<"$count_out"; then
    accounts=0
  else
    die "could not count this install's accounts ($(printable "$(printf '%s' "$count_out" | head -n 1)")); nothing was changed"
  fi
  if [[ $accounts -gt 0 && $force -eq 0 ]]; then
    die "this install has $accounts account(s); a restore replaces all of its data. Nothing was changed. To replace it anyway: polvo restore $file --force (a backup of this install is taken first)"
  fi

  # 3. The plan.
  fp_archive=$(printable "$(sed -n 's/^master_key_fingerprint=//p' "$work/manifest" | head -n 1)")
  key_line=$(sed -n 's/^CREDENTIALS_MASTER_KEY=//p' "$conf/polvo.env" | tail -n 1)
  if [[ -n $key_line ]]; then fp_here=$(printf 'polvo-master-key:%s' "$key_line" | sha256_stdin | cut -c1-16); else fp_here=none; fi
  key_line=""
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  old_db=polvo_before_restore_$(date -u +%Y%m%d_%H%M%S)
  echo
  echo "polvo restore will, from $file ($made, polvo $made_by):"
  if [[ $accounts -gt 0 ]]; then
    safety=$bdir/pre-restore-$ts.tar
    [[ ! -e $safety ]] || safety=$bdir/pre-restore-$ts-$$.tar
    echo "  0. back up this install first: $safety"
  fi
  echo "  1. stop workspace and test-db (agent runs in progress end)"
  if [[ $database == postgres ]]; then
    echo "  2. rename database polvo -> $old_db, create an empty polvo and load the backup's dump"
    echo "  3. EMPTY the volume $vol and unpack the backup's data into it"
  else
    echo "  2. check the backup's SQLite copy, move the database folder db/ in the volume aside to"
    echo "     db.before-restore-<time>/ and put the copy in its place (polvo db-restore)"
    echo "  3. EMPTY the volume $vol (but db/ and db.before-restore-*/) and unpack the backup's data into it"
  fi
  if [[ $has_secrets -eq 1 ]]; then
    echo "  4. put the backup's CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET into polvo.env, nothing else"
    echo "     (the current file is kept as polvo.env.before-restore-$ts)"
    [[ -z $ignored ]] || echo "     secrets.env also holds $ignored: IGNORED, never written to polvo.env"
  elif [[ $fp_archive != "$fp_here" ]]; then
    echo "  4. WARNING: the backup was made with another CREDENTIALS_MASTER_KEY and does not hold it."
    echo "     Saved logins (Claude token, Cursor key, GitHub, Slack) will be unreadable until you"
    echo "     put that key into polvo.env, or save them again in the app."
  else
    echo "  4. the master key matches this install's: saved logins stay readable"
  fi
  echo "  5. start the stack and wait for $health"
  if grep -qx 'agent_sign_ins=left-out' "$work/manifest"; then
    echo "  The backup leaves out the agents' sign-in files (CLI tokens, git, gh, SSH and the like)."
    echo "  Claude and Cursor sign in again from the token or key saved in the app; anything an agent"
    echo "  signed into by hand in its HOME must be signed in again."
  fi
  echo
  [[ -z $ignored ]] || warn "secrets.env in $file holds more than the two keys ($ignored); those lines are ignored. A backup made by polvo never has them: be wary of where this file came from."
  if [[ $yes -eq 0 ]]; then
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
  if [[ $database == postgres ]]; then
    restore_database "$work/db.dump" "$old_db" \
      "restore of the database failed; the previous database is back and the data volume untouched. Start again with: polvo start"
  else
    # The copy goes into the volume's tmp/ (the workspace reads it there), owned by the API's user
    # (the owner of the volume's top folder), 0700.
    stage=/var/lib/polvo/tmp/db-restore.$ts.$$
    log "loading the SQLite copy"
    "$docker" run --rm -i --network none --entrypoint sh -v "$vol:/var/lib/polvo" "$img" -c \
      'set -e; d=$1; o=$(stat -c %u:%g /var/lib/polvo); mkdir -p /var/lib/polvo/tmp "$d"; tar --extract --file - --no-same-owner --no-same-permissions -C "$d"; chown "$o" /var/lib/polvo/tmp; chown -R "$o" "$d"; chmod 0700 /var/lib/polvo/tmp "$d"' \
      sh "$stage" <"$work/sqlite.tar" || die "putting the database copy into the volume failed; the database and the data volume are as they were. Start again with: polvo start"
    restored=$(workspace_cli db-restore "$stage" 2>&1) || {
      printf '%s\n' "$restored" >&2
      die "restore of the database failed (above); the database and the data volume are as they were. Start again with: polvo start"
    }
    printf '%s\n' "$restored"
    previous=$(printf '%s\n' "$restored" | sed -n 's/^The database as it was is in \(\/var\/lib\/polvo\/db\.before-restore-[0-9TZ]*\);.*/\1/p' | head -n 1)
  fi

  log "replacing the contents of the volume $vol"
  # db/ is the database (restored above, or none on Postgres) and db.before-restore-*/ earlier ones:
  # kept, and never taken from the archive.
  "$docker" run --rm -i --network none --entrypoint sh -v "$vol:/var/lib/polvo" "$img" -c \
    'set -e; find /var/lib/polvo -mindepth 1 -maxdepth 1 ! -name db ! -name "db.before-restore-*" -exec rm -rf -- {} +; tar --extract --gzip --file - --numeric-owner --same-permissions --acls --xattrs --exclude=./db --exclude="./db.before-restore-*" -C /var/lib/polvo' \
    <"$work/data.tar.gz" || die "unpacking the data failed; the volume may be partly restored. ${safety:+The install as it was: $safety. }The database is restored; polvo is stopped."
  log "data volume restored"

  if [[ $has_secrets -eq 1 ]]; then
    cp -p "$conf/polvo.env" "$conf/polvo.env.before-restore-$ts"
    chmod 0600 "$conf/polvo.env.before-restore-$ts"
    # secrets.ok holds exactly the two checked lines.
    awk -v src="$work/secrets.ok" '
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
  if [[ $database == postgres ]]; then
    log "  database $old_db:"
    log "    ${vcompose[*]} --project-directory $(dirname "$compose_file") ${POLVO_COMPOSE_PROJECT:+-p $POLVO_COMPOSE_PROJECT }exec -T db dropdb -U polvo $old_db"
    log "    (with the same DOCKER_CONTEXT or DOCKER_HOST as POLVO_DOCKER_CONTEXT/POLVO_DOCKER_HOST in .env)"
  elif [[ -n $previous ]]; then
    log "  the database as it was, $previous in the volume $vol:"
    log "    $docker run --rm --network none --entrypoint rm -v $vol:/var/lib/polvo $img -rf -- $previous"
    log "    (with the same DOCKER_CONTEXT or DOCKER_HOST as POLVO_DOCKER_CONTEXT/POLVO_DOCKER_HOST in .env)"
  fi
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
