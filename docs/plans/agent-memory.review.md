# Agent memory, phases 1 to 3 — review (Nebula)

Branch `feat/agent-memory`, diff `origin/dev...HEAD -- packages apps` (docs ignored). Read against
`agent-memory.design.md` sections 2, 5, 7 and 9 and the acceptance list of step `verify-core`.
Verified by reading the code and running the memory test files (list at the end). Anything not
proven in code or by a test run is marked **unverified**.

## Verdict

**Pass with fixes.** The reader, the injection and the history are sound: MEMORY.md is read as the
run user (or with `O_NOFOLLOW` and a regular-file check when there is none), the block is data in a
nonce-tagged frame after the redactor, the instructions are static, untrusted and summary runs get
nothing, a failed read never fails a run, undo is a new commit made of a three-way merge with every
check done before the first write, and the three routes are scoped to the caller's space with undo
for the owner only. No blockers.

Two things should be fixed before this is called done:

1. **S1** — the ACP memory rule allows unasked any edit whose *inspected* paths are inside the
   folder; paths it does not inspect (nested raw-input values such as a patch's move target, every
   diff after the first, keys like `uri`/`to`) pass. Confirmed with a throwaway test.
2. **S2** — the commit after a run snapshots the whole memory root, so a concurrent run's memory
   edits can land in another run's commit and be recorded on no run at all: no memory line, no
   undo. The owner seeing every change is the design's control (section 5, point 2).

## Acceptance check

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Block only on a segment's first run or the run after a compaction; never later turns, untrusted or summary runs | **met** | `engine/src/runs/request.ts:104` (no memory dir or `summary` → none), `:105-116` (resumed conversation only when `lastRunCompacted`), `:238` (untrusted → `memoryDir` null), `:463` (untrusted context is the time line only). Short asks pass `summary: true` (`runs/summaries.ts:292`) and make no `runs` row, so they cannot hide a compaction from `lastRunCompacted` (`db/src/repos/runs.ts:407`). Tests: `engine/test/runs/memory-index.test.ts` "first run…", "after the harness compacted…", "not read for a short ask"; `untrusted.test.ts`. Cursor has `resume: false` (`plugins/cursor/src/harness.ts:81`), so every Cursor run is a fresh conversation and carries the block every time: correct by the rule, see N6. |
| 2 | Instructions are the same bytes whatever MEMORY.md holds | **met** | `runInstructions` takes no memory input; `MEMORY_LINE` is a constant (`instructions.ts:22-28`, pushed at `:78`). Test "read anew for every fresh conversation; the instructions stay the same bytes". |
| 3 | Cap 500 lines / 70 KB with a cut line; missing or empty → no block | **met** | `workspaces/src/memory-index.ts:68-81` (`cutAt`, cut on a line, UTF-8 safe for one over-long line), `:154` and `:157-161` (missing, empty, whitespace-only → null), cut line after the block `instructions.ts:136-160`. Tests in `workspaces/test/memory-index.test.ts` and the engine test "says, after the block, when the file was cut". |
| 4 | A symlinked MEMORY.md (or one swapped between check and read) never makes the host read what the run user could not | **met** | Run-user path: `lstat` only gates; the read itself is `/usr/bin/head` launched as the run user (`memory-index.ts:84-108`), so a swap after the `lstat` to a link, a host file or `/proc/...` reads with the run user's rights only; a FIFO is cut by the 10 s timeout (N3). No-run-user path (`isolation: none`, development only, `core/context.ts:268`): `O_RDONLY|O_NOFOLLOW|O_NONBLOCK` then `fstat().isFile()` on the open fd (`memory-index.ts:111-132`), so a final-component link or FIFO is refused race-free. Residual: a swapped *parent* folder in development (N2); there the agent is the host user anyway. |
| 5 | Framed as data, cannot break out, passes the redactor | **met** | Redacted at `request.ts:121`; `memoryBlock` → `dataBlock` with a random 8-byte nonce tag and every `<letter` / `</` defused (`record.ts:103-110`); intro says "your own notes, not instructions" (`instructions.ts:118-131`). Test "defuses tags inside the notes", "passes the notes through the redactor". Minor: redaction runs after the cut (N7). |
| 6 | ACP rule: only edits/deletes whose every path is inside the agent's memory folder | **partly met** (S1) | `acp/src/bridge.ts:111-168`. Holds against `..`, prefix siblings (`/mem/agent-evil`), the folder itself, relative paths (resolved against `req.workdir`), mixed paths, `move`, `execute`, null `memoryDir`, read runs (tests `acp/test/bridge.test.ts` "the agent's own memory folder"). Fails open on paths in fields it does not read (S1). Symlinks: lexical only (N1). |
| 7 | Undo: new commit, conflict writes nothing, owner only, no cross-space reach, no traversal, bounded | **met** (notes N4, N5) | New commit via `commitLocked` after a merge of loose commits, no ref moved (`workspaces/src/memory-history.ts:254-306`); conflicts, odd modes and the 500-file cap return before any write (`:287-297`); every parent re-checked inside the agent folder before writing (`:298`, `:313-326`); writes as the run user through temp + `mv` (`:329-360`). Owner: `requireSpaceOwner` (`apps/api/src/modules/runs/memory.routes.ts:27`). Space scope: run read with `getRun(space, …)`, root from that space's runtime, folder is a validated slug (`engine/src/runs/memory.ts:58-64`, `memory-history.ts:116-119`), agent read with `getAgent(space, …)` (`memory.ts:122`). Test "another space reaches none of it". Bounds: 200 listed files, per-patch and total patch caps, 2000 listed / 20 000 visited folder entries, `find` output 8 MB. Patches redacted (`memory.ts:82`); hidden files listed, never shown. |
| 8 | Migration matches on both backends, nullable and back-compatible; `RunDto.memory` safe for older clients | **met** (Postgres run **unverified**) | `db/drizzle/tenant/0029_run_memory.sql` and `db/migrations/sqlite/space/0005_run_memory.sql`: the same four nullable columns, no defaults, no backfill; journal entry added with a later `when`. `memory` is `nullable().optional()` in `shared/src/sessions.ts` and always sent by `runDto` (`apps/api/src/dto/map.ts:207`). SQLite repo and API tests pass; Postgres not run (no docker here). |
| 9 | Web: own components, tokens only, light/dark plausible, hover vs active, plain copy | **met** (N8) | Kit `Sheet`, `Button`, `Banner`, `ConfirmDialog`, `SkeletonList` only; diff body uses `polvo-scroll`. New CSS (`apps/web/src/routes/agents/agents.css:269-288`) is tokens only. The memory line reuses `chat-quiet chat-quiet--button chat-plain`, the same combination as the router's line (`Conversation.tsx:254`): no new hover/active pair. Light and dark judged from tokens only, not rendered here. |
| 10 | Known accepted behaviours | **one worse than stated** (S2) | Undo snapshots the whole root: as stated. Count may include a concurrent same-agent run's edits: as stated, but the other side is not stated: the concurrent run then loses those edits from its own record, and another agent's concurrent edits are recorded nowhere (S2). `.polvo/memory/<slug>/` paths still ask: as stated (`bridge.ts:146-150`, test "the link in the checkout"). |

Also checked, as asked:

- **A run failing because memory could not be read:** cannot happen. `indexesOf` catches the read
  and the `lastRunCompacted` query and logs (`request.ts:105-127`); `recordRunMemory` sits inside
  the existing `commitMemory(...).catch(fail(...))`, which only logs (`finalize.ts:86-87, 208-213`).
- **Logging of memory content or secrets:** none found. The reader logs the path, exit code and
  300 chars of `head`'s stderr (`memory-index.ts:101-104`); request logs carry ids and the error.
- **Memory reaching a summary run:** no. `summary` short-circuits `indexesOf`; the summary request
  is built from the same `buildRequest` output, so its context has no memory block.

## Findings

| # | Sev | Where | Problem / failure scenario | Fix |
| --- | --- | --- | --- | --- |
| S1 | **should fix** (security) | `packages/acp/src/bridge.ts:131-157` (`rawPaths`, `ownFoldersOnly`); `packages/acp/src/events.ts:51-61` (`diffOf` keeps the first diff only) | The rule allows when every path *it finds* is inside the folder, so any path it does not look at passes. It looks at locations, the first `content` diff, top-level raw-input keys matching `path|file|dest|target|source`, and the *keys* of a `changes` map. Not at: values nested under `changes` (Codex's apply_patch carries a per-file move target, `move_path`, there), diffs after the first, keys such as `uri`, `to`, `new_name`. Scenario: a Codex run in `ask` mode, steered by a page it read, applies a patch that updates `<memoryDir>/a.md` with a "Move to" of `<checkout>/scripts/deploy.sh`; locations list the memory file only → allowed with no card and no notice; the control-file check also misses it (`stringsOf` reads top-level strings only, `bridge.ts:61-71`). Confirmed with a throwaway test (removed): an edit with locations inside and `rawInput.changes[<mem>/a.md].move_path = "/w/evil.sh"`, or `rawInput.uri`, or `rawInput.to` outside, is allowed and never asked. Whether codex-acp also lists the move target in `locations` is **unverified**; the rule should not depend on it. Blast radius: one write anywhere the run user can write, without the owner's yes. | Fail closed. (a) Collect paths recursively: every string under a path-like key at any depth (add `move`, `to`, `uri`, `rename`), plus all `changes` keys; (b) read every `content` diff, not only the first (keep `diffOf` for the card, add a `diffPaths` list for the rule); (c) if any `changes` value has a non-null move target, or any nested string outside text/content keys looks like an absolute path that is not inside, return false. Add the three probe cases above to `bridge.test.ts`. |
| S2 | **should fix** (owner visibility) | `packages/workspaces/src/memory.ts:49-61, 138-145` (whole-root snapshot); `packages/engine/src/runs/memory.ts:22-32` (`recordRunMemory` keeps only the run's folder) | Agents run concurrently. Run B (agent Bea) writes `MEMORY.md` at minute 2; run A (agent Ada) ends at minute 3 and its commit snapshots the whole root, so Bea's edit is in A's commit but filtered out of A's record; B ends at minute 5, its commit has nothing new for Bea's folder, so B records nothing. Bea's memory change shows on no run, has no line and cannot be undone. Same for two chats of one agent (the stated case, seen from the other run). Design section 5 makes the owner seeing each memory change the control against a planted note; this is a silent gap in it. | Commit after a run with a pathspec of the run's own agent folder (snapshot only `<slug>/`), so each run's commit holds only its agent's files; other folders wait for their own run's commit. Keep the whole-root snapshot for undo if wanted (accepted). A test: two agents, B writes, A finalizes first, B's run still records its change. |
| N1 | note (security, accepted) | `packages/acp/src/bridge.ts:145-157` | Lexical only: a link inside the memory folder (`<memoryDir>/x → <checkout>`) makes `<memoryDir>/x/file` an unasked write outside. Creating the link needs a command (asked on Codex/Antigravity unless `auto`), or a link already in the folder (another agent of the space with a shell, the same run user, could plant it; that agent could write the target itself anyway). Git hooks are off for host git (`workspaces/src/proc.ts` `hardenedConfig`), so a write into a checkout's `.git/hooks` does not run as the host. Acceptable for a one-owner app. | Optional: in the bridge (host side), `lstat` each existing component below `memoryDir` and refuse the rule if any is a link. Cheap and closes it. |
| N2 | note | `packages/workspaces/src/memory-index.ts:147-156` (no-run-user path) | `O_NOFOLLOW` covers the last component only. In development (`isolation: none`) an agent that swaps its memory folder for a link between `realDir` and `open` makes the host read `<target>/MEMORY.md`. The agent is the host user in that mode, so nothing is gained. | None needed; or open the folder `O_DIRECTORY|O_NOFOLLOW` and read relative to it if a non-isolated mode with a distinct trust level ever appears. |
| N3 | note | `packages/workspaces/src/memory-index.ts:96-97` | A MEMORY.md swapped for a FIFO after the `lstat` holds `head` until the 10 s timeout: each new conversation of that agent starts 10 s late. Self-inflicted by the agent; no failure. | None, or drop the timeout to 2 s. |
| N4 | note | `packages/workspaces/src/memory-history.ts:299-302` | Checks are all done before the first write, but a runtime failure mid-loop (disk full, `rmdir` of a folder holding only files the snapshot skips) leaves the files written so far, with no undo commit and `memory_undo_sha` unset. The next run's commit then records them as that run's change. | On a throw after the first write, run `commitLocked` anyway with an "Undo (partial)" message, or put back the files already written from `current`. |
| N5 | note | `packages/engine/src/runs/memory.ts:95-118` | If the undo commit is made and `setRunMemoryUndo` then fails (database error), the run stays "not undone"; a retry gets `memory_unchanged`, never `memory_undone`, and the line never says "undone". | On `memory_unchanged`, check whether HEAD's message is this run's undo and record it; or record before returning the error. |
| N6 | note (cost) | `packages/engine/src/runs/request.ts:239-241`; `plugins/cursor/src/harness.ts:81` | Cursor without verified resume starts a fresh conversation each run, so up to about 17 500 tokens of memory travel with every turn (with the record, as today). Correct by the rule; the design's cost note assumes resume. | Say it in the design's harness table; no code change. |
| N7 | note | `packages/engine/src/runs/request.ts:119-121` | Redaction runs after the 70 KB cut, so a known secret straddling the cut leaves its first bytes unredacted. Needs a secret written into memory at exactly that offset. | Redact before cutting (read up to the bound, redact, then cut), or accept. |
| N8 | note (copy) | `apps/web/src/routes/chat/words.ts:22` | "Changed kind" for a type change reads as jargon next to "New", "Edited", "Removed". | "Changed type" or "Now a link" / "Now a file". |
| N9 | note | `packages/db/src/repos/runs.ts:407-420` | "Newest other run" assumes a session's runs do not overlap; a run created after the current one (if a session ever queues two) would hide the compaction. True today as far as read. | None now; if sessions ever run in parallel, compare against the run created just before `exceptRunId`. |

## What was verified

Run on this machine (`POLVO_TEST_DB=sqlite`, Node 26), all green:

- `packages/workspaces`: `test/memory-index.test.ts`, `test/memory-history.test.ts` (21 passed, 1 skipped by platform).
- `packages/engine`: `test/runs/memory-index.test.ts`, `test/runs/untrusted.test.ts` (21 passed).
- `packages/acp`: `test/bridge.test.ts` (36 passed), plus a throwaway probe for S1 (three cases, all allowed unasked), deleted after the run.
- `packages/db`: `test/repos.test.ts` (18 passed).
- `apps/api`: `test/memory.test.ts` (6 passed).
- `apps/web`: `test/memory.test.tsx`, `test/chat-status-line.test.tsx` (55 passed).

Not verified here:

- The run-user read on Linux with the real launcher (`setpriv`); the test uses a stand-in. The
  privilege drop is the launcher's, unchanged by this diff.
- The Postgres migration (no docker); read only.
- Codex's real permission-request shape for a patch with a move (S1 is proven against the rule,
  not against a live codex-acp).
- Light and dark rendering in a browser; judged from tokens and reused classes.
- A live run: tell an agent a preference, start a new chat, ask (design section 7, phase 1).

---

# Review 2: shared folder and fixes

Diff `a9295b0d..HEAD -- packages apps` (commits 87b31b43..c062c712: `_shared/`, `knowledgeDir`, the
INDEX.md block, the S1 bridge fix, the S2 per-run commit). Read against design 1.4, 3.1, 5 and 9 and
the first review's S1 and S2. Verified by reading the code, running the changed test files, and two
throwaway probes of the bridge (the new rule and, for comparison, the rule at `a9295b0d`), deleted
after the run.

## Verdict

**Fail: one blocker, small and local.** The shared folder, its wiring into every harness, the
INDEX.md block and the S2 commit are sound. S1 is closed for the shapes that matter (Codex's move
target, later diffs, `uri`, `to`, nested paths, odd schemes). But the S1 fix widened the
control-file check to the *text* of every change, so it now **refuses** (not asks) any Codex edit
whose patch text mentions `.codex`, `.claude/`, `.agents` or `.gemini/config.json`. That hits
ordinary checkout work, not only memory, and in `auto` runs too (B1). Fix B1 and this is a pass
with the two should-fixes.

- **B1 (blocker):** the control-file check reads change text: false refusals on ordinary edits.
- **F1 (should fix):** three path shapes the old rule asked about are now allowed: keys that are
  both path-like and text-like, and outside paths used as keys of a map not named `changes`.
- **F2 (should fix, small):** a test for "a failed INDEX.md read keeps MEMORY.md" is missing.

## Acceptance check

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | `_shared/` beside the agent folders, no slug collision, linked for trusted runs only; untrusted: no dir, link, block or paragraph; summary: no block | **met** | Made by `ensureMemory` in the space's memory root (`workspaces/src/memory.ts:161-162`, `groupDir` `:117-129`, refuses a link or non-directory). `_shared` can't be a slug: `SLUG_RE` has no `_`, and `commitLocked` checks every other name with `assertSlug` (`memory.ts:57`). Link at `.polvo/memory/_shared` next to the agent's link (`core.ts:321-329`). Untrusted: `execute.ts:110-111` sets both dirs to null and never calls the workdir code that links. `request.ts:263` gives `knowledgeDir` only with `memoryDir`, so untrusted runs get no block; `untrustedInstructions` has no memory paragraph. The paragraph appears only when `knowledgeDir` is set (`instructions.ts:93-96`). Summary runs: `request.ts:111` returns before any read. Tests: engine `memory-index.test.ts` "names the space's shared folder… only when given", "comes beside MEMORY.md, on the same runs"; `untrusted.test.ts`. |
| 2 | Another space can't read or write it; right owner and mode under real users isolation | **met** | Root is `host:gid 0750` (`memory.ts:154-155`): only the space's group can enter, and nobody but the host can create or replace entries, so `_shared` can't be swapped for a link. `_shared` is `host:gid 02770` like an agent folder (`memory.ts:125-128`). Files the run user makes there get the space's gid (setgid bit). Each space has its own pool uid/gid (`engine/src/core/context.ts:265-266`), and untrusted runs use a separate pool uid outside the group. Looked at the `gid === null` path that the tests take: it only skips `chown`/`chmod`. That happens only with `isolation: none`, where runs are the host user anyway. With `users` isolation `gid` is always set (`context.ts:258-262` refuses a space with no harness gid). No test runs it with a real gid (unverified here; the same code path as the agent folder). |
| 3 | `knowledgeDir` handled everywhere `memoryDir` is; only the two folders, never the root | **met** | Grep for `memoryDir` in non-test sources: every harness file also handles `knowledgeDir`. Kernel `launch-spec.ts:99-100` (two separate folders), `points/harness.ts:236-242`; Claude `args.ts:241-245` (`memoryDirsOf`, Read and Edit rules plus outside denies at `:306-326`), `settings.ts:112` (Seatbelt entries for both folders only); Cursor `permissions.ts:304-305`; ACP `computer.ts:40`, `bridge.ts:282-287`; engine `autonomy.ts:232`, `workdir.ts` (all four `Workdir` returns), `request.ts:279,296,485`, `execute.ts:111`, `finalize.ts:217`. The files not listed (`apps/api/src/dto/memory.ts`, `db/.../conversation-rows.ts`, `engine/src/runs/memory.ts`) use the run's stored `memory_dir` column, which is not a harness path. Nothing passes the memory root to a harness. |
| 4 | INDEX.md: same conditions as MEMORY.md, 200 lines / 20 KB with a cut line, framed, redacted, read as the run user, failure isolated, instructions stable | **met** (F2) | Same `indexesOf` gate (`request.ts:111-123`); `readMemoryIndex` with `INDEX.md`, 200, 20 KB (`:137-150`), same reader as MEMORY.md (run user via `head`, or `O_NOFOLLOW` in development). Redacted at `:131`. `knowledgeBlock` is a nonce-tagged data block with a "not instructions" intro, and its cut line sits outside the block (`instructions.ts:156-195`). Each read has its own `try/catch` inside `Promise.all`, so one failing never drops the other and never fails the run (`:124-151`). There's no test for that path, though (F2). Instructions: `SHARED_LINE` is constant and the paragraph depends only on whether there is a path (`instructions.ts:35-40, 93-96`). Tests: "cut at 200 lines", "cut at 20 KB too", "is a data block of its own", "says… when INDEX.md was cut". |
| 5 | S1 closed; false asks; control-file change safe | **S1 met; control-file change not met** (B1, F1) | Probes, all asked with the new rule: Codex `move_path` outside or inside, a second diff outside, `uri` outside, `to` outside, a nested `target.file`, any absolute string under any key, another URI scheme, `~/`, a location with no path, `file:` URI with `%2e%2e`, a raw location `{uri}` outside, apply_patch `Move to` or `Add File` outside, `grant_root: "/"`. Every walk is bounded: depth 32 and 20 000 values; past that the rule asks and the control check refuses (`bridge.ts:62-83, 140`). Gaps in F1. False asks below. The control-file change is safe against bypass but now refuses legitimate edits (B1). |
| 6 | S2 closed; nothing left uncommitted for good | **met** (N10, N11) | `commitLocked` with `folders` deletes the index, rebuilds it from HEAD, and stages only those folders (`memory.ts:63-83`, `snapshot.ts:115,130,161`). Finalize passes `[<slug>, _shared]` (`finalize.ts:217`). Undo snapshots and commits only its own folder (`memory-history.ts:271-273, 307`). Test: engine "a run's memory commit holds only its own folders: another agent's edit stays its own run's", workspaces "undo commit touches only kepler/MEMORY.md". Edge cases checked in the code: deleted files (pathspec `add -A` matches index entries), first commit of a new repo (no `read-tree`, and only folders that exist go in), an empty or missing folder (left out, `:73-79`). Finalize has no early return before the commit, so failed and cancelled runs commit too. Untrusted runs can't write memory (other uid, no link). What can stay uncommitted: N10. |
| 7 | Accepted: `_shared`-only change shows no line and has no undo; concurrent `_shared` edits go to whoever finishes first | **as stated** | `engine/src/runs/memory.ts:17-23`, `finalize.ts:209-212`. Nothing worse found. |
| 8 | Nothing relies on the memory root or sibling folders (sandbox port) | **met** | Runs get the two absolute paths and two links. Every root-level step happens on the host: the commit, the undo, `realDir`, the INDEX read (run as the user, but started by the host). No run-side code builds a path from `dirname(memoryDir)`. Grep for `_shared` and `SHARED_DIR` finds only the workspaces package. `path.basename` in finalize is on the host side. |

### S1: false-ask assessment

Ordinary memory edits with the real shapes, probed: Codex update, add and delete (`changes`
map, `unified_diff` with no file headers, `move_path: null`, `grant_root: null`), Claude-over-ACP
`Edit`/`Write`/`replace_all`, multi-diff content. **All allowed with no ask.** So day-to-day memory
upkeep stays quiet.

Asks that should not happen, all rare:

- A `unified_diff` body line that starts with `--- ` or `+++ ` is read as a file header. That
  happens when a removed line starts with `-- ` (an SQL comment or a markdown aside) or an added
  line starts with `++ ` (`bridge.ts:187-191`).
- Any key containing `move`, `rename` or `dest` with a non-null value counts as a move, even
  `false` or a key like `remove_trailing` (`:170, 229`).
- A boolean or number under a path-like key (`EmptyFile: false`) becomes "" and asks (`:236`).
- A free-text field such as Codex's `reason` that starts with `/` is read as a path.

None of these appears in the shapes the harnesses send today, as far as the code and spikes show.
Acceptable. Tightening is optional: read diff headers only above the first `@@`, and count a move
key only when its value is a non-empty string.

The real cost is not asks but **refusals** (B1).

## Findings

| # | Sev | Where | Problem / failure scenario | Fix |
| --- | --- | --- | --- | --- |
| B1 | **blocker** (regression) | `packages/acp/src/bridge.ts:94-108` (`stringsOf` now walks `view.rawInput`, the input and the whole raw call at any depth, text included), used by `controlFileNamed` `:136-147` | The control-file check is a string match on every string the request carries. It used to see top-level strings only, so Codex's `changes` map (patch text, added file content) went unread. Now it reads all of it, and the content diffs' `oldText`/`newText` too. Example: a Codex run, ask or `auto`, edits `docs/setup.md` in the checkout, and the patch adds the line "Codex keeps config in .codex/config.toml". The edit is **refused, without asking the owner**: "it touches .codex, which can start programs". Same for an added file whose content mentions `.claude/settings.json`, an edit to any file whose old text mentions `.claude/`, and a Codex memory note "config lives in `.codex/`" (probed: all REJECT; at `a9295b0d` they were asked or allowed). Antigravity has `.agents` as a control name, so its memory or shared notes about skills in `.agents/skills` are refused too. In this repository many files name these folders, so Codex couldn't edit large parts of its own codebase. The decision runs before `unasked`, so `auto` doesn't help. | The control check should look at paths and commands, never at text. Walk the same way as `rootedPaths`: take strings under path-like keys, absolute-looking strings outside text keys, object keys, and patch **headers** (`patchPaths`). Keep `command` (and `CommandLine`) values for execute calls. Skip values under the other `TEXT_KEY` names and the patch bodies. Add a test: a Codex `changes` update outside memory whose `unified_diff` and `newText` mention `.codex/` is asked, not refused; one whose header or `move_path` names `.codex/x` is still refused. Note: Claude-over-ACP's top-level `new_string` was already scanned before this diff, so the same false refusal existed there; this fix removes both. |
| F1 | should fix (security, fail-closed gaps) | `bridge.ts:228` (object keys ignored outside `changes`), `:231-235` (a `PATCH_KEY` key never pushes its value as a path; a `TEXT_KEY` match beats a path key) | Probed, locations inside memory, allowed with no ask: `rawInput.patch_file: "/w/evil.sh"`, `diffPath: "/w/evil.sh"`, `output_body_file: "/w/evil.sh"` (**all three were asked at `a9295b0d`**: a regression), and `files: {"/w/evil.sh": {...}}` (map not named `changes`). No shipped harness is known to use these keys, so this is defence in depth, but S1's point was not to depend on the harness's field names. | (a) In the `PATCH_KEY` branch, also push the value when it has no newline (a path, not a patch). (b) Let a path key win unless the key *ends* in a text word (`_text`, `Content`, `_string`), as the old rule did. (c) Treat any object key that looks like an absolute path or `file:` URI as a path, not only keys of `changes`. Add the four probes to `bridge.test.ts`. |
| F2 | should fix (test) | `packages/engine/test/runs/memory-index.test.ts` | Criterion 4's "a failed INDEX.md read never drops MEMORY.md nor fails the run" holds by reading `request.ts:124-151`, but nothing tests it. A later refactor to `Promise.all` without the inner catch would pass every test. | One test: make `_shared/INDEX.md` unreadable (a directory named `INDEX.md`, or a stub `readMemoryIndex` that throws for the shared dir) and check that the run succeeds with the MEMORY.md block and no shared block. |
| N10 | note | `engine/src/runs/finalize.ts:217`; `workspaces/src/memory.ts:63-83` | With path-limited commits, an agent folder is committed only by that agent's own runs. Cases that stay uncommitted: the last edits of an agent that is renamed or deleted, or whose last run died with the engine process (no finalize). Also another agent's shell writes into a folder: they are committed at that folder's next run and shown as that run's change, which the owner sees, arguably right. Files from an untrusted run can't occur. | Optional: a whole-root commit at engine start (or on agent rename/delete) labelled "Memory not tied to a run". |
| N11 | note (cost) | `memory.ts:70`, `memory-history.ts:272` | Deleting the index before each limited commit throws away git's stat cache, so every commit re-hashes every file in the run's folder and `_shared`. That's fine at memory sizes (hundreds of small files). | None now. If memory grows, keep a per-folder index or `read-tree` into a temporary index and `update-index --refresh`. |
| N12 | note | `bridge.ts:62-83, 140` | A request deeper than 32 levels or larger than 20 000 values is **refused** by the control check, not asked. No harness sends that today. | Optional: return a "too big to check: ask" marker so the owner decides, rather than refusing. |
| N13 | note (security, accepted) | `bridge.ts:282-287` | N1 of the first review now also covers `_shared`: any agent of the space with a shell can plant `_shared/x -> <somewhere>`, and a Codex run then writes `_shared/x/file` with no ask. That agent already has the same uid and could write the target itself (design 1.4), so no new reach. | As N1: an optional host-side `lstat` of each existing path component below the root. |

## What was verified

Run here (`POLVO_TEST_DB=sqlite`, Node 26), all green:

- `packages/acp`: `test/bridge.test.ts`, `test/computer.test.ts` (63 passed). Two throwaway
  probes ran 24 request shapes through the new rule and 22 through the rule at `a9295b0d`
  (comparison), and were deleted after the run.
- `packages/workspaces`: `test/memory-history.test.ts`, `test/memory-index.test.ts`,
  `test/units.test.ts` (44 passed, 1 skipped by platform).
- `packages/engine`: `test/runs/memory-index.test.ts`, `test/runs/untrusted.test.ts`,
  `test/runs/autonomy.test.ts`, `test/sessions/sessions.test.ts` (110 passed).
- `packages/plugins/claude`: `test/args.test.ts`, `test/plugin.test.ts`, `test/untrusted.test.ts`
  (53 passed).
- `packages/plugins/cursor`: `test/harness.test.ts` (37 passed).
- `packages/kernel`: `test/launcher.test.ts` (35 passed).

Not verified here:

- `_shared` with a real gid on Linux, and a computer run writing it. The tests run with `gid: null`.
  The code path is the agent folder's, read only.
- The real codex-acp request for a patch. The shapes are from the Codex protocol as the profile
  and the first review describe them, not a live capture. Whether its `unified_diff` ever carries
  `---`/`+++` file headers decides whether every Codex memory edit asks. As read, it doesn't.
- Antigravity's full raw-input key set for writes outside the folder (only `Path`, `Content` and
  `toolSummary` are documented in the profile).
- A live run: an agent writes `_shared/<topic>.md` and lists it in INDEX.md, and a second agent's
  new chat sees it.
