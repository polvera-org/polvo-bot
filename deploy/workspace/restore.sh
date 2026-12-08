#!/usr/bin/env bash
# restore.sh: put a backup made by backup.sh --volume back into a workspace install
# (deploy/workspace). `polvo restore` in the install dir runs it.
#
#   restore.sh --volume <file.tar> [--force] [--yes]
#
# Requirements: the same POLVO_AGENT_POOL as when the backup was taken (the archive stores numeric
# uids). Never prints secrets.
#
# Two kinds of backup (backup.sh, #342). A default one (format 2, scope=data) holds the database
# and the user data (USER_DATA below, and the checkouts' chat attachments): restoring it puts those
# back and leaves the rest of the volume (agent homes, checkouts, mirrors, caches) as it is, which
# is what going back after a failed upgrade needs; the folders of spaces the restored database
# does not have move to orphaned-before-restore-<time>/ (volume_script). A full one (format 1, `polvo backup --full`, and every backup from before
# #342) holds the whole volume: restoring it empties the volume first.
#
# Volume mode (--volume), for an install whose data is a named volume, or a host folder bound at
# the same path (compose.sandcrab.yaml; POLVO_DATA_VOLUME is then that folder, /var/lib/polvo).
# Runs as you, on macOS (bash 3.2) or Linux, with the settings `polvo restore` passes
# (POLVO_COMPOSE_FILE, POLVO_CONFIG_DIR, POLVO_DATA_VOLUME, POLVO_PG_IMAGE, POLVO_DOCKER_BIN,
# POLVO_COMPOSE_BIN, POLVO_BACKUP_DIR, POLVO_HEALTH_URL, POLVO_COMPOSE_PROJECT) and the runtime from
# DOCKER_CONTEXT/DOCKER_HOST. In order:
#   1. reads the archive as untrusted input: only its known members (manifest, data.tar.gz, the
#      database as db.dump or sqlite.tar, secrets.env), each once and each a plain file (no link,
#      folder or device); only format 1 (scope=full or none) or 2 (scope=data); in a format 2 data
#      archive, only entries under USER_DATA or a checkout's .polvo/attachments, plain files,
#      folders and links inside USER_DATA's entries (not an entry itself, none in the
#      attachments), never the volume's top; refuses a backup of a newer polvo than this one, and one of the other
#      database (a Postgres backup onto a SQLite install, or the reverse); in secrets.env takes
#      only CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET, each once and 64 hex (any other line
#      is ignored and named); checks the dump (or the names and kinds in sqlite.tar) and the
#      data archive;
#   2. refuses when this install already has an account, unless --force; with --force it first
#      takes a backup of this install of the archive's scope (polvo backup, with --full for a
#      full one) into POLVO_BACKUP_DIR. When the
#      accounts cannot be counted (any error but "no such table") it stops;
#   3. prints the plan, including whether the archive's master key matches this install's, and
#      asks you to type "restore" (--yes skips the question, for a script or a GUI);
#   4. stops workspace and test-db; Postgres: renames the live database aside to
#      polvo_before_restore_<time> (not deleted), creates an empty `polvo` and loads the dump into
#      it; when loading fails, the new one is dropped and the old one renamed back. SQLite: unpacks
#      sqlite.tar into a fresh db-restore-copy.<time>.<pid>/ at the volume's top and runs
#      `polvo db-restore` in a one-off container of the workspace image, which checks every file,
#      moves db/ aside to db.before-restore-<time>/ and puts the copy in its place
#      (packages/db/src/sqlite/backup.ts); the staged copy is removed after;
#   5. a full backup: empties the data volume but db/ and db.before-restore-*/ and unpacks the
#      archive into it; a default one: unpacks it into a fresh folder, moves the folders of spaces
#      the restored database does not have aside, replaces only the entries of USER_DATA and the
#      attachments (volume_script); numeric owners kept;
#   6. with secrets.env in the archive: puts those two keys, and nothing else, into polvo.env (the
#      old polvo.env is kept as polvo.env.before-restore-<time>);
#   7. starts the whole stack and waits for health.
set -euo pipefail
umask 077

log() { printf 'polvo-restore: %s\n' "$*"; }
warn() { printf 'polvo-restore: WARN: %s\n' "$*" >&2; }
die() {
  printf 'polvo-restore: ERROR: %s\n' "$*" >&2
  exit 1
}
usage() { die "usage: restore.sh --volume <file.tar> [--force] [--yes]"; }

# Renames the live database aside, creates an empty one and loads the dump into it; puts the old
# one back when loading fails. Uses compose() and psql_admin() of volume_restore.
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

# data_mount <volume name or absolute folder>: the `docker run` arguments, one per line, that mount
# the data at /var/lib/polvo. A folder (the same-path layout) is mounted with --mount, which fails
# when it is missing instead of making an empty one.
data_mount() {
  case $1 in
    /*) printf '%s\n' --mount "type=bind,source=$1,target=/var/lib/polvo" ;;
    *) printf '%s\n' -v "$1:/var/lib/polvo" ;;
  esac
}

sha256_stdin() { if command -v sha256sum >/dev/null; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }

# The archive is untrusted input: someone may hand you a file. These print only what is safe.
printable() { printf '%s' "$1" | tr -cd 'A-Za-z0-9._:/+= -' | cut -c1-80; }
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
# A copy of polvo's and install.sh's (scripts/workspace-install.test.mjs checks they are the same).
# version_newer <a> <b>: a is a later version than b, the way releases are ordered:
# 1.2.10 > 1.2.9, 1.2.3 > 1.2.3-rc.2 > 1.2.3-rc.1. A leading v and +build are ignored.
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
# version_ge <a> <b>: a is b or later (0.1.0 >= 0.1.0-rc.10 >= 0.1.0-rc.2).
version_ge() { ! version_newer "$2" "$1"; }

# The user data a default backup holds (backup.sh has the same list; the test checks it).
USER_DATA="memory pages policy harness-state known_hosts scratch"
# A chat attachments folder of a checkout, the only part of checkouts/ a default backup holds.
ATTACHMENTS_RE='^checkouts/[0-9a-f]{32}/[^/]+/\.polvo/attachments(/.*)?$'
# The folders that hold one sub-folder per space (named by its hex, apps/api/src/purge.ts), which
# a default backup leaves out and so a default restore does not replace. A sub-folder of a space
# the restored database does not have (created after the backup) would be left to whichever space
# gets that run user's uid next: a default restore moves it out of reach.
SPACE_FOLDERS="repos checkouts agent-home"

# The container's script that puts a backup's data into the volume, as root:
#   sh -c "$(volume_script)" sh <full|data> <stage> <orphaned> [<USER_DATA...> -- <space hexes...>]
# full: empties the volume (but db/ and db.before-restore-*/) and unpacks the archive into it.
# data: unpacks into the fresh folder <stage> at the volume's top, then 1. moves every sub-folder
# of SPACE_FOLDERS whose name is a space hex not among <space hexes> (the restored database's
# spaces) into the folder <orphaned>, root's alone (0700), where no run user can reach it; 2.
# replaces each entry of USER_DATA with the archive's (or removes it when the archive has none);
# 3. puts each attachments folder back into its checkout when the checkout and its .polvo are
# folders reached through no link, else into <orphaned>/attachments/<hex>/<session>. Each folder
# kept in <orphaned> is printed as "kept: <path in it>". <stage> is removed at the end, and a
# stage a killed restore left at the start. When <space hexes> is empty (the database has no
# space, or its list could not be read), nothing is moved aside: each such folder is printed as
# "left: <path>" for restore.sh to warn about.
volume_script() {
  cat <<'SH'
set -e
v=/var/lib/polvo scope=$1 stage=$2 orph=$3
shift 3
if [ "$scope" = full ]; then
  find /var/lib/polvo -mindepth 1 -maxdepth 1 ! -name db ! -name "db.before-restore-*" -exec rm -rf -- {} +
  exec tar --extract --gzip --file - --numeric-owner --same-permissions --acls --xattrs --exclude=./db --exclude="./db.before-restore-*" -C "$v"
fi
rm -rf -- "$v"/restore-stage.*
mkdir -m 0700 "$v/$stage"
trap 'rm -rf -- "$v/$stage"' EXIT
tar --extract --gzip --file - --numeric-owner --same-permissions --acls --xattrs -C "$v/$stage"
keep() {
  if [ ! -d "$v/$orph" ]; then
    mkdir -m 0700 "$v/$orph"
    chown 0:0 "$v/$orph"
  fi
  mkdir -p "$v/$orph/${2%/*}"
  mv -- "$1" "$v/$orph/$2"
  echo "kept: $2"
}
data=""
while [ "$1" != -- ]; do
  data="$data $1"
  shift
done
shift
live=" $* "
SH
  printf 'for r in %s; do\n' "$SPACE_FOLDERS"
  cat <<'SH'
  for d in "$v/$r"/*; do
    h=${d##*/}
    case $h in *[!0-9a-f]*) continue ;; esac
    [ "${#h}" -eq 32 ] || continue
    case $live in *" $h "*) continue ;; esac
    if [ "$live" = "  " ]; then
      echo "left: $r/$h"
    else
      keep "$d" "$r/$h"
    fi
  done
done
for n in $data; do
  rm -rf -- "${v:?}/$n"
  if [ -e "$v/$stage/$n" ] || [ -L "$v/$stage/$n" ]; then mv -- "$v/$stage/$n" "$v/$n"; fi
done
for a in "$v/$stage"/checkouts/*/*/.polvo/attachments; do
  [ -d "$a" ] || continue
  rel=${a#"$v/$stage"/}
  s=${rel%/.polvo/attachments}
  c=$v/checkouts/${s#checkouts/}
  if [ -d "$c/.polvo" ] && [ ! -L "$c/.polvo" ] && [ ! -L "$c" ] && [ ! -L "${c%/*}" ] && [ ! -L "$v/checkouts" ]; then
    rm -rf -- "${c:?}/.polvo/attachments"
    mv -- "$a" "$c/.polvo/attachments"
  else
    keep "$a" "attachments/${s#checkouts/}"
  fi
done
SH
}

# ── Volume mode ───────────────────────────────────────────────────────────────────────────
RESTORE_WORK=""
# docker|volume|image|folder of the staged SQLite copy in the volume while it exists; removed on
# exit, an interrupt included.
RESTORE_STAGE=""
remove_stage() {
  local d v i f m
  local -a mnt=()
  [[ -n $RESTORE_STAGE ]] || return 0
  IFS='|' read -r d v i f <<<"$RESTORE_STAGE"
  while IFS= read -r m; do mnt+=("$m"); done < <(data_mount "$v")
  # Forget the copy only once it is gone: a removal cut short (an interrupt while its container
  # is being created) is tried again by the exit trap.
  if "$d" run --rm --network none --entrypoint rm "${mnt[@]}" "$i" -rf -- "$f"; then
    RESTORE_STAGE=""
  else
    warn "could not remove the database copy $f from the volume $v"
  fi
}
volume_restore() {
  local file=$1 force=$2 yes=$3
  local compose_file=${POLVO_COMPOSE_FILE:-} conf=${POLVO_CONFIG_DIR:-}
  local vol=${POLVO_DATA_VOLUME:-polvo_data} img=${POLVO_PG_IMAGE:-pgvector/pgvector:0.8.0-pg17}
  local docker=${POLVO_DOCKER_BIN:-docker} bdir=${POLVO_BACKUP_DIR:-}
  local health=${POLVO_HEALTH_URL:-http://127.0.0.1:4420/health} here=${POLVO_VERSION_LABEL:-}
  local work m names listing accounts count_out rc fp_archive fp_here key_line has_secrets=0 ts
  local old_db safety="" answer ok i made made_by ignored="" k has_dump=0 has_sqlite=0
  local database=sqlite db_member=sqlite.tar backup_db stage restored previous="" format scope top
  local -a full_flag=() script_args=() spaces=()
  local orphaned="" out
  local -a vcompose mnt=()
  read -r -a vcompose <<<"${POLVO_COMPOSE_BIN:-docker compose}"
  while IFS= read -r m; do mnt+=("$m"); done < <(data_mount "$vol")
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
  # A folder, not a volume: the same-path layout, whose binds are in compose.sandcrab.yaml (the
  # one-off `compose run` of db-restore must see the same data as the stack).
  if [[ $vol == /* ]]; then
    [[ -f $(dirname "$compose_file")/compose.sandcrab.yaml ]] || die "POLVO_DATA_VOLUME is the folder $vol, but compose.sandcrab.yaml is not beside $compose_file"
    cfiles+=(-f "$(dirname "$compose_file")/compose.sandcrab.yaml")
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
  # The exit handler ignores further signals so a second Ctrl-C cannot cut its cleanup short.
  trap 'trap "" INT TERM HUP; rm -rf -- "$RESTORE_WORK"; remove_stage' EXIT
  # An interrupt ends through the EXIT trap, which removes what this run made.
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  if [[ $has_secrets -eq 1 ]]; then
    tar -xf "$file" -C "$work" manifest "$db_member" data.tar.gz secrets.env || die "$file cannot be read"
  else
    tar -xf "$file" -C "$work" manifest "$db_member" data.tar.gz || die "$file is not a polvo backup (manifest, $db_member, data.tar.gz)"
  fi
  for m in manifest "$db_member" data.tar.gz; do
    [[ -f $work/$m && ! -L $work/$m ]] || die "$file has no plain $m; not using it"
  done
  format=$(sed -n 's/^format=//p' "$work/manifest" | head -n 1)
  [[ $format == polvo-volume-backup/1 || $format == polvo-volume-backup/2 ]] || die "$file is not a polvo volume backup (manifest format)"
  # Format 1 is the whole volume (no scope line before #342); format 2 the database and USER_DATA.
  m=$(sed -n 's/^scope=//p' "$work/manifest" | head -n 1)
  scope=""
  [[ $format/$m != polvo-volume-backup/1/ && $format/$m != polvo-volume-backup/1/full ]] || scope=full
  [[ $format/$m != polvo-volume-backup/2/data ]] || scope=data
  [[ -n $scope ]] || die "$file says $(printable "$format") with scope=$(printable "$m"), which no polvo backup has; not using it"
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
    # The spaces of the restored database: its spaces/space_<hex>.db files.
    while IFS= read -r m; do spaces+=("$m"); done < <(sed -n 's|^\./spaces/space_\([0-9a-f]\{32\}\)\.db$|\1|p' <<<"$names")
  fi
  if [[ $scope == full ]]; then
    tar -tzf "$work/data.tar.gz" >/dev/null || die "the data archive in $file is not readable"
  else
    # Only what a default backup holds: each entry under one of USER_DATA or a checkout's
    # attachments folder; no "..", ".", nothing absolute, not the volume's top; plain files and
    # folders, and links only outside the attachments (no hard link, no device).
    names=$(tar -tzf "$work/data.tar.gz") || die "the data archive in $file is not readable"
    listing=$(tar -tvzf "$work/data.tar.gz") || die "the data archive in $file is not readable"
    [[ $(grep -c '' <<<"$names") -eq $(grep -c '' <<<"$listing") ]] || die "the data archive in $file cannot be listed name by name; not using it"
    while IFS= read -r m && IFS= read -r k <&3; do
      [[ -n $names ]] || break
      m=${m#./}
      m=${m%/}
      [[ -n $m && $m != . ]] || die "the data archive in $file holds the volume's top folder, which a backup of the database and user data does not have; not using it"
      top=${m%%/*}
      [[ /$m/ != */../* && /$m/ != */./* ]] && { [[ " $USER_DATA " == *" $top "* ]] || [[ $m =~ $ATTACHMENTS_RE ]]; } ||
        die "the data archive in $file holds \"$(printable "${top:-/}")\", which a backup of the database and user data does not have; not using it"
      case ${k:0:1} in
        - | d) ;;
        # A link inside the user data, never one of its entries itself (./scratch -> elsewhere)
        # nor under checkouts/: what backup.sh's user_data_script keeps.
        l) [[ $top != checkouts && $m == */* ]] || die "the data archive in $file holds a hard link, a device or a link where none belongs; not using it" ;;
        *) die "the data archive in $file holds a hard link, a device or a link where none belongs; not using it" ;;
      esac
    done <<<"$names" 3<<<"$listing"
  fi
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
    out=$(compose exec -T db pg_restore --list <"$work/db.dump") || die "the dump in $file is not a readable pg_dump -Fc file"
    # The spaces of the restored database: the dump's space_<hex> schemas.
    while IFS= read -r m; do spaces+=("$m"); done < <(grep -oE 'SCHEMA - space_[0-9a-f]{32}' <<<"$out" | sed 's/.*space_//')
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
  [[ $scope == data ]] || full_flag=(--full)
  if [[ $accounts -gt 0 ]]; then
    safety=$bdir/pre-restore-$ts.tar
    [[ ! -e $safety ]] || safety=$bdir/pre-restore-$ts-$$.tar
    echo "  0. back up this install first: $safety"
  fi
  echo "  1. stop workspace and test-db (agent runs in progress end)"
  if [[ $database == postgres ]]; then
    echo "  2. rename database polvo -> $old_db, create an empty polvo and load the backup's dump"
  else
    echo "  2. check the backup's SQLite copy, move the database folder db/ in the volume aside to"
    echo "     db.before-restore-<time>/ and put the copy in its place (polvo db-restore)"
  fi
  if [[ $scope == data ]]; then
    echo "  3. replace $USER_DATA and the checkouts' chat attachments in the volume $vol with the"
    echo "     backup's; agent homes, checkouts, mirrors and the rest of the volume stay as they are."
    echo "     The folders in repos/, checkouts/ and agent-home/ of spaces the backup's database does not have"
    echo "     move to orphaned-before-restore-$ts/ in the volume (kept, root's alone)"
  elif [[ $database == postgres ]]; then
    echo "  3. EMPTY the volume $vol and unpack the backup's data into it"
  else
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
  if [[ $scope == full ]] && grep -qx 'agent_sign_ins=left-out' "$work/manifest"; then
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
    POLVO_VERSION_LABEL=${POLVO_VERSION_LABEL:-unknown} bash "$(dirname "$0")/backup.sh" --volume --out "$safety" ${full_flag[@]+"${full_flag[@]}"} ||
      die "the safety backup failed; nothing was changed"
  fi

  log "stopping workspace and test-db"
  compose stop workspace test-db
  if [[ $database == postgres ]]; then
    restore_database "$work/db.dump" "$old_db" \
      "restore of the database failed; the previous database is back and the data volume untouched. Start again with: polvo start"
  else
    # The copy goes into a fresh folder at the volume's top (the workspace reads it there), owned
    # by the API's user (the owner of the volume's top folder). It holds password hashes and
    # sealed credentials, so after unpacking (tar gives the folder the archive's ./ mode, 0755 in
    # one packed by hand) it is made 0700 and nothing in it is the group's or others'. Not in
    # tmp/: the entrypoint of db-restore's one-off container removes the volume's tmp/ before
    # db-restore runs (#83). Removed after db-restore, done or not, and on an interrupt; were it
    # left, step 5 empties it with the rest.
    stage=/var/lib/polvo/db-restore-copy.$ts.$$
    RESTORE_STAGE="$docker|$vol|$img|$stage"
    log "loading the SQLite copy"
    "$docker" run --rm -i --network none --entrypoint sh "${mnt[@]}" "$img" -c \
      'set -e; d=$1; o=$(stat -c %u:%g /var/lib/polvo); mkdir -m 0700 "$d"; tar --extract --file - --no-same-owner --no-same-permissions -C "$d"; chown -R "$o" "$d"; chmod 0700 "$d"; chmod -R go-rwx "$d"' \
      sh "$stage" <"$work/sqlite.tar" || {
      remove_stage
      die "putting the database copy into the volume failed; the database and the data volume are as they were. Start again with: polvo start"
    }
    rc=0
    restored=$(workspace_cli db-restore "$stage" 2>&1) || rc=$?
    remove_stage
    if [[ $rc -ne 0 ]]; then
      printf '%s\n' "$restored" >&2
      die "restore of the database failed (above); the database and the data volume are as they were. Start again with: polvo start"
    fi
    printf '%s\n' "$restored"
    previous=$(printf '%s\n' "$restored" | sed -n 's/^The database as it was is in \(\/var\/lib\/polvo\/db\.before-restore-[0-9TZ]*\);.*/\1/p' | head -n 1)
  fi

  # db/ is the database (restored above, or none on Postgres) and db.before-restore-*/ earlier ones:
  # kept, and never taken from the archive. A full backup replaces everything else; a default one
  # only the entries of USER_DATA and the attachments (the archive holds nothing else: checked in
  # 1.), and moves the folders of spaces the restored database does not have aside (volume_script).
  if [[ $scope == full ]]; then
    log "replacing the contents of the volume $vol"
  else
    log "replacing the user data in the volume $vol ($USER_DATA, chat attachments)"
    # shellcheck disable=SC2206 # fixed words
    script_args=($USER_DATA -- ${spaces[@]+"${spaces[@]}"})
  fi
  out=$("$docker" run --rm -i --network none --entrypoint sh "${mnt[@]}" "$img" -c "$(volume_script)" \
    sh "$scope" "restore-stage.$ts.$$" "orphaned-before-restore-$ts" ${script_args[@]+"${script_args[@]}"} <"$work/data.tar.gz") || {
    [[ -z $out ]] || printf '%s\n' "$out"
    die "unpacking the data failed; the volume may be partly restored. ${safety:+The install as it was: $safety. }The database is restored; polvo is stopped."
  }
  if grep -q '^left: ' <<<"$out"; then
    warn "the restored database lists no space, so nothing was moved aside; these folders of spaces it may not have are left in place. A space created later may get their run user's uid and read them: move them out of the volume by hand before you create a space (or delete them):"
    while IFS= read -r m; do warn "  left in place: ${m#left: }"; done < <(grep '^left: ' <<<"$out")
  fi
  if grep -q '^kept: ' <<<"$out"; then
    orphaned=/var/lib/polvo/orphaned-before-restore-$ts
    while IFS= read -r m; do log "  $m (moved into $orphaned)"; done < <(grep '^kept: ' <<<"$out")
  fi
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
  if [[ -n $orphaned ]]; then
    log "  folders of spaces the restored database does not have, $orphaned in the volume $vol:"
    log "    $docker run --rm --network none --entrypoint rm -v $vol:/var/lib/polvo $img -rf -- $orphaned"
    log "    (with the same DOCKER_CONTEXT or DOCKER_HOST as POLVO_DOCKER_CONTEXT/POLVO_DOCKER_HOST in .env)"
  fi
  [[ -z $safety ]] || log "  the install as it was before: $safety"
  [[ $has_secrets -eq 0 ]] || log "  the previous settings: $conf/polvo.env.before-restore-$ts (holds the old secrets)"
}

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
    *) usage ;;
  esac
  shift
done
[[ -n $volume_file ]] || usage
volume_restore "$volume_file" "$force" "$yes"
