#!/usr/bin/env bash
# polvo-backup: back up the polvo database and data directory on this machine.
# Installed by `deploy.sh install` as /usr/local/sbin/polvo-backup; polvo-backup.timer runs it nightly.
#
#   polvo-backup                         database dump + data archive, then retention
#   polvo-backup --db-only [--label x]   database dump only (deploy.sh takes one before every release)
#   backup.sh --volume --out <file> [--include-secrets]
#                                        the container install (deploy/workspace): one archive of
#                                        the database dump and the data volume. `polvo backup` in
#                                        the install dir runs it; see "Volume mode" below.
#
# Writes (root-only, mode 0600, in directories of mode 0700):
#   /var/backups/polvo/db/scheduled/polvo-db-<UTC time>.dump     pg_dump -Fc, newest POLVO_BACKUP_KEEP_DB kept
#   /var/backups/polvo/db/manual/polvo-db-<UTC time>-<label>.dump   --label dumps, newest 10 kept
#   /var/backups/polvo/data/polvo-data-<UTC time>.tar.gz          data directory, newest POLVO_BACKUP_KEEP_DATA kept
#
# The data archive holds repos/, memory/, pages/, agent-home/, harness-state/, checkouts/, scratch/
# and policy/, with numeric owners kept. runs/ is left out: per-run files, removed when a run ends.
# tmp/ is left out too: an older install kept polvo's TMPDIR there (git keys, probe HOMEs); it is
# /run/polvo now, and `deploy.sh install` removes the old folder. The tool homes under each
# agent-home/<hex>/ (TOOL_HOMES below: npm globals, mise, cargo, go, the tool caches) are left out
# in both modes: they are reinstallable (agent's computer design 3.2).
# Neither file holds /etc/polvo/polvo.env: CREDENTIALS_MASTER_KEY must be kept elsewhere, or the
# saved secrets in the dump cannot be decrypted after a restore.
#
# This copies to the same disk only. Copy /var/backups/polvo off the machine (README.md, Backups).
# Never prints secrets. Reads nothing from /etc/polvo/polvo.env.
#
# Volume mode (--volume) is for an install whose data is a named volume, which tar on the host
# cannot read (design 5.2). It runs as you, not root, on macOS (bash 3.2) or Linux, and writes ONE
# file, mode 0600, an uncompressed tar of:
#   manifest        format, time, version, volume, database (postgres or sqlite), whether secrets
#                   are in, the master key's fingerprint (16 hex of a sha256 of it: tells a restore
#                   whether its key matches)
#   db.dump         on Postgres (postgres.env beside polvo.env): pg_dump -Fc through `compose exec
#                   db`, as above
#   sqlite.tar      on SQLite (no postgres.env): the folder `polvo db-backup` writes inside the
#                   workspace container (packages/db/src/sqlite/backup.ts): manifest.json with the
#                   schema versions, polvo.db and spaces/<schema>.db, each an online consistent
#                   copy of one file, checked with integrity_check. Taken through the running
#                   workspace (`compose exec`), or a one-off `compose run` of its image when it is
#                   stopped, into the volume's tmp/ (never archived), streamed out, then removed
#   data.tar.gz     the data volume, by GNU tar in a throwaway container of POLVO_PG_IMAGE (it has
#                   GNU tar and is always present: test-db runs it), streamed out on stdout: the
#                   same flags and excludes as the data archive above. The harness volume is not in
#                   it (the CLIs are installed again from the plugin's page), nor runs/ and tmp/,
#                   nor db/ and db.before-restore-*/ (SQLite's live files: sqlite.tar has the
#                   database, copied consistently). Without
#                   --include-secrets it also leaves out the sign-in files the CLIs and agents
#                   write in their HOMEs (SIGN_IN_FILES below, under agent-home/*/ and
#                   untrusted/*/): Cursor's exchanged tokens, Claude's, git, gh, SSH, npm, netrc,
#                   pgpass, Docker and AWS credentials.
#   secrets.env     only with --include-secrets: the CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET
#                   lines of polvo.env, nothing else (a restore keeps its own database password)
# Without --include-secrets (the default) the archive holds no key to the saved logins in the
# dump, and none of the known sign-in files. It is still not harmless: agents can write a
# credential anywhere in their HOME or a checkout, and those files are in it. Treat every backup
# as sensitive, and keep polvo.env elsewhere. With --include-secrets the sign-in files are kept,
# so a restore elsewhere needs no new sign-in.
# It reads POLVO_COMPOSE_FILE, POLVO_CONFIG_DIR (polvo.env), POLVO_DATA_VOLUME, POLVO_PG_IMAGE,
# POLVO_DOCKER_BIN (docker or podman), POLVO_COMPOSE_BIN ("docker compose" or docker-compose),
# POLVO_VERSION_LABEL and POLVO_COMPOSE_PROJECT, all set by `polvo backup`, and the runtime from
# DOCKER_CONTEXT/DOCKER_HOST.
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

usage() { die "usage: polvo-backup [--db-only [--label <name>]] | --volume --out <file> [--include-secrets]"; }

db_only=0
label=""
volume=0
out=""
include_secrets=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --db-only) db_only=1 ;;
    --volume) volume=1 ;;
    --include-secrets) include_secrets=1 ;;
    --out)
      [[ $# -ge 2 ]] || usage
      out=$2
      shift
      ;;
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

sha256_stdin() { if command -v sha256sum >/dev/null; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }

# The fingerprint of polvo.env's CREDENTIALS_MASTER_KEY: 16 hex characters of a sha256 of the key.
# `printf` is a builtin, so the key is never in a process's arguments.
master_key_fingerprint() {
  local key
  key=$(sed -n 's/^CREDENTIALS_MASTER_KEY=//p' "$1" 2>/dev/null | tail -n 1)
  if [[ -z $key ]]; then
    echo none
    return 0
  fi
  printf 'polvo-master-key:%s' "$key" | sha256_stdin | cut -c1-16
}

# The tool homes of a computer run's HOME (agent's computer design 3.2), left out of every backup:
# what an agent installed, reinstallable. `.local` holds `.local/share/mise` and `.local/bin`. Of
# `.cargo` only what cargo downloads and builds: its config and credentials.toml (a sign-in file,
# kept with --include-secrets) stay.
TOOL_HOMES=".local .cargo/bin .cargo/registry .cargo/git go tool-cache"
tool_home_excludes() {
  local p
  for p in $TOOL_HOMES; do printf -- '--exclude=./agent-home/*/%s\n' "$p"; done
}

# ── Volume mode ───────────────────────────────────────────────────────────────────────────
# Sign-in files under a HOME, left out of a volume backup without --include-secrets. Cursor's list
# is packages/plugins/cursor/src/files.ts SIGN_IN_PATHS.
SIGN_IN_FILES=".config/cursor .cursor/auth.json .claude/.credentials.json .git-credentials
.config/git/credentials .config/gh .ssh .npmrc .netrc .pgpass .docker/config.json .aws/credentials
.aws/sso/cache .aws/cli/cache .config/gcloud .azure .kube/config .gnupg .config/containers/auth.json
.config/glab-cli .pypirc .cargo/credentials.toml .gem/credentials .terraform.d/credentials.tfrc.json
.yarnrc.yml .codex/auth.json .gemini"
BACKUP_WORK=""
# docker|volume|image|folder of the SQLite copy in the volume while it exists; removed on exit.
BACKUP_COPY=""
remove_copy() {
  local d v i f
  [[ -n $BACKUP_COPY ]] || return 0
  IFS='|' read -r d v i f <<<"$BACKUP_COPY"
  BACKUP_COPY=""
  "$d" run --rm --network none --entrypoint rm -v "$v:/var/lib/polvo" "$i" -rf -- "$f" ||
    warn "could not remove the database copy $f from the volume $v (it is in tmp/, never archived)"
}
# workspace_cli <command> [args]: the in-container polvo command, as the API's user: through the
# running workspace, or a one-off container of its image (same settings and volume) when stopped.
workspace_cli() {
  if [[ -n $(vc ps --status running -q workspace 2>/dev/null) ]]; then
    vc exec -T -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs "$@"
  else
    vc run --rm --no-deps -T workspace node /opt/polvo/current/apps/api/bin/polvo.mjs "$@"
  fi
}
volume_backup() {
  local compose_file=${POLVO_COMPOSE_FILE:-} conf=${POLVO_CONFIG_DIR:-}
  local vol=${POLVO_DATA_VOLUME:-polvo_data} img=${POLVO_PG_IMAGE:-pgvector/pgvector:0.8.0-pg17}
  local docker=${POLVO_DOCKER_BIN:-docker} file=$out work rc members secrets_in=no fp p root
  local sign_ins=left-out
  local -a vcompose excl=()
  while IFS= read -r p; do excl+=("$p"); done < <(tool_home_excludes)
  read -r -a vcompose <<<"${POLVO_COMPOSE_BIN:-docker compose}"
  [[ -n $file ]] || die "--volume needs --out <file>"
  [[ -r $compose_file ]] || die "POLVO_COMPOSE_FILE must name the install's compose.yaml (run it as: polvo backup)"
  [[ -r $conf/polvo.env ]] || die "POLVO_CONFIG_DIR must hold polvo.env (run it as: polvo backup)"
  case $file in /*) ;; *) file=$PWD/$file ;; esac
  [[ -d $(dirname "$file") ]] || die "$(dirname "$file") does not exist"
  [[ ! -e $file ]] || die "$file exists; choose another name"
  # On Postgres (postgres.env beside polvo.env) the install's db service is in compose.postgres.yaml;
  # without it the install runs on SQLite, in the data volume.
  local -a vfiles=(-f "$compose_file")
  local database=sqlite db_member=sqlite.tar copy_dir
  if [[ -f $conf/postgres.env ]]; then
    database=postgres
    db_member=db.dump
    [[ -f $(dirname "$compose_file")/compose.postgres.yaml ]] && vfiles+=(-f "$(dirname "$compose_file")/compose.postgres.yaml")
  fi
  vc() { "${vcompose[@]}" --project-directory "$(dirname "$compose_file")" "${vfiles[@]}" ${POLVO_COMPOSE_PROJECT:+-p "$POLVO_COMPOSE_PROJECT"} "$@"; }

  work=$(mktemp -d "$(dirname "$file")/.polvo-backup.XXXXXX") || die "cannot write in $(dirname "$file")"
  BACKUP_WORK=$work
  # Expanded when it fires, never pasted into the trap's text. The archive is written inside
  # $work (mode 0700, a fresh name) and renamed into place: no predictable file beside $file.
  trap 'rm -rf -- "$BACKUP_WORK"; remove_copy' EXIT
  if [[ $include_secrets -eq 1 ]]; then
    sign_ins=included
  else
    for root in agent-home untrusted; do
      for p in $SIGN_IN_FILES; do excl+=("--exclude=./$root/*/$p"); done
    done
  fi

  if [[ $database == postgres ]]; then
    log "dumping the database"
    vc exec -T db pg_dump -U polvo -d polvo -Fc >"$work/db.dump" || die "pg_dump failed (is the stack running? polvo status)"
    [[ -s $work/db.dump ]] || die "pg_dump wrote nothing"
    vc exec -T db pg_restore --list <"$work/db.dump" >/dev/null || die "the new dump does not read back; kept nothing"
  else
    # A fresh name in the volume's tmp/, which the data archive leaves out.
    copy_dir=/var/lib/polvo/tmp/db-backup.$(date -u +%Y%m%dT%H%M%SZ).$$
    BACKUP_COPY="$docker|$vol|$img|$copy_dir"
    log "copying the SQLite database"
    workspace_cli db-backup "$copy_dir" || die "polvo db-backup failed; kept nothing"
    "$docker" run --rm --network none --entrypoint tar -v "$vol:/var/lib/polvo:ro" "$img" \
      --create --file - -C "$copy_dir" . >"$work/sqlite.tar" || die "reading the database copy out of the volume failed; kept nothing"
    [[ -s $work/sqlite.tar ]] || die "the database copy is empty; kept nothing"
    remove_copy
  fi

  log "archiving the volume $vol"
  rc=0
  "$docker" run --rm --network none --entrypoint tar -v "$vol:/var/lib/polvo:ro" "$img" \
    --create --gzip --file - \
    --numeric-owner --acls --xattrs \
    --exclude=./runs \
    --exclude=./tmp \
    --exclude=./db \
    --exclude='./db.before-restore-*' \
    ${excl[@]+"${excl[@]}"} \
    --warning=no-file-changed --warning=no-file-removed \
    -C /var/lib/polvo . >"$work/data.tar.gz" || rc=$?
  case $rc in
    0) ;;
    1) warn "some files changed while being archived (an agent was working); the archive is kept" ;;
    *) die "archiving the volume failed with exit code $rc; kept nothing" ;;
  esac
  [[ -s $work/data.tar.gz ]] || die "the volume archive is empty; kept nothing"

  members="manifest $db_member data.tar.gz"
  if [[ $include_secrets -eq 1 ]]; then
    grep -E '^(CREDENTIALS_MASTER_KEY|BETTER_AUTH_SECRET)=' "$conf/polvo.env" >"$work/secrets.env" || true
    [[ $(grep -c . "$work/secrets.env") -eq 2 ]] || die "polvo.env lacks CREDENTIALS_MASTER_KEY or BETTER_AUTH_SECRET"
    chmod 0600 "$work/secrets.env"
    members="$members secrets.env"
    secrets_in=yes
  fi
  fp=$(master_key_fingerprint "$conf/polvo.env")
  {
    echo "format=polvo-volume-backup/1"
    echo "created=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "polvo_version=${POLVO_VERSION_LABEL:-unknown}"
    echo "data_volume=$vol"
    echo "database=$database"
    echo "includes_secrets=$secrets_in"
    echo "agent_sign_ins=$sign_ins"
    echo "master_key_fingerprint=$fp"
  } >"$work/manifest"
  # shellcheck disable=SC2086 # fixed member names
  COPYFILE_DISABLE=1 tar -cf "$work/archive.tar" -C "$work" $members || die "writing $file failed"
  chmod 0600 "$work/archive.tar"
  [[ ! -e $file ]] || die "$file appeared while the backup ran; not replacing it"
  mv -- "$work/archive.tar" "$file"
  log "backup ok: $file ($(du -h "$file" | cut -f1), mode 0600)"
  if [[ $secrets_in == yes ]]; then
    warn "this file holds CREDENTIALS_MASTER_KEY and the agents' sign-in files: anyone with it can read every saved login in it and use those sign-ins. Store it like a password."
  else
    log "no master key and no known sign-in files in it (CLI tokens, git, gh, SSH and the like were left out); agents may still have written a credential elsewhere in their files, so treat it as sensitive. A restore needs this install's CREDENTIALS_MASTER_KEY (polvo.env) to read the saved logins; keep a copy of polvo.env apart from the backup."
  fi
}

if [[ $volume -eq 1 ]]; then
  [[ $db_only -eq 0 && -z $label ]] || usage
  volume_backup
  exit 0
fi
[[ -z $out && $include_secrets -eq 0 ]] || usage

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
mapfile -t tool_excl < <(tool_home_excludes)
tar --create --gzip --file "$tmp" \
  --numeric-owner --acls --xattrs \
  --exclude=./runs \
  --exclude=./tmp \
  "${tool_excl[@]}" \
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
