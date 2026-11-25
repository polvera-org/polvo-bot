// The fixed shell scripts a sandbox slot runs (slot.ts has the layout and the reasons), and the
// plain environment they run in. Fixed text: every value reaches them as an argument.

/** The PATH of every housekeeping command and of a step's system bins. */
export const BASE_PATH = ["/usr/local/bin", "/usr/bin", "/bin"];
export const HOUSEKEEPING_TIMEOUT_MS = 2 * 60_000;

/** `cd` to the copy and make TMPDIR as the slot, then the command. Fixed text; the command is $3. */
export const STEP_SCRIPT = 'cd -- "$1" || exit 125; mkdir -p -- "$2" || exit 125; exec /bin/sh -c "$3"';
/**
 * As the space's uid, in the checkout's git dir ($1): `base <merge base of $3 and $2>` (empty when
 * there is no base or none in common), then, when at most $4 commits lie between them, every
 * commit of `<merge base>..$2` and the boundary commits (`-<sha>`), from `rev-list --boundary`.
 * Arguments are full commit ids and a number; it reads, never writes.
 */
export const HISTORY_PLAN_SCRIPT = [
  'd=$1; rev=$2; base=$3; max=$4',
  'G() { git --no-pager --git-dir="$d" "$@"; }',
  "mb=",
  'if [ -n "$base" ]; then mb=$(G merge-base "$base" "$rev" 2>/dev/null) || mb=; fi',
  'echo "base $mb"',
  '[ -n "$mb" ] || exit 0',
  'n=$(G rev-list --count "$rev" "^$mb") || exit 1',
  '[ "$n" -le "$max" ] || exit 0',
  'exec git --no-pager --git-dir="$d" rev-list --boundary "$rev" "^$mb"',
].join("\n");
/**
 * As the space's uid: a pack of the commits on stdin, each with every object of its tree (no
 * object is left out because an older commit has it: the slot has no older commit).
 */
export const HISTORY_PACK_SCRIPT = [
  "set -e",
  'objects=$(git --no-pager --git-dir="$1" rev-list --objects --no-object-names --no-walk=unsorted --stdin)',
  'printf \'%s\\n\' "$objects" | git --no-pager --git-dir="$1" pack-objects --stdout -q',
].join("\n");
/**
 * As the slot, in its copy ($1): a repository of its own from the pack on stdin. HEAD detached at
 * $2; with a base ($3) and its branch name ($4), `refs/remotes/origin/$4` at the base; the
 * boundary commits (the rest) shallow. The index is the head's tree, refreshed against the copy;
 * a file `git archive` left out (`export-ignore`) is marked skip-worktree, not deleted.
 */
export const HISTORY_INIT_SCRIPT = [
  "set -e",
  'cd -- "$1"; rev=$2; base=$3; ref=$4; shift 4',
  "git init -q --template=",
  "git index-pack --stdin >/dev/null",
  'for c in "$@"; do echo "$c"; done > .git/shallow',
  'git update-ref --no-deref HEAD "$rev"',
  'if [ -n "$base" ] && [ -n "$ref" ]; then git update-ref "refs/remotes/origin/$ref" "$base"; fi',
  'git read-tree "$rev"',
  "git ls-files -z --deleted | git update-index -z --skip-worktree --stdin",
  "git update-index -q --refresh >/dev/null || true",
].join("\n");
/**
 * Empties the slot's folders, as the slot. `chmod -R` and `find` never follow a link met in the
 * walk, and each folder itself must be a real directory. A folder the slot cannot empty fails
 * the wipe (the slot is then quarantined, never reused).
 */
export const WIPE_SCRIPT = [
  'for d in "$@"; do',
  '  if [ -L "$d" ] || [ ! -d "$d" ]; then exit 2; fi',
  // No `--`: BSD chmod refuses it, and the paths are always absolute.
  '  case "$d" in /*) ;; *) exit 2 ;; esac',
  '  chmod -R u+rwX "$d" 2>/dev/null',
  '  find "$d" -mindepth 1 -delete || exit 1',
  '  chmod 0700 "$d" || exit 1',
  "done",
].join("\n");
/**
 * `left <uid>`: whether a process of that uid other than this shell is left (zombies aside), from
 * /proc, as that uid. The API cannot see other uids' processes on the homelab
 * (ProtectProc=invisible), but a uid sees its own. Builtins only, so the scan forks nothing that
 * would count itself. A status file that vanishes mid-scan is skipped.
 */
const LEFT_FN = [
  "left() {",
  '  for f in /proc/[0-9]*/status; do',
  '    p=${f#/proc/}; p=${p%/status}; [ "$p" = "$$" ] && continue',
  "    z=",
  "    while read -r k a b c d; do",
  "      case $k in",
  '        State:) [ "$a" = Z ] && z=1 ;;',
  '        Uid:) [ -z "$z" ] && { [ "$a" = "$1" ] || [ "$b" = "$1" ] || [ "$c" = "$1" ] || [ "$d" = "$1" ]; } && return 0; break ;;',
  "      esac",
  '    done 2>/dev/null < "$f"',
  "  done",
  "  return 1",
  "}",
  // No /proc to read: nothing can be told, which must never read as "none left".
  "[ -r /proc/self/status ] || exit 3",
].join("\n");
/**
 * Kills every process of the slot's uid, as that uid (R-08), then checks that none is left.
 * `kill -9 -1` reaches every process the caller may signal except itself, so a double fork or
 * `setsid` does not escape it. Its exit status cannot say whether anything was left: the kernel
 * answers success while any other process exists in the PID namespace, signalled or not (found
 * while fixing foundation review M1), so `left` asks /proc. Argument: the uid.
 */
export const KILL_SCRIPT = `${LEFT_FN}
i=0
while [ $i -lt 20 ]; do
  kill -9 -1 2>/dev/null
  left "$1" || exit 0
  i=$((i+1)); sleep 0.1
done
exit 1`;
/**
 * The same, gently first (review N2: a space's run user once its last run has ended): SIGTERM to
 * every process of the uid, up to `$2` tenths of a second for them to go, then KILL_SCRIPT's loop.
 * The grace loop only ever ends early, never the script: SIGKILL is always sent at least once. A
 * process its own uid cannot see (not dumpable, under ProtectProc=invisible) would otherwise
 * ignore SIGTERM, read as "nothing left" and survive a sweep reported as confirmed (re-check 3 M1).
 * Arguments: the uid, the grace in tenths of a second.
 */
export const STOP_SCRIPT = `${LEFT_FN}
kill -15 -1 2>/dev/null
i=0
while [ $i -lt "$2" ]; do
  left "$1" || break
  i=$((i+1)); sleep 0.1
done
i=0
while [ $i -lt 20 ]; do
  kill -9 -1 2>/dev/null
  left "$1" || exit 0
  i=$((i+1)); sleep 0.1
done
exit 1`;
/**
 * Whether any process of the uid is left, asked as that uid (LEFT_FN). A word on stdout, because
 * setpriv failing also exits non-zero, and that must not read as "nothing is left".
 */
export const BUSY_SCRIPT = `${LEFT_FN}
if left "$1"; then echo busy; else echo free; fi`;

/**
 * Node 26 ships no corepack, so pnpm is installed once by a privileged step, where a slot can run
 * it and never write it: the image runs `npm install -g` with the version from package.json's
 * packageManager, the plain host's operator does the same (deploy/homelab/README.md). By default a
 * slot downloads no pnpm (sandboxEnv); a repo can change that default, and the wall is the slot uid
 * and the egress filter, not this binary. This file only stands last on the PATH so that a host
 * without pnpm fails with a sentence instead of `pnpm: not found`.
 */
export const SHIM = `#!/bin/sh
# polvo sandbox: found only when no pnpm is installed on this host. Written by polvo-api.
echo "polvo sandbox: pnpm is not installed on this host; an admin installs it once with npm install -g (deploy/homelab/README.md, Sandboxed checks)" >&2
exit 127
`;
