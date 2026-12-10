#!/usr/bin/env bash
# backup.sh: back up a workspace install (deploy/workspace). `polvo backup` in the install dir
# runs it; so does `polvo upgrade`, before it changes anything.
#
#   backup.sh --volume --out <file> [--include-secrets] [--full]
#
# What a backup holds (#342). By default: the database and the user data that cannot be rebuilt,
# USER_DATA below (agents' memory, published pages, the legacy permission-rules files, what
# harnesses keep across runs, the known SSH hosts, the scratch folders of chats without a
# workspace but the build output and caches in them, SCRATCH_BUILD) and the chat attachments of
# every checkout. A failed migration is the likeliest reason to need a restore, and it is the
# database that has to go back; without the build output and caches, the backup is small and
# quick, not the minutes and gigabytes of the whole volume. `polvo restore` of such a backup puts
# the database and those back, clears unfinished page uploads (pages/staging/) and the scratch
# folders' build output with them, and leaves the rest of the volume on the install as it is:
# the agent homes (agent-home/: build output such as target*/ and node_modules/, .cargo, rustup,
# .npm, .cache, downloads, the CLIs' settings, sign-ins and conversations), the session checkouts
# but their attachments (checkouts/: the agents' work, unpushed commits included), the workspace
# mirrors (repos/), the review caches (untrusted-cache/), the sandbox slots (untrusted/), the run
# folders (runs/), the server's working files (tools/, harness-login/, ops/, tmp/) and
# held-uids.jsonl (which uids still own folders on this disk: it stays with them). Those are only
# on the install: a default backup is the way back on the same install, not a move (--full is).
# The restore moves the folders of spaces its database does not have out of the run users' reach
# (restore.sh). Manifest format polvo-volume-backup/2, scope=data, which a restore.sh from before
# #342 refuses (it would empty the volume).
#
# --full keeps the whole data volume, as every backup did before #342 (format 1, scope=full): for
# a move to another machine. The tool homes under each agent-home/<hex>/ (TOOL_HOMES below: npm
# globals, mise, cargo, go, the tool caches) are left out of it: they are reinstallable (agent's
# computer design 3.2). Never prints secrets.
#
# Volume mode (--volume) is for an install whose data is a named volume, which tar on the host
# cannot read (design 5.2), or a host folder bound at the same path (compose.sandcrab.yaml), which
# needs root to read: POLVO_DATA_VOLUME is then that folder's absolute path. It runs as you, not
# root, on macOS (bash 3.2) or Linux, and writes ONE file, mode 0600, an uncompressed tar of:
#   manifest        format, scope (data or full), time, version, volume, database (postgres or
#                   sqlite), whether secrets are in, the master key's fingerprint (16 hex of a
#                   sha256 of it: tells a restore whether its key matches)
#   db.dump         on Postgres (postgres.env beside polvo.env): pg_dump -Fc through `compose exec
#                   db`, so its version always matches the server's
#   sqlite.tar      on SQLite (no postgres.env): the folder `polvo db-backup` writes inside the
#                   workspace container (packages/db/src/sqlite/backup.ts): manifest.json with the
#                   schema versions, polvo.db and spaces/<schema>.db, each an online consistent
#                   copy of one file, checked with integrity_check. Taken through the running
#                   workspace (`compose exec`), or a one-off `compose run` of its image when it is
#                   stopped, into the volume's tmp/ (never archived), streamed out, then removed
#   data.tar.gz     by GNU tar in a throwaway container of POLVO_PG_IMAGE (it has GNU tar and is
#                   always present: test-db runs it), streamed out on stdout, with numeric owners,
#                   ACLs and xattrs. By default the entries of USER_DATA that exist and the
#                   checkouts' attachments folders, hard links stored as files, and nothing else.
#                   With --full the data volume, but not runs/ and tmp/, nor untrusted-cache/
#                   (pull requests' review caches, up to gigabytes, built again by the next review:
#                   packages/engine/src/sandbox/slot-cache.ts), nor db/ and db.before-restore-*/
#                   (SQLite's live files: sqlite.tar has the database, copied consistently), nor
#                   a restore's orphaned-before-restore-*/ and restore-stage.*/. The
#                   harness volume is never in it (the CLIs are installed again from the plugin's
#                   page). Without --include-secrets a full backup also leaves out the sign-in
#                   files the CLIs and agents write in their HOMEs (SIGN_IN_FILES below, under
#                   agent-home/*/ and untrusted/*/): Cursor's exchanged tokens, Claude's, git, gh,
#                   SSH, npm, netrc, pgpass, Docker and AWS credentials.
#   secrets.env     only with --include-secrets: the CREDENTIALS_MASTER_KEY and BETTER_AUTH_SECRET
#                   lines of polvo.env, nothing else (a restore keeps its own database password)
# Without --include-secrets (the default) the archive holds no key to the saved logins in the
# dump, and none of the known sign-in files. It is still not harmless: agents can write a
# credential anywhere in their memory, or (in a full backup) their HOME or a checkout. Treat every
# backup as sensitive, and keep polvo.env elsewhere. With --include-secrets the sign-in files of a
# full backup are kept, so a restore elsewhere needs no new sign-in.
# It reads POLVO_COMPOSE_FILE, POLVO_CONFIG_DIR (polvo.env), POLVO_DATA_VOLUME (a volume's name, or
# /var/lib/polvo with compose.sandcrab.yaml beside compose.yaml), POLVO_PG_IMAGE,
# POLVO_DOCKER_BIN (docker or podman), POLVO_COMPOSE_BIN ("docker compose" or docker-compose),
# POLVO_VERSION_LABEL and POLVO_COMPOSE_PROJECT, all set by `polvo backup`, and the runtime from
# DOCKER_CONTEXT/DOCKER_HOST.
set -euo pipefail
umask 077

log() { printf 'polvo-backup: %s\n' "$*"; }
warn() { printf 'polvo-backup: WARN: %s\n' "$*" >&2; }
die() {
  printf 'polvo-backup: ERROR: %s\n' "$*" >&2
  exit 1
}

usage() { die "usage: backup.sh --volume --out <file> [--include-secrets] [--full]"; }

volume=0
out=""
include_secrets=0
full=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --volume) volume=1 ;;
    --include-secrets) include_secrets=1 ;;
    --full) full=1 ;;
    --out)
      [[ $# -ge 2 ]] || usage
      out=$2
      shift
      ;;
    -h | --help) usage ;;
    *) usage ;;
  esac
  shift
done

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

# The user data a default backup holds, at the top of the data volume (#342): agents' memory
# (memory/<hex>/), published pages (pages/, but pages/staging/), the legacy permission-rules files
# (policy/<hex>/), what harnesses keep across runs (harness-state/<hex>/), the known SSH hosts and
# the scratch folders of chats without a workspace (scratch/<hex>/: agents save files for you
# there; but SCRATCH_BUILD below). Besides these, the chat attachments of every checkout
# (checkouts/<hex>/<session>/.polvo/attachments/), and nothing else of checkouts/. The database,
# alongside, is the rest of what a restore puts back. restore.sh has the same list
# (scripts/workspace-install.test.mjs checks it); apps/api/src/purge.ts names every folder.
USER_DATA="memory pages policy harness-state known_hosts scratch"
# Build output and caches inside a scratch folder, at any depth: left out of a default backup.
SCRATCH_BUILD="node_modules target .cache .npm .venv __pycache__"
# The container's script for a default backup, run as root in the volume, read-only:
#   sh -c "$(user_data_script)" sh <USER_DATA...>
# The entries of USER_DATA that exist (a new install has none of them) and each attachments folder
# of a checkout reached through no link are walked by find (never through a link), and tar gets
# exactly what a restore takes (restore.sh, 1.): folders, plain files, and links that are neither
# an entry of USER_DATA itself nor under checkouts/. Anything else an agent left there (a fifo, a
# socket, a device, such a link) is left out and named on stderr, so it never makes the archive
# one a restore refuses. Build output and caches in scratch folders (SCRATCH_BUILD) and
# pages/staging/ are not walked. Hard links are stored as the files they are. A file that goes
# while the backup runs (an agent working) is skipped (--ignore-failed-read): find listed it, tar
# finds it gone.
user_data_script() {
  local b
  cat <<'SH'
cd /var/lib/polvo || exit 2
n=$#
while [ "$n" -gt 0 ]; do
  f=$1
  shift
  n=$((n - 1))
  if [ -e "$f" ] || [ -L "$f" ]; then set -- "$@" "./$f"; fi
done
if [ -d checkouts ] && [ ! -L checkouts ]; then
  for a in checkouts/*/*/.polvo/attachments; do
    s=${a%/.polvo/attachments}
    if [ -d "$a" ] && [ ! -L "$a" ] && [ ! -L "$s/.polvo" ] && [ ! -L "$s" ] && [ ! -L "${s%/*}" ]; then set -- "$@" "./$a"; fi
  done
fi
SH
  # The scratch folders' build output: never walked.
  printf 'prune="'
  for b in $SCRATCH_BUILD; do printf ' -o -name %s' "$b"; done
  printf '"\n'
  cat <<'SH'
list() {
  [ $# -eq 0 ] && return 0
  # Its messages go to their own file: a folder find cannot read is left out with all it holds,
  # and tar, given only the folder's name (--no-recursion), never sees the gap (below). What is left
  # out goes to $t/left through fd 3, NUL-separated (POSIX find: no -fprint0, which BSD find lacks).
  # shellcheck disable=SC2086 # prune is fixed words
  find "$@" \( -path ./pages/staging -o -path './scratch/*' \( -false $prune \) \) -prune -o \
    \( -type d -o -type f -o \( -type l -path './*/*' ! -path './checkouts/*' \) \) -print0 -o \
    -exec sh -c 'printf "%s\0" "$@" >&3' sh {} + 2>"$t/ferr" 3>"$t/left"
}
# An agent chose these names: each printed on one line, printable ASCII only, at most 200 bytes.
clean() { LC_ALL=C tr -cd '[:print:]\n' | cut -c1-200; }
t=$(mktemp -d) || exit 2
: >"$t/left"
: >"$t/ferr"
SH
  # tar's options before --files-from: an --exclude after it would not apply. Its messages go to a
  # file, read after it (below).
  printf 'list "$@" | tar --create --gzip --file - --numeric-owner --acls --xattrs --hard-dereference --ignore-failed-read --exclude=./pages/staging'
  for b in $SCRATCH_BUILD; do printf ' "--exclude=./scratch/*/%s"' "$b"; done
  printf ' --warning=no-file-changed --warning=no-file-removed --null --no-recursion --files-from - 2>"$t/err"\n'
  cat <<'SH'
rc=$?
tr '\0\n' '\n?' <"$t/left" | clean | sed 's/^/polvo-backup: WARN: left out /' >&2
# A name that went between find and tar is the race of an agent at work (--ignore-failed-read
# skips it); a file tar could not open or read is a real gap: named, and the backup is incomplete.
# So is a folder find could not read (Permission denied, an I/O error): everything under it is
# missing. A folder that went while find walked is the same race as a file, and skipped.
clean <"$t/ferr" | grep -v 'No such file or directory' >"$t/fmsg" || true
sed 's/^/polvo-backup: WARN: could not read: /' "$t/fmsg" >&2
clean <"$t/err" | grep -v 'Cannot stat: No such file or directory' >"$t/msg" || true
grep -E 'Cannot open|Read error' "$t/msg" | sed 's/^/polvo-backup: WARN: could not read: /' >&2
grep -vE 'Cannot open|Read error' "$t/msg" | sed 's/^/polvo-backup: WARN: /' >&2
if [ -s "$t/fmsg" ] || grep -qE 'Cannot open|Read error' "$t/msg"; then echo "polvo-backup: WARN: INCOMPLETE" >&2; fi
rm -rf -- "$t"
exit "$rc"
SH
}
# The tool homes of a computer run's HOME (agent's computer design 3.2), left out of every backup:
# what an agent installed, reinstallable. `.local` holds `.local/share/mise` and `.local/bin`. Of
# `.cargo` only what cargo downloads and builds: its config and credentials.toml (a sign-in file,
# kept with --include-secrets) stay.
TOOL_HOMES=".local .cargo/bin .cargo/registry .cargo/git go tool-cache"
# data_mount <volume name or absolute folder> [ro]: the `docker run` arguments, one per line, that
# mount the data at /var/lib/polvo. A folder (the same-path layout) is mounted with --mount, which
# fails when it is missing instead of making an empty one.
data_mount() {
  case $1 in
    /*) printf '%s\n' --mount "type=bind,source=$1,target=/var/lib/polvo${2:+,readonly}" ;;
    *) printf '%s\n' -v "$1:/var/lib/polvo${2:+:ro}" ;;
  esac
}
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
  local d v i f m
  local -a mnt=()
  [[ -n $BACKUP_COPY ]] || return 0
  IFS='|' read -r d v i f <<<"$BACKUP_COPY"
  BACKUP_COPY=""
  while IFS= read -r m; do mnt+=("$m"); done < <(data_mount "$v")
  "$d" run --rm --network none --entrypoint rm "${mnt[@]}" "$i" -rf -- "$f" ||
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
  local sign_ins=left-out incomplete=0
  local -a vcompose excl=() ro=()
  while IFS= read -r p; do excl+=("$p"); done < <(tool_home_excludes)
  while IFS= read -r p; do ro+=("$p"); done < <(data_mount "$vol" ro)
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
  # A folder, not a volume: the same-path layout, whose binds are in compose.sandcrab.yaml (a
  # one-off `compose run` must see the same data as the stack).
  if [[ $vol == /* ]]; then
    [[ -f $(dirname "$compose_file")/compose.sandcrab.yaml ]] || die "POLVO_DATA_VOLUME is the folder $vol, but compose.sandcrab.yaml is not beside $compose_file"
    vfiles+=(-f "$(dirname "$compose_file")/compose.sandcrab.yaml")
  fi
  vc() { "${vcompose[@]}" --project-directory "$(dirname "$compose_file")" "${vfiles[@]}" ${POLVO_COMPOSE_PROJECT:+-p "$POLVO_COMPOSE_PROJECT"} "$@"; }

  work=$(mktemp -d "$(dirname "$file")/.polvo-backup.XXXXXX") || die "cannot write in $(dirname "$file")"
  BACKUP_WORK=$work
  # Expanded when it fires, never pasted into the trap's text. The archive is written inside
  # $work (mode 0700, a fresh name) and renamed into place: no predictable file beside $file.
  trap 'rm -rf -- "$BACKUP_WORK"; remove_copy' EXIT
  # A default backup holds no HOME, so no sign-in file either way.
  if [[ $include_secrets -eq 1 && $full -eq 1 ]]; then
    sign_ins=included
  elif [[ $full -eq 1 ]]; then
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
    "$docker" run --rm --network none --entrypoint tar "${ro[@]}" "$img" \
      --create --file - -C "$copy_dir" . >"$work/sqlite.tar" || die "reading the database copy out of the volume failed; kept nothing"
    [[ -s $work/sqlite.tar ]] || die "the database copy is empty; kept nothing"
    remove_copy
  fi

  rc=0
  if [[ $full -eq 1 ]]; then
    log "archiving the volume $vol"
    "$docker" run --rm --network none --entrypoint tar "${ro[@]}" "$img" \
      --create --gzip --file - \
      --numeric-owner --acls --xattrs \
      --exclude=./runs \
      --exclude=./tmp \
      --exclude=./untrusted-cache \
      --exclude='./db-restore-copy.*' \
      --exclude=./db \
      --exclude='./db.before-restore-*' \
      --exclude='./orphaned-before-restore-*' \
      --exclude='./restore-stage.*' \
      ${excl[@]+"${excl[@]}"} \
      --warning=no-file-changed --warning=no-file-removed \
      -C /var/lib/polvo . >"$work/data.tar.gz" || rc=$?
  else
    log "archiving the user data in the volume $vol ($USER_DATA, chat attachments)"
    # shellcheck disable=SC2086 # USER_DATA is fixed words
    "$docker" run --rm --network none --entrypoint sh "${ro[@]}" "$img" -c "$(user_data_script)" \
      sh $USER_DATA >"$work/data.tar.gz" 2>"$work/err" || rc=$?
    # Its warnings, cleaned in the container; INCOMPLETE says a file or folder could not be read.
    grep -vx 'polvo-backup: WARN: INCOMPLETE' "$work/err" >&2 || true
    ! grep -qx 'polvo-backup: WARN: INCOMPLETE' "$work/err" || incomplete=1
  fi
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
    if [[ $full -eq 1 ]]; then
      echo "format=polvo-volume-backup/1"
      echo "scope=full"
    else
      echo "format=polvo-volume-backup/2"
      echo "scope=data"
    fi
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
  if [[ $incomplete -eq 1 ]]; then
    warn "backup INCOMPLETE: $file ($(du -h "$file" | cut -f1), mode 0600): the files and folders named above could not be read and are not in it; the database and everything else is"
  else
    log "backup ok: $file ($(du -h "$file" | cut -f1), mode 0600)"
  fi
  if [[ $secrets_in == yes && $sign_ins == included ]]; then
    warn "this file holds CREDENTIALS_MASTER_KEY and the agents' sign-in files: anyone with it can read every saved login in it and use those sign-ins. Store it like a password."
  elif [[ $secrets_in == yes ]]; then
    warn "this file holds CREDENTIALS_MASTER_KEY: anyone with it can read every saved login in it. Store it like a password."
  elif [[ $full -eq 0 ]]; then
    log "the database and the user data ($USER_DATA), no master key; agent homes, checkouts, mirrors and caches are left out (a restore leaves this install's as they are; polvo backup --full keeps them). Agents may have written a credential into their memory, so treat it as sensitive. A restore needs this install's CREDENTIALS_MASTER_KEY (polvo.env) to read the saved logins; keep a copy of polvo.env apart from the backup."
  else
    log "no master key and no known sign-in files in it (CLI tokens, git, gh, SSH and the like were left out); agents may still have written a credential elsewhere in their files, so treat it as sensitive. A restore needs this install's CREDENTIALS_MASTER_KEY (polvo.env) to read the saved logins; keep a copy of polvo.env apart from the backup."
  fi
}

[[ $volume -eq 1 ]] || usage
volume_backup
