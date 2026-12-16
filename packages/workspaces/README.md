# @polvo/workspaces

Git and filesystem for workspaces, session checkouts, agent memory and attachments (architecture
section 6). No database and no secrets store: imports `@polvo/kernel` (`Logger`, and `Launcher`
from `@polvo/kernel/harness`) and `@polvo/base`; the engine passes paths, the harness user and,
for one call at a time, a decrypted credential.

```ts
import { createWorkspaces, makeSlug } from "@polvo/workspaces";

const ws = createWorkspaces({ dataDir: "/var/lib/polvo", knownHostsFile: "/var/lib/polvo/known_hosts" });
```

## Functions

`createWorkspaces(options)` returns the object below. Every path must sit inside `dataDir` when it is
set. Errors are `WorkspaceError` with a `code` (`confinement`, `notfound`, `busy`, `refused`, `ci`,
`config`, `conflict`, `base`, `empty`, `toolarge`, `sensitive`, `diverged`, `unsupported`, `git`). A
`WorkspaceError` thrown for a caught failure carries it as `cause`.

Two options are worth knowing (the full list is `WorkspacesOptions` in `src/types.ts`):

- `log` (optional, a kernel `Logger`): where handled failures go, such as a best-effort cleanup
  that left a folder behind or a GitHub call that answered `failed`. Default: nothing is logged;
  the API passes its logger (area `workspaces`).
- `allowLoopbackHttp: { base }` (dev and test only): remotes under a loopback `http://` base (a
  fake GitHub) may use plain http. The package reads no environment: the caller decides when to
  pass it. The API passes it only outside production, from `POLVO_GITHUB_GIT_BASE`. The base must
  still be a loopback address with no credentials.

### Mirrors (6.1)

| Function | What it does |
| --- | --- |
| `createMirror({ source, mirrorPath, gid, auth?, onProgress? })` | Bare mirror of a local path (`git clone --bare --no-local`, read-only on the owner's repo) or a clone URL. Returns `{ defaultBranch, remoteUrl }`; `remoteUrl` is the path repo's `origin` with user-info stripped. |
| `updateBase({ mirrorPath, auth? })` | "Update base": fetch `+refs/heads/*` from origin, except `agent/*`. |
| `removeMirror(mirrorPath)` | Delete a bare mirror. |

### Checkouts (6.2) and threads

| Function | What it does |
| --- | --- |
| `createCheckout({ mirrorPath, checkoutPath, baseBranch, slug, runAs, gid?, memory?, from? })` | Creates `agent/<slug>` in the mirror at the base tip, then, as the harness user, `git clone --shared --no-checkout` + `checkout -b`. Lays out `.polvo/{attachments,scratch,memory}` and links memory. Returns `{ branch, baseSha, checkoutPath }`. With `from: { branch }` (an `agent/` branch of the same mirror, else `refused`; missing: `notfound`) the new branch starts at that branch's tip, and `baseSha` is that tip: a child cut from its lead. |
| `createScratch({ path, gid, runAs?, memory? })` | Scratch folder for a chat with no workspace: same layout, no `.git` (WS-6). |
| `ensureAgentDir({ home, agentSlug, runAs, gid })` | The agent's own folder in the space's harness HOME, `<home>/agents/<agentSlug>`, made if missing as the harness user (`2770` with isolation) and returned; a link or a file in its place is refused. The HOME itself is unchanged: the harness CLIs' sign-ins, settings and caches stay one set per space. Tidiness, not a wall: every agent of a space runs as the same user and can open the other agents' folders here. An agent's private folder is its memory folder. |
| `linkMemory({ path, agentSlug, memoryDir, knowledgeDir?, runAs })` | (Re)create `.polvo/memory/<agent>`, and `.polvo/memory/_shared` when `knowledgeDir` is given, in a checkout or scratch folder. |
| `isClean(ref)` | The working tree equals the branch tip (ignoring `.polvo/`) and nothing was skipped. |
| `behind({ mirrorPath, baseBranch, baseSha })` | Commits the base branch gained since `baseSha`, as the mirror knows it (call `updateBase` first). Null when either is unknown. |
| `syncToBase(ref, baseBranch, { author? })` | "Fetch and sync", inside the copy's lock. Unsaved changes: `unsaved`; a rewritten base: `diverged`; nothing changes. A copy with nothing of its own, or whose kept commits already landed in the base (merge, squash or rebase), moves to the base tip (`landed: true` for the latter, which also forgets the remote name and a pending merge). Kept commits that did not land, with `author`: the base tip is merged in (trial merge with `merge-tree --write-tree`; files first as the harness user, then a merge commit by `author` with the branch tip and the base tip as parents, `update-ref` guarded by the old tip, then the copy's HEAD): `{ status: "synced", baseSha, tipSha, merged: true }`. The caller stores the new `baseSha`; the remote name is kept, so the next push fast-forwards the same pull request. A merge that would conflict: `{ status: "conflicts", conflicts }`, nothing changed. Without `author`: `kept_changes`. |
| `carryCheckout(ref)` | For the next segment of a thread: folds agent commits, returns `{ checkout, clean, folded }`. The engine decides whether to continue in it or start fresh. |
| `listStale({ roots, days?, now? })` | Folders with no activity for N days (default 14). Report only (WS-8). |
| `removeDirectory({ path, runAs })` | Remove a scratch folder or an orphaned checkout directory. Touches no branch. |

`makeSlug(title)` builds a slug (`<slugified-title>-<6 hex>`). A `CheckoutRef` is
`{ mirrorPath, checkoutPath, branch, baseSha, runAs }`.

### Session actions (6.3)

| Function | What it does |
| --- | --- |
| `status(ref)` | `{ clean, tipSha, baseSha, appCommits, stat, skipped }`. |
| `hasUnsavedWork(ref)` | Uncommitted changes or app commits on the branch. |
| `diff(ref)` | `{ stat, patches, skipped, truncated }` against the branch tip. Sensitive files listed with `hidden: true`, no patch. Patches capped per file (`maxPatchBytes`), per diff (`maxDiffBytes`) and by count (`maxPatchFiles`). |
| `diffFile(ref, path)` | One file's patch. Sensitive paths are refused. |
| `commit(ref, { message, author, committer? }, { lease? })` | Commits the tree minus sensitive files onto the branch in the mirror, as the owner, then moves the checkout to the new commit as the harness user. `{ sha \| null, stat, skipped, skippedFiles, checkoutSynced }`. With the holding run's `lease` it runs during that run. |
| `foldAgentCommits(ref)` | At run end: HEAD back on the app's tip, the agent's commits become uncommitted changes (CHAT-25). Waits first for leased actions on the checkout. `{ folded, commits }`. |
| `adoptAgentCommits(ref, { lease? })` | Computer runs, in place of the fold (agent-computer design 8.2): the agent's commits go into the mirror and `agent/<slug>` moves to the checkout's HEAD. `{ adopted, commits, rewritten, tipSha }`. A HEAD that does not descend from the old tip keeps the old tip as `refs/polvo/prev/<slug>/<n>` (`rewritten: true`). HEAD left on another branch is pointed back at `agent/<slug>`. Throws `refused` when HEAD does not descend from `baseSha`, `toolarge` over `maxAdoptBytes` (default 64 MB packed), `confinement` for a planted alternates file. With `lease` it runs as a leased action during the run; without, call it at run end while holding the lease. |
| `configureRemote(ref, { remoteUrl })` | Computer runs (design 3.4), as the harness user, idempotent: `origin` becomes `remoteUrl` (https, no credential; ssh is refused) with the normal fetch refspec, an agent-set `pushurl`, `uploadpack` or `receivepack` is removed, and `branch.agent/<slug>.merge` is `refs/heads/polvo/<slug>`. Skip it for a folder with no remote. |
| `discard(ref, { force? })` | Without `force`, `{ needsConfirm: true }` when there is unsaved work. Otherwise removes the checkout, the mirror branch and a pending merge. |
| `push(ref, { remoteUrl, auth?, baseBranch?, remoteBranch?, createOnly? })` | Push `agent/<slug>` from the mirror: no `+`, never the base, nothing when there are no app commits, never CI configuration. `remoteBranch` (an `agent/*` or `polvo/<slug>` name, at most 60 characters, checked by `assertRemoteBranch`) is where it lands; a name other than the branch's own is remembered (`remoteBranchOf(ref)`) so a later push updates the same pull request. `createOnly` pushes with `--force-with-lease=refs/heads/<name>:` (the ref must not exist); a taken name throws `stale`. A push the remote refuses as not a fast-forward (its branch has commits this one does not) throws `diverged`, naming the branch; the same push can never go through, and nothing is forced. Answers `{ sha, remoteBranch }`. |
| `openPr({ remoteUrl, base, branch, title, body, token })` | GitHub REST PR, or the existing one on 422, or the compare URL. `compareUrl` is null for non-GitHub remotes. |

### Concurrency (6.6)

| Function | What it does |
| --- | --- |
| `acquireRun(checkoutPath)` | Hold a checkout for one harness process; returns `release()`, the run's **lease**. Waits for an action in progress. |
| `revokeLease(checkoutPath, lease)` | The run holding `lease` is ending: no leased action starts on the checkout from now on, though the checkout stays held until the lease is called. One already past its check finishes, and `settle` waits for it. A later run's lease is left alone. The runner calls it as soon as a run starts ending. |
| `isRunning(checkoutPath)` | A run holds or waits for the checkout. |

`commit`, `discard`, `carryCheckout`, `push`, `mergeInto`, `takeConflicts`, `finishMerge` and
`removeChild` throw `busy` while a run holds the checkout and are serialized with each other.
`status`, `diff` and `diffFile` only read and are allowed during a run. Mirror operations take one
mutex per mirror; memory commits one per memory repository. `KeyedMutex` and `CheckoutLocks` are
exported.

**The lease** (orchestration design 2.1, 7.1). `commit`, `mergeInto`, `takeConflicts` and
`finishMerge` take an optional last argument `{ lease }`: with the function `acquireRun` returned
to the run that holds the checkout, they run during that run (a host tool call of the run);
any other lease throws `busy`. Leased actions are serialized per checkout by a second mutex and
re-check the holder once they have it. Calling the lease clears the holder at once (no new leased
action starts; one queued throws `busy`), then releases the checkout only after the leased action
in flight finished; `isRunning` stays true until then. `CheckoutLocks.action(key, fn, { lease })`,
`CheckoutLocks.revoke(key, lease)` and `CheckoutLocks.settle(key)` (resolves when no leased action
runs or waits) are the building blocks. `discard`, `push`, `syncToBase`, `carryCheckout` and `removeChild` take no lease: they are
never called inside a run.

### Folder guards (`guard.ts`)

| Function | What it does |
| --- | --- |
| `guardFolder(ref)` | The checkout's files now, for a run that must change nothing (the engine's writeup ask on a harness that writes without asking). Returns `{ dir, before, changed(), restore(), close() }`. Throws `refused`, and keeps nothing, when a file cannot be taken (over `maxFileBytes`, another owner's, a nested repository). Call it under the run lease. |
| `changed()` | The paths that differ from `before` now (plus `(the branch tip)` when the mirror's branch moved); empty when the folder is as it was. |
| `restore()` | Puts back every path that differs, then checks again. Throws when that cannot be done or proven; the folder is then left as it is. |
| `close()` | Removes `dir`, the store holding the files from before. Skip it after a failed restore, so the files can still be recovered. |

The state is the bytes of every tracked and untracked file, minus ignored files and polvo's own
(`POLVO_EXCLUDES`), staged by the host with the same snapshot code as `status` into an index and
an object store of the guard's own: a bare repository in `<mirror>/polvo/guard/<random>` (0700
folder), whose `objects/info/alternates` borrows the mirror's objects for the tip and whose
`info/attributes` (`* -text -crlf -eol -filter -ident -working-tree-encoding`, above any
`.gitattributes`) turns every conversion off, so a blob is the file's exact bytes. The checkout's
`.git` is not read or written; its index and HEAD are not compared. `restore` touches only the
paths `diff-tree` lists between the two states, as the harness user: what was not there first
(`rm -f`), then each file back through a new file beside it (`tee`, `chmod +x` for 100755, `ln -s`
for a link) renamed over the path (`mv -f`), after removing a link or an empty folder in its place.
It refuses, before writing anything, when the branch moved, a changed file cannot be taken, a path
is a submodule, a path's folder resolves (links followed) outside the checkout (a folder swapped
for a link), or more than 500 paths changed. Empty folders the run made are left.

### Merges between chats (orchestration design 7)

Branch names must be `agent/*` (else `refused`); a missing branch is `notfound`. The host runs git
against the mirror, and changes a copy's files and `.git` only with plumbing as the harness user.

| Function | What it does |
| --- | --- |
| `tryMerge({ mirrorPath, from, into })` | Trial merge with `git merge-tree --write-tree`. Changes nothing (no ref, no copy). `{ upToDate, clean, conflicts, tree, mergeBase, fromTip, intoTip, stat }`; `conflicts` sorted. `stat` is `from` against the merge base with `--no-renames`: `{ files, additions, deletions, paths, packageScriptsChanged, symlinks }`. A rename counts as a deletion plus an addition (both paths, every line); a binary file is a file with 0 lines. `symlinks` lists the paths that are a symbolic link on `from`'s side (new mode 120000, `git diff --raw`), sorted: a link named `.github` or `.husky` would hide what is under it from path rules. |
| `divergence({ mirrorPath, from, into })` | `{ ahead, behind }`: commits `from` has that `into` lacks, and the reverse. `into` may also be the base branch. |
| `mergeInto({ from, into: CheckoutRef, message, author, expect? }, { lease? })` | Inside the copy's lock: the copy's HEAD must be its branch tip (`refused`, "commit this copy first"); `expect` tips that moved: `stale`; not clean: `conflict` with the paths; up to date: returns the tip. Then moves the copy's files first (`read-tree -m -u`, as the harness user; an unsaved edit in the way: `refused`, nothing changed), then a merge commit (always two parents) and `update-ref` guarded by the old tip, then the copy's HEAD. `{ sha, fromTip, checkoutSynced }`. Serves a child into its lead and a lead into its child (sync). |
| `takeConflicts({ from, into }, { lease? })` | Writes a conflicted merge into the copy as unsaved changes, with markers. Records the pending merge in `<mirror>/polvo/merge/<slug>` first with `written: false`, moves the files, resets the copy's index to HEAD, then marks it `written: true`. No ref changes. Refuses (`refused`) when a merge is already pending or nothing conflicts. `{ conflicts, fromTip }`. |
| `pendingMerge(ref)` | The pending merge (`{ from, fromTip, paths, written }`) or null. Takes no lock. `written: false` means an interrupted `takeConflicts`; an unreadable file reads as one. |
| `dropPendingMerge(ref)` | Deletes the pending merge (for an interrupted one). Takes no lock. |
| `finishMerge(into, { message, author }, { lease? })` | No pending merge: `notfound`; `written: false`: `stale`. A conflicted path still holding a line that starts with `<<<<<<< ` or `>>>>>>> `: `conflict` naming the paths (read with `lstat`, never through a symlink; binary and non-regular files skipped). Else commits the copy as `commit` does, with the pending `fromTip` as second parent, also when the tree is unchanged, and deletes the pending merge. `{ sha, checkoutSynced }`. |
| `removeChild(ref, { keepBranch: true } \| { mergedInto })` | Inside the copy's lock, no lease (`busy` during a run): removes the copy, its host index and its pending merge. Without `keepBranch`, the branch must be contained in `mergedInto` (else `refused`, and nothing is removed), then it is deleted. |
| `assertGit(min?)` | `{ version }`, or `unsupported` below `min` (default 2.38.0): `Polvo needs git 2.38 or newer (found X). Merging children uses "git merge-tree --write-tree".` Also exported as a function, with the pure `checkGitVersion(output, min?)`. |

A normal `commit` while a merge is pending has one parent; the merge can still be finished later.
Before moving a copy's files the host refreshes the copy's index (`update-index -q --refresh`, as
the harness user): after a host commit its entries carry no stat data and `read-tree` would call
every such file changed. Like `read-tree -u`, the refresh may run a clean filter the agent
configured in its own `.git/config`, as the harness user only.

### Folder trees (`tree.ts`)

Read-only, for the Folders tab: a folder's files at one commit of its host-owned mirror, read with
git plumbing only. No path of the owner's folder or of a checkout is opened.

| Function | What it does |
| --- | --- |
| `listTree({ mirrorPath, rev, path, max? })` | Entries of directory `path` (`""` is the root) at `rev` (a full sha or a branch name): `{ sha, path, entries, total, truncated }`. Each entry is `{ name, path, kind: "folder" \| "file" \| "link" \| "submodule", bytes, sensitive }`; `bytes` is for files and links only; `sensitive` is `isHidden(path)`. Folders first, then by name in code-point order; at most `max` (default 500, `TREE_LIST_MAX_ENTRIES`), `total` counts all. Throws `notfound`, or `refused` with message `not_a_folder`. |
| `readBlob({ mirrorPath, rev, path, maxBytes, sniffBytes? })` | One file at `rev`: `{ kind, bytes, sha, data? }`. `kind`: `link`, `submodule`, `hidden` (sensitive path) and `too_large` (over `maxBytes`) are answered from the tree listing and the blob is never read. Otherwise `data` holds the bytes and `kind` is `binary` when a NUL is in the first `sniffBytes` (default 8 KiB), else `text`; the caller sniffs an image from a `binary`. Throws `notfound`, or `refused` with message `not_a_file`. |

Safety notes:

- `rev` is a 40 or 64 hex sha or a branch name that passes `isBranchName` (never option-like); it
  is resolved once to a commit sha (`refs/heads/<branch>` for a name), and every later read uses
  that sha. Anything else is `confinement`.
- A path is parsed by one function in `tree.ts`: at most 4096 characters, no NUL, backslash,
  leading `/` or `-`, and no empty, `.` or `..` segment (so no trailing `/` either), else
  `confinement`. Dot-names are tracked repository content and are allowed. The path only ever
  reaches git as `<sha>:<path>`.
- The mirror goes through `mirrorOf` (a real directory inside the data directory, never a link)
  and git through `hostGit` (hardened env). Symlinks and submodules are tree entries that are
  never followed or read, and a path that passes through one is `notfound`.
- Size is known from the listing before any read; a blob is read by the object id the listing
  gave, with git's output capped at size + 1. Sensitive paths are listed and never read.

### Folders on disk (`disk-tree.ts`, `disk-git.ts`)

Read-only, for the Folders tab: the owner's own folder as it is on disk, with its git state. Nothing
is written there and nothing is fetched. `root` is always what `diskRoot` returned.

| Function | What it does |
| --- | --- |
| `diskRoot(sourcePath)` | `realpath` of an existing, readable directory that is not `/` (a link to a real directory resolves). Else `notfound` or `confinement`. |
| `listDisk({ root, path, max? })` | Entries of directory `path` (`""` is the root): `{ path, entries, total, truncated }`, entry `{ name, path, kind: "folder" \| "file" \| "link" \| "other", bytes, sensitive }`. Folders first, then code-point order, at most `max` (default 500, `DISK_LIST_MAX_ENTRIES`). `.git` is never listed. Throws `notfound`, `refused` (`not_a_folder`, `link`, `other_device`). |
| `readDisk({ root, path, maxBytes, sniffBytes? })` | One file: `{ kind, bytes, data? }`. `link`, `other` (FIFO, socket, device), `hidden` (sensitive, `.env*` included) and `too_large` are answered without reading (a file that grows is cut at `maxBytes + 1`). Else `binary` (a NUL in the first 8 KiB) or `text`. Throws `notfound`, `refused` (`not_a_file`, `changed`, `link`, `other_device`). |
| `openDiskImage({ root, path, maxBytes })` | As `readDisk`, answering `{ kind: "image", mime, bytes, data }` by magic bytes (PNG, JPEG, GIF, WebP; never SVG), else `not_image` or the kinds above. |
| `gitStatus({ root })` | `{ summary, byPath, partial }` or null (not a repository): `summary` is `{ branch (null: detached), head (null: no commit), upstream, ahead, behind (null without upstream), changed, untracked, conflicted, partial }`; `byPath` maps a changed path to `modified`, `added`, `deleted`, `untracked` or `conflicted` (a rename counts as `modified` at its new path). Ahead/behind are as of the owner's last fetch. |
| `checkIgnored({ root, paths })` | The subset of `paths` the folder's ignore rules ignore (tracked files are not). |
| `headBlob({ root, path, maxBytes })` | A file as `HEAD` has it (a deleted file's last version): `{ kind: "text" \| "binary" \| "too_large" \| "hidden" \| "submodule", bytes, data? }`, or null (no commit, no such blob, not a repository). |

Safety notes:

- A path is parsed by one function (`parseDiskPath`, the rules of `tree.ts`) and walked segment by
  segment with `lstat`: a link segment is refused, so is a segment on another device (no crossing
  mounts), and `.git` is refused at any depth. A link at the end is listed as `link`, never followed.
- A file is opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`; the handle's `fstat` must be a regular file
  with the `lstat`'s dev and ino (a swap between check and open is `refused("changed")`), the real
  path must still be inside the root, and at most cap + 1 bytes are read. The open's `O_NOFOLLOW`
  covers the last segment only; a directory swapped for a link after the walk is caught by the
  containment check, not by the open (a residual window an owner-run attacker would need to win).
- Sensitive paths (`isHidden`) are listed and never opened; FIFOs, sockets and devices are listed as
  `other` and never opened.
- git runs through `hostGit` only (hardened env: no config, hooks, fsmonitor, pager or prompt), with
  `<root>/.git` as git dir and `<root>` as work tree, so it never finds a repository upward, plus
  `--no-optional-locks` (status does not refresh the index), `core.untrackedCache=false` and
  `safe.directory=<root>`. A `.git` that is a file or a link (a linked worktree) answers null.
- The argv is fixed and no path is ever an argv element: `check-ignore -z --stdin` and `cat-file
  --batch-check` / `--batch` read names from stdin. `status` is capped at 8 MiB and 10 s
  (`partial: true`, the statuses so far are kept).
- Residual, git's own behaviour: a clean filter the owner put in that repository's `.git/config` may
  run during `status`. A symlink in `HEAD` reads as its target text.

### Memory (6.4) and attachments (6.7)

| Function | What it does |
| --- | --- |
| `ensureMemory({ root, agentSlug, gid, runAs? })` | `root` (`$DATA/memory/<spaceHex>`) is a git repo whose `.git` is host-only (0700); `root/<agent>` is the agent's folder and `root/_shared` the space's shared one (both group-writable). An empty `root/<agent>/MEMORY.md` is created as `runAs` when there is none (never overwritten; a link there is left alone); `_shared` gets no `INDEX.md`. Returns `{ dir, knowledgeDir }`. |
| `commitMemory({ root, message?, runAs?, folders? })` | Commit what changed after a run; with `folders` (top-level names: the run's agent folder and `_shared`) only those. An empty `<agent>/MEMORY.md` the last commit does not have (the seed) is left out. `{ sha \| null, files, skipped }`. |
| `readMemoryIndex({ dir, runAs, file?, maxLines?, maxBytes? })` | The head of `MEMORY.md` (or `file`) in `dir`, cut on a line at 500 lines or 70 KB by default, read as `runAs` (or with `O_NOFOLLOW` and a regular-file check without one). `{ text, truncated, totalLines, totalBytes }`, or null when missing, blank, a link or not a regular file. |
| `readMemoryLog({ dir, runAs, maxLines?, mask?, now? })` | The last lines of the agent's daily log, `log/YYYY-MM-DD.md` in `dir` (#679, `memory-log.ts`): the last `maxLines` (15) non-blank lines of the newest day, filled from the days before it, oldest first, each `{ date, text }` with its file's day. Only regular files named for a real date count (`memoryLogDate`), and none for a day later than the day after `now` (default the host's clock, UTC); only `log/` is walked, when it is a real folder on the memory folder's file system, as `listMemoryFiles` walks (no link followed, one file system, no dot-names or sensitive paths; a walk a bound stopped is logged), and each file read from its end as `runAs` (`tail`), or by the host with `O_NOFOLLOW` at its own real path without one. At most `MEMORY_LOG_MAX_FILES` (15) files and `MEMORY_LOG_READ_BYTES` (32 KB) of each; `mask` (the engine's redactor) sees each file's text as read, whole, before it is split into lines; a line is then cut at `MEMORY_LOG_LINE_CHARS` (500) and marked ` [cut]`; a file with a NUL anywhere in what is read is skipped. `[]` when there is no log. |
| `memoryChanges({ root, dir, sha })` | What memory commit `sha` changed in the agent folder `dir`: `{ stat, patches, total, truncated }`, paths relative to the folder. At most 200 files listed; patches capped like `rangeDiff`; sensitive and binary files have no patch. Reads the host-owned history only. |
| `undoMemory({ root, dir, sha, runAs, message? })` | Undo that change as a new commit (a revert merged onto the folder as it is now; other folders untouched). Files are written back as `runAs`. `{ ok: true, sha, files }`, or `{ ok: false, reason: "conflict" \| "nothing", files }` with nothing written. |
| `listMemory({ dir, runAs, maxFiles?, order?, first?, aside? })` | The agent folder's regular files (path, bytes, modified time), at most 2000; links never followed. Sorted by path, or with `order: "newest"` the file at `first` then the most recently changed, chosen from every file the walk found. Walked as `runAs` (GNU `find -P -xdev`), or by the host with `lstat` without one. `{ files, totalFiles, totalBytes, truncated, partial, aside? }`; `partial`: the walk stopped early, so the totals count only what it saw. With `aside` (a path predicate, such as `memoryLogDate(p) !== null`), the files it matches are left out of `files` and the totals and returned in `aside`, by path. |
| `memoryTree({ root, dir, message? })` | Commits what is uncommitted in the agent folder `dir`, alone (as `commitMemory` with `folders: [dir]`), then answers `{ commit, tree }`: the last commit and the folder's tree in it, `tree` null for a folder with no committed file. An agent merge compares trees to see whether a folder changed since its draft, and restores to `commit`. A link or a file in place of `dir` is refused (`confinement`). |
| `copyMemory({ root, dir, to, runAs })` | Copies the agent folder `dir` into `to` (a draft chat's folder: inside the data folder, outside the memory root), replacing what is there. Regular files only: links, dot-entries, sensitive paths (`isHidden`) and files `runAs` does not own are skipped and counted. `{ files, skipped }`. The folder is walked as `runAs` (GNU `find -P -xdev`, `lstat` without one), staged by the host's git into an index of its own (as a memory commit reads it) and written as `runAs`, never following a link. At most 2000 files and 50 MB (`MEMORY_MERGE_MAX_FILES`, `MEMORY_MERGE_MAX_BYTES`, also for `replaceMemory`): past either, `toolarge` with nothing written. |
| `replaceMemory({ root, dir, from, runAs, message })` | Makes the agent folder `dir` hold exactly the regular files under `from` (the same skips; what else is in `dir`, dot-entries and links included, goes), then commits that folder alone. `{ sha \| null, files, skipped }`, `sha` null when the folder already held exactly that. Refused when `from` has no `MEMORY.md` (`refused`). |
| `restoreMemory({ root, dir, commit, runAs, message? })` | Makes the agent folder `dir` hold exactly what it held at `commit`, as a new commit of that folder alone; the history is never rewritten. `{ sha \| null, files }`. An unknown `commit` is `notfound`. |
| `listMemoryFiles({ roots, runAs }, path)` | For a voice call's talker and the Folders tab (`memory-files.ts`, where every path rule lives). `roots`: named folders (`memory`: the agent's, `shared`: the space's `_shared`); a path is `<root>/<names>`, empty for the roots. A folder's entries, folders first, at most 200 (`total`, `truncated`). Refused (`{ ok: false, reason }`, never thrown): `..`, an absolute path, a backslash or NUL, a dot-name at any depth, a sensitive path (`isHidden`), a link (`not_allowed`); missing (`not_found`); a file (`not_a_folder`). A root that is a link or outside the data folder throws `confinement`. The walk never follows a link and skips dot-entries: GNU `find -P -xdev` as `runAs`, or `lstat` by the host without one; at most 20,000 entries, 10 s |
| `readMemoryFile({ roots, runAs }, path)` | The head of a regular file the walk saw, at most 256 KB, cut back to a whole character: `{ ok, path, text, raw, truncated, bytes, version, readOnly }`, `raw` the bytes as read (at most 256 KB and one), `version` the sha256 hex of the bytes read when a save may replace them, else null with `readOnly` saying why: `too_large` (the read is cut), `encoding` (not valid UTF-8, so the text is not the bytes), `line_endings` (a carriage return: a browser's text box would turn CRLF into LF). Read as `runAs` (`head -c`), or with `O_NOFOLLOW` by the host. Refused as above, and `not_a_file`, `binary` (a NUL in the first 8 KB), `unreadable` (the run user cannot read it) |
| `writeMemoryFile({ roots, runAs }, path, text, version)` | For the Folders tab's owner: replaces a regular text file the walk saw with `text` (at most `MEMORY_WRITE_MAX_BYTES`, 256 KB of UTF-8), only while its bytes still hash to `version`. `{ ok, path, bytes, version }` with the new version. Never makes a file. Written as `runAs` (`mktemp` makes a dot-named file beside it, mode 0600, `tee` fills it, `chmod` gives it the old mode, `mv -f -T` puts it over the file), or by the host with an exclusive 0600 file chmod-ed and renamed over it. A save replaces the file, it does not write into it: a hard link to the old file keeps the old content. Before it, the save removes new files that killed saves left in that folder (`.polvo-edit-` and 12 letters or digits, regular files, older than 10 minutes). Refused as a read, and `conflict` (changed since), `too_large` (the text, or a file a read shows cut), `binary` (the text holds a NUL), `encoding` and `line_endings` (as `readOnly`), `is_root`, `not_allowed` (on another file system than its root), `unwritable` (the run user could not write it) |
| `deleteMemoryPath({ roots, runAs }, path)` | For the Folders tab's owner: removes a file, or a folder and everything in it, the walk saw inside a root: `{ ok, path, kind }`. A folder holding anything the owner is not shown (a dot-name, a sensitive path, a link, a FIFO or device, at any depth: the walk, then `find -P -xdev` as `runAs` for the dot-names it skips) is `has_hidden`, and so is one holding a folder that cannot be read or a mount point (an entry on another device than the root, which the walk never enters); a folder in a walk that hit its bound is `too_many`. A target on another file system than its root is `not_allowed`. As `runAs` (`rm -f`, `rm -rf --one-file-system`), or by the host after checking the path is still its own real path. Refused as a read, and `is_root`, `has_hidden`, `too_many`, `unwritable` |
| `searchMemoryFiles({ roots, runAs }, query, path?, maxHits?, { mask }?)` | Lines containing `query` (plain text, any ASCII case, at most 200 characters) in the text files under `path` (empty: every root): `{ ok, hits: [{ path, line, text }], truncated }`, at most 50 hits, 10 per file, each line cut at 300 characters. With `mask` (the engine's redactor, which must keep line breaks), each hit file's text is read again and masked whole, and the hit lines are taken from it before they are cut. GNU `grep -r` as `runAs`, run in the folder searched on the plain names the walk found in it, so a data directory under a dot-folder is still searched (links met on the way not followed; dot-names, binary files and sensitive paths left out), or the walk's files read by the host; 10 s |
| `saveAttachment({ path, id, name, bytes, open, runAs })` | The agent's copy of an uploaded file of any type (#718), streamed from `open()` into `.polvo/attachments/<id>/<attachmentFileName(name)>` (`tee` as the harness user, its echo dropped). A regular file of that name and `bytes` already there is kept (`written: false`). The host's store (`writeAttachment`) holds the original and enforces the 50 MB cap. |
| `attachmentPromptLine(relPaths)` | The prompt's last line listing them. |

Pure helpers: `slugify` (re-exported from `@polvo/base`), `isSensitivePath`, `ciConfigPaths`,
`assertPushable`, `pushRefspec`, `classifyRemoteUrl`, `stripUserInfo`, `parseGithubRemote`,
`compareUrl`, `sniffImage`, `buildGitEnv`.

`hostGit(cwd, args, { home?, path?, timeoutMs?, ok? })` runs git in a host folder that is neither a
mirror nor a checkout (the owner's project folder, a new empty project), with the same hardened env
as every other git call here: no system or global config, no hooks, no prompt. `home` and `path`
replace `HOME` and `PATH` so git is found where the host has it; git is looked up on that `PATH`
before the start, because the launcher refuses a bare program name when `PATH` reaches into
`HOME`. An exit code not in `ok`
(default `[0]`) throws `WorkspaceError("git")`. The API's settings routes use it
(`apps/api/src/modules/settings/folders.ts`) with the host's `HOME` and `PATH` from its config.

## Security notes

**A checkout's `.git` belongs to the agent.** The host never runs git there as itself.

- To read a checkout, the host runs git against the **mirror** with the checkout as work tree
  (`--git-dir=<mirror> --work-tree=<checkout>`) and an index the host keeps in
  `<mirror>/polvo/index/<slug>` (0700). Config, hooks and attributes drivers come from the mirror,
  which the host owns. Commits are built with `write-tree` + `commit-tree` + `update-ref` in the
  mirror.
- To change the checkout's `.git` (move HEAD after a commit, fold agent commits), the host runs
  **plumbing only** (`symbolic-ref`, `update-ref`, `read-tree`, `rev-parse`, `rev-list`) **as the
  harness user**. Plumbing runs no filters; hooks and fsmonitor are off by config. A `.git` that is a
  file or symlink is refused.
- Writes inside an agent-writable folder (`.polvo/` dirs, the memory link, attachments) run as the
  harness user. With `runAs: null` the attachment writer refuses symlinks on the way and opens the
  file with `O_NOFOLLOW`.
- Every git and file command starts through the launcher (`launcher.exec` from
  `@polvo/kernel/harness`; the bound one, or the `launcher` option of `createWorkspaces`), as the
  harness user when `runAs` is set and as the app otherwise. The launcher holds the harness user
  for the command's life, so the engine's sweep of a space's run user never stops it. Each command
  leads its own process group: at its timeout (60 s by default), past its stdout cap (64 MB by
  default) and when it exits, the whole group is killed, so nothing a command left in the
  background outlives it.
- Every git child gets an env built from scratch (never `process.env`): `GIT_CONFIG_GLOBAL=/dev/null`,
  `GIT_CONFIG_NOSYSTEM`, `GIT_ATTR_NOSYSTEM`, no prompts, `GIT_ASKPASS`/`GIT_SSH_COMMAND` set to
  `false` unless a credential is in use, `GIT_PAGER=cat`, `GIT_EDITOR=false`,
  `GIT_NO_REPLACE_OBJECTS`, `GIT_GRAFT_FILE=/dev/null` (a planted `.git/info/grafts` is never
  read), `GIT_NO_LAZY_FETCH`. Command-scope config (it beats repository config)
  sets `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `core.pager`, `core.editor`,
  `core.sshCommand`, `core.askPass`, `credential.helper=` (empty: clears helpers),
  `core.alternateRefsCommand`, `core.commitGraph=false` (a forged commit-graph file would set a
  commit's parents), `gpg.program`, no signing, `gc.auto=0`, no submodule recursion,
  `protocol.allow=never` with only the protocols the call needs, and `safe.directory` for exactly the
  paths involved. Diffs use `--no-ext-diff --no-textconv`; paths go to git as `:(literal)` pathspecs
  or NUL-separated stdin, never as options.
- Snapshots skip, and report in `skipped`: files over `maxFileBytes`, untracked nested repositories
  (an agent's `git init`; adding one fails or records a gitlink), and, when `runAs` is set, files not
  owned by the harness uid (a hard link to a file the agent could not read itself; the host must not
  read it for the agent). Symlinks are recorded as links; targets are never read.
- Sensitive files (`.env*`, `*.pem`, `*.key`, `id_*`, `.netrc`, `credentials*`, plus the
  redactor's rule) are listed but never shown and never committed. Their content does reach the
  mirror's object store as an unreachable blob during a diff; it is never pushed.
- Credentials: a token goes through a temporary askpass script in a 0700 temp dir, with the token in
  the child's env (not argv, not the script). An ssh key goes to a 0600 temp file, `ssh -F /dev/null
  -o IdentitiesOnly=yes -o BatchMode=yes`, host keys from the credential (`StrictHostKeyChecking=yes`)
  or a TOFU `knownHostsFile`. Both are removed after the call. URLs with user-info are refused;
  stored remote URLs have it stripped. The mirror is not writable by the harness user. A standard
  run's checkout holds no credential; a computer run's `origin` is the real remote, with no
  credential in the URL (the run's credential helper lends one, outside this package).
- Adopt (computer runs) takes objects out of the agent's `.git` without trusting it. As the harness
  user, with the hardened env: `pack-objects --revs --stdout` for HEAD minus the mirror tip and the
  base, killed past `maxAdoptBytes`. Before that the checkout's `objects/info/alternates` must name
  exactly the mirror's `objects` (read with `O_NOFOLLOW`; `objects` and `objects/info` must be real
  folders), so a planted line cannot pull in another repository's objects. As the host:
  `index-pack --stdin --strict --fsck-objects --max-input-size` into the mirror, so a malformed or
  dangling pack is refused there. Only HEAD's history is packed: other local branches, tags and
  loose objects stay in the checkout. HEAD must descend from the run's base; the branch moves with
  a guarded `update-ref --stdin` transaction that also records the old tip on a rewrite. A HEAD the
  mirror already has (another chat's branch of the same mirror) is adopted without a pack; those
  objects were readable to the agent already through alternates.
- Push: only `agent/<slug>` (to its own name or a `polvo/<slug>` one), refspec without `+`, never the base branch, refused when the branch
  changes CI configuration (`.github/`, `.gitlab-ci.yml`, ...).
- Tests in `test/attacks.test.ts` plant hooks (default dir and `core.hooksPath`), `core.fsmonitor`,
  pagers, editors, `credential.helper`, `core.sshCommand`, `core.alternateRefsCommand`, filter and
  diff drivers via `.gitattributes` and `.git/info/attributes`, `diff.external`, aliases over
  plumbing names, signing, `include.path`, a hostile host env (`GIT_DIR`, `GIT_CONFIG_PARAMETERS`,
  `GIT_CONFIG_GLOBAL`), nested repos with hostile config, a `.git` file or symlink pointing at the
  mirror, a checkout replaced by a symlink, symlinks to host files, hard links, option-like and
  pathspec-magic file names, and symlinked attachment folders. A control test shows the planted
  config does run under plain git. For adopt and `configureRemote`: the same hostile `.git`, a pack
  over the cap, a rewritten history (reset, amend), a HEAD that does not descend from the base (an
  orphan branch), other branches, tags and loose objects left out, a planted, replaced or symlinked
  alternates file, a `.git` file, a URL with a credential, an ssh URL, an agent's `pushurl`.

## Verified on this machine (macOS, git 2.50.1)

- `git clone --shared` writes `objects/info/alternates` with the mirror's absolute objects path; the
  checkout's own object store starts empty. A 30k-file repository: checkout `.git` 3.2 MB (index
  only), clone 26 ms, checkout 2.8 s. Host-side diff with a cold index 1.0 s, with the kept index
  66 ms, which is why the host index is cached per branch.
- Local clones and fetches need `protocol.file.allow=always`; with `protocol.allow=never` alone they
  fail with "transport 'file' not allowed". The package allows `file` only for those calls.
- Submodules: not initialized; the gitlink shows as an empty directory. LFS: with
  `GIT_CONFIG_GLOBAL=/dev/null` (and git-lfs not installed here) LFS files stay pointer text in the
  checkout, and committing them commits the pointers unchanged.
- A hard-linking local clone (`clone --bare <path>`) of a repository with ~30k loose objects failed
  once with "failed to copy file" and then succeeded on retry. `--no-local` (pack and copy) was used
  instead; it also never hard-links into the owner's repository.

Not verifiable here (one OS user, no `setpriv`), to check on the homelab:

- `setpriv` exists only on Linux; on macOS `runAs` must be null. The local launcher builds the
  command line (`packages/kernel/src/harness/local/privileges.ts`); its flags follow architecture
  14.2. The tests here pass `createLocalLauncher({ bins: { setpriv } })` with a stand-in that runs
  the command as the test's own user; the real drop is tested in the workspace container
  (`packages/engine/test/isolation/`).
- The harness user must pass git's ownership check: `safe.directory` for the mirror (owned by
  `polvo`) is set on every harness-user command (git 2.45.1, and 2.39.4 in the older lines, refuses
  local clones of repos owned by another user, CVE-2024-32004). Over the local transport git starts
  upload-pack without the command-scope config (`GIT_CONFIG_COUNT` is dropped from its env), so
  local clones and fetches also pass `--upload-pack="git -c safe.directory=<source> upload-pack"`
  (`uploadPackFor`), naming only the mirror or the owner's source folder. Checked in a container
  with git 2.39.5 and 2.47.3. The checkout is created by the clone as the harness user, so it owns
  its directory. The agent's own git in the checkout needs no `safe.directory`.
- The mirror must be group-readable for alternates: `core.sharedRepository=0640` and setgid dirs
  when `gid` is set (tested with the current user's group).
- The foreign-owner skip relies on `fs.protected_hardlinks=1` (default on Debian and Ubuntu): with it
  the harness user cannot hard-link files it cannot read, and the snapshot refuses any it did not
  create.

## What the engine must know

- Never `git gc --prune=now` a mirror with live checkouts. Objects checkouts borrow are reachable
  from mirror refs (`agent/<slug>` is created at the base tip), so default gc is safe; `gc.auto` is 0.
- Call `foldAgentCommits` at the end of every standard run, while holding the run lease. A
  computer run calls `adoptAgentCommits` there instead, and with the run's lease before any host
  action that reads the branch during the run; `configureRemote` at the start of each computer run.
  On `refused` (HEAD does not descend from the base) the branch stays where it was.
- `commit` may return `checkoutSynced: false` (the agent broke its `.git`): the commit is in the
  mirror; tell the owner the checkout is out of step.
- `discard` defaults to asking: pass `force: true` after the owner confirms.
- The owner pulls an agent branch from a path workspace with `git remote add polvo <mirror>` once,
  then `git fetch polvo`.
