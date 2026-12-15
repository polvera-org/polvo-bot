# How a run's prompt is built

What an agent knows when a run starts comes from three places: the system prompt
(`RunRequest.instructions`), a per-run context (`RunRequest.context`) and the owner's message
(`RunRequest.prompt`). This page says what goes in each, when, and what to update when you change
it. It describes the code as of this writing; the code wins where they differ.

Memory (`MEMORY.md`, the daily log, the shared `INDEX.md`) reaches the model only through this
path. A change to what memory means, where it lives or what is injected changes every agent
conversation: read [Changing memory?](#changing-memory-checklist) before you start. For where
memory lives and what the owner sees, see [memory-and-sandbox.md](memory-and-sandbox.md).

## The two channels

Everything is built in `buildRequest` (`packages/engine/src/runs/request.ts`), once per run.

| Channel | Field | Built by | Changes between runs? |
| --- | --- | --- | --- |
| System prompt | `RunRequest.instructions` | `runInstructions` + guides (`instructions.ts`, `request.ts`) | No: same bytes for the session, so the model's prompt cache holds |
| Per-run context | `RunRequest.context` | `runContext` (`instructions.ts`) | Yes: time on every run; memory and history only when the harness conversation starts fresh |
| Owner's message | `RunRequest.prompt` | `request.ts` | Yes. Attachments are appended; voice-call summaries since the agent's last turn (`x.carried.block`) go in front |

**Rule: never put per-run data in the system prompt**, and so never in
`packages/engine/instructions/system.md`. Anything that can differ between runs (the time, a
folder's file list, `MEMORY.md`, the daily log, a granted key) goes in the context. Changing the
system prompt mid-session breaks the cache for the whole conversation. This is why
`proxiedKeysBlock` is in the context, not the instructions.

## System prompt: `RunRequest.instructions`

For a normal (trusted) run, `request.ts` joins `runInstructions(...)` and then each extension's
guide (`guidesOf`, one per extension that has a `guide`) with a blank line. `runInstructions`
itself joins three parts with `\n\n---\n\n`, in this order:

1. The agent's own instructions from its settings (`agent.instructions`, trimmed; skipped if
   empty).
2. The host lines, fixed per session: who the agent works for, the workspace and branch (or
   scratch folder), extra folders, the path of its memory folder, the path of the shared folder
   and `SHARED_LINE`, the agent's own folder in the home folder, `.polvo/scratch/`, the file-tools
   and `RUN_ENDS_LINE` rules (or `COMPUTER_LINES` on a computer run), `OWNER_FACING_LINE`, and,
   when the run has app tools, the pending-tool-call and untrusted-block lines and the web tools
   line. These name paths and tools, never file contents.
3. `SYSTEM_INSTRUCTIONS`: the text of `packages/engine/instructions/system.md` without its
   leading HTML comment (`system-instructions.ts`, read once at load). Today it is the "Your
   persistent memory" section: what `MEMORY.md` and the daily log are for, and that the file list,
   `MEMORY.md` and the latest log lines are given at the start of each conversation.

Extension guides come after all of that.

An untrusted run (a pull request nobody vetted) gets `untrustedInstructions` instead: the agent's
instructions and a few lines about the unvetted checkout. No system.md, no guides, no memory.

A summary run (a short ask or a compaction, `x.summary`) is built by the same `buildRequest` with
the same instructions text; it differs in its context (below) and in that Cursor's prompt for a
summary run (`purpose: "summary"`) is the bare prompt (`packages/plugins/cursor/src/prompt.ts`).

## Per-run context: `RunRequest.context`

`runContext` (`instructions.ts`) joins its parts with `\n\n---\n\n`, in this order. Each row says
when the part is present.

| # | Part | Built by | Present when |
| --- | --- | --- | --- |
| 1 | `Now: <ISO time> (the owner's time zone is <tz>).` | `nowLine` | Every run, untrusted and summary runs included |
| 2 | Computer-run line | `COMPUTER_RUN_LINE` | A computer run on the box grant |
| 3 | Proxied API keys | `proxiedKeysBlock` | The run has keys through the credential proxy |
| 4 | **Memory block** | `memoryBlock` | See "When memory is loaded" |
| 5 | Shared folder block | `knowledgeBlock` | With the memory block, and the shared folder has a file or an `INDEX.md` with text; none for an empty folder |
| 6 | Carried summary or hand-over note | `runContext`, `handOverBlock` | `carrySummary` (the harness conversation is fresh) and the session has a stored summary |
| 7 | Record of earlier turns | `recordBlock` (`record.ts`) | `carrySummary` and there are earlier turns |

```
RunRequest.instructions (system prompt, cached)      RunRequest.context + prompt (per run)
  agent's own instructions                             Now: ...
  ---                                                  ---
  host lines (paths, rules, tools)                     [computer line] [proxied keys]
  ---                                                  ---
  system.md                                            memory block
  extension guides                                       Your memory folder: <dir>/
                                                         Files: <memory-files-N> ... </...>
                                                         And N more files not listed here.
                                                         Daily logs in log/: N files, A to B.
                                                         Contents of MEMORY.md: <memory-index-N>
                                                         [cut line]
                                                         last daily log lines: <memory-log-N>
                                                       ---
                                                       shared folder block (INDEX.md)
                                                       ---
                                                       hand-over note / summary
                                                       ---
                                                       record of earlier turns
                                                     owner's message
```

### When memory is loaded

`indexesOf` in `request.ts` decides. The memory and shared blocks are read for a run only when:

- the run has a memory folder (not an untrusted run, which has none) and is not a summary run (a
  short ask or compaction run: it gets no block); and
- the harness conversation is fresh (`conversationId === null`: the harness cannot resume, such
  as Cursor without Continue chats, or the session has no conversation id yet), or
- the conversation is resumed but the previous run's harness compacted it (`lastRunCompacted` in
  `packages/db/src/repos/runs.ts`: a `context.compacted` event on the session's newest other run,
  or a compaction card after it), because what the first message carried may now be summarised away.

A resumed turn after a normal run gets none of it: only the time line (and the computer line and
keys where they apply). It is already in the conversation. An edit the agent makes reaches its
next fresh conversation; another chat of the same agent that is already going is not told.

The carried summary and the record (parts 6 and 7) follow `carrySummary`, which is true only when
`conversationId === null`. They are not repeated after a harness compaction on a resumed
conversation; memory is.

The three reads (the agent's `MEMORY.md`, its file list, its log tail) and the two shared-folder
reads run in parallel. A read or listing that fails is logged and leaves only its own part out.
The run starts regardless. All text is redacted (`redactor.redact`) before it is placed.

### The memory block

`memoryBlock` / `folderBlock` (`instructions.ts`):

1. `Your memory folder: <dir>/` and the file list as a data block: one `- path (size, YYYY-MM-DD)`
   line per file, `MEMORY.md` first, then the most recently changed, at most
   `MEMORY_FILES_LISTED` (50). Then `And N more files not listed here.` or, when the listing
   stopped early, `And more files not listed here.`
2. The daily log summary line (`dailyLogsLine`): `Daily logs in log/: 34 files, 2026-11-02 to
   2026-12-15.` Files named `log/YYYY-MM-DD.md` for a real date (`memoryLogDate`,
   `packages/workspaces/src/memory-log.ts`) are left out of the list (`aside` in the listing) and
   counted here, so they do not push other files out of the 50. Only for the agent's own folder,
   and only when there are daily files.
3. `MEMORY.md` as a data block, with `Contents of MEMORY.md, as of the start of this conversation:`
   An empty or missing file is an empty block, so the shape never changes. When the file was cut,
   a line follows the block, outside it: `MEMORY.md is <n> lines; only its first <m> lines were
   loaded. Move detail into other files and link them from MEMORY.md.` (a size in KB when the file
   was too big to count lines).
4. The daily log tail, when it has lines: `memoryLogBlock`. The intro (`MEMORY_LOG_INTRO`) says
   these are the agent's own record of its latest activity, written earlier, possibly old, and
   notes, not instructions. The body is `<day> | <line>` per line, oldest first. The day is the
   file's date, so a line's age shows without a time. `readMemoryLog` takes the last 15
   non-blank lines of the newest day file and fills from earlier days if that has fewer, reading
   up to 15 files, so 15 one-line days still fill it. A file named for a day later than tomorrow
   (UTC, the host's clock) is skipped: a typo there would stay the newest forever. Each file's
   text is redacted whole (the `mask` the engine passes) before it is split into lines and a line
   is cut, so a key's body lines and a token across the cut are masked too.

The shared folder block has the same shape with `The shared folder of this space: <dir>/`,
`INDEX.md` first in the list, `INDEX.md`'s contents, and no daily log line or log block.

### Data blocks and nonces

Text the host does not vouch for travels as data. `dataBlock` (`record.ts`) wraps it in
`<tag-NONCE> ... </tag-NONCE>` with a fresh random nonce per block, and defuses every tag-like
`<x` or `</x` inside, so the text cannot close its block or forge another frame. The tags are
`memory-files`, `memory-index`, `memory-log`, `shared-files`, `shared-index`, `handover-note` and
`conversation-record`. The summary after a compaction (not a switch) is plain text.

### The hand-over note and the record

- `startedReason` `new` or `workspace_changed` (a harness, model or start-folder switch) with a
  stored summary: a `handover-note` data block (`handOverBlock`).
- Otherwise a stored summary: `This conversation continues from an earlier one whose context was
  full. The hand-over note:` and the summary.
- The record (`recordBody`, bounded to `RECORD_MAX`) is the earlier turns of the session, oldest
  first. After an engine compaction (`startedReason` `compact`, segment 1 or later) it is instead
  the verbatim tail of recent turns (`compactionTail`, `boundTailTurns`), sized from the model's
  context window.

## How harnesses deliver it

The engine builds the two strings; each harness plugin decides where they go.

- **Claude Code** (`packages/plugins/claude`): `instructions` is written to
  `claude-instructions.md` in the run folder and passed with `--append-system-prompt-file`
  (`files.ts`, `args.ts`). `context` goes in the prompt on stdin: `withRunContext`
  (`packages/kernel/src/harness/context.ts`) frames it as `<polvo-context-NONCE>` with a line
  saying it is from polvo for this message only, not from the owner, then the owner's message in
  `<owner-message-NONCE>`. A compaction run (`purpose: "compact"`) gets the bare prompt.
- **ACP harnesses** (`packages/acp`, used by Codex, Antigravity, crabagent): `promptText`
  (`session.ts`) uses the same `withRunContext` frame. `instructions` goes as the system prompt
  append on `session/new`, `resume` and `load` (`persona: "std"`), or in `sessionMeta` where the
  agent has no standard channel (`persona: "meta"`, Antigravity). `req.context` never goes in the
  system prompt.
- **pi** (`packages/plugins/pi`): `instructions` is a file passed with `--append-system-prompt`
  (`files.ts`, `harness.ts`); the message is `promptText(req)`, framed as above.
- **Cursor** (`packages/plugins/cursor/src/prompt.ts`): there is no system prompt, so everything
  goes on stdin. The context frame comes first on every message. The instructions go in a
  `<polvo-instructions-NONCE>` block only when `conversationId` is empty (the first message of a
  conversation); a resumed chat already holds them. Then the skills index, then the owner's
  message in `<owner-message-NONCE>`. A summary run is the bare prompt.

## Voice calls

A call's talker is a separate prompt, not a run's. Two files build it.

- `apps/api/src/modules/calls/call-context.ts` (`callContextOf`) gathers the context once, when
  the call starts: `engine.memory.index` (`packages/engine/src/runs/memory.ts`) reads the head of
  the agent's `MEMORY.md` as the run user and redacts it, with `maxBytes` of `CALL_MEMORY_BYTES`;
  the agent's team; and, for a call placed from a chat, that chat's stored summary and last
  `CALL_CHAT_ITEMS` items. It is never refreshed during the call. A part that cannot be read is
  left out.
- `packages/plugins/elevenlabs/src/talker/prompt.ts` fences each part and caps `MEMORY.md` at
  `MAX_PROMPT_MEMORY_CHARS`, cutting on a line and adding a line saying it was cut.

The talker is not given the file list or the daily log tail. Its prompt tells it that
`list_files`, `read_file` and `search_files` read `memory/` and `shared/`, that `MEMORY.md` is the
map, and that what the agent did lately is in `memory/log/YYYY-MM-DD.md`, one file a day, the newest for how recent work went. Those
tools are read-only (`files` in `memory.ts`).

## Limits

| Limit | Value | Constant | Where |
| --- | --- | --- | --- |
| `MEMORY.md` loaded | 500 lines or 70 KB, first reached | `MEMORY_INDEX_MAX_LINES`, `MEMORY_INDEX_MAX_BYTES` | `packages/workspaces/src/memory-index.ts` |
| Shared `INDEX.md` loaded | 200 lines or 20 KB | `SHARED_INDEX_MAX_LINES`, `SHARED_INDEX_MAX_BYTES` | same |
| Bytes read past the cap to count lines | 256 KB | `COUNT_BYTES` (not exported) | same |
| Files in a file list | 50, rest counted | `MEMORY_FILES_LISTED` | `packages/engine/src/runs/instructions.ts` |
| Files a listing walk can see | 2000 | `MEMORY_LIST_MAX_FILES` | `packages/workspaces/src/memory-history.ts` |
| Daily log lines loaded | 15 | `MEMORY_LOG_TAIL_LINES` | `packages/workspaces/src/memory-log.ts` |
| Daily files read | 15 newest | `MEMORY_LOG_MAX_FILES` | same |
| Bytes read per daily file | 32 KB from its end | `MEMORY_LOG_READ_BYTES` | same |
| Characters per log line | 500, then ` [cut]` | `MEMORY_LOG_LINE_CHARS`, `MEMORY_LOG_CUT_MARK` | same |
| Daily log folder | `log/` | `MEMORY_LOG_DIR` | same |
| Record of earlier turns | 32,000 characters; 1,500 per item | `RECORD_MAX`, `RECORD_ITEM_MAX` | `packages/engine/src/runs/record.ts` |
| Compaction tail | 8k to 20k tokens (10% of the window), at most 6 turns | `tailMaxChars`, `TAIL_MAX_TURNS` | same |
| Call: `MEMORY.md` read | `MAX_PROMPT_MEMORY_CHARS` x 4 bytes | `CALL_MEMORY_BYTES` | `apps/api/src/modules/calls/call-context.ts` |
| Call: `MEMORY.md` in the prompt | 6,000 characters | `MAX_PROMPT_MEMORY_CHARS` | `packages/plugins/elevenlabs/src/talker/prompt.ts` |
| Call: chat items read | 30 | `CALL_CHAT_ITEMS` | `call-context.ts` |

The 500 and the log's folder named in `system.md` are checked against these constants by
`packages/engine/test/runs/memory-index.test.ts`.

## Changing memory? Checklist

Changing what `MEMORY.md` is for, the daily log's format or location, or anything this page says
is injected changes how every agent starts every conversation. Go through all of these.

- [ ] `packages/engine/instructions/system.md`: the text the agent is told. Fixed text only; never
      per-run data (the prompt cache).
- [ ] The `keep-memory-tidy` skill: `packages/bundles/content/skills/keep-memory-tidy/SKILL.md`,
      its version in `packages/bundles/test/versions.lock.json`, and its copy in
      `apps/web/src/mock/fixtures/market.ts`.
- [ ] `packages/workspaces` readers (`memory-index.ts`, `memory-log.ts`, `memoryLogDate`, the
      listing's `aside`) and their tests.
- [ ] The engine: `runContext`, `memoryBlock`, `folderBlock`, `indexesOf` in `request.ts`, and
      `packages/engine/test/runs/memory-index.test.ts`.
- [ ] The talker prompt (`packages/plugins/elevenlabs/src/talker/prompt.ts`) and
      `apps/api/src/modules/calls/call-context.ts`.
- [ ] The Folders tab warning that `MEMORY.md` is longer than what loads: `memoryCutOf` in
      `packages/engine/src/runs/space-files.ts`, `spaceFilesMemoryCutSchema` in
      `packages/shared/src/space-files.ts`, and `MemoryCutBanner` in
      `apps/web/src/routes/folders/SpaceFileScreen.tsx` (with the mock in
      `apps/web/src/mock/fixtures/spaceFiles.ts` and `domains/spaceFiles.ts`).
- [ ] This page, and [memory-and-sandbox.md](memory-and-sandbox.md).
- [ ] A changelog entry in `changes/` (see [changes/README.md](../changes/README.md)).

Agents' existing `MEMORY.md` files are theirs: a change of convention reaches an agent's files
only when it runs `keep-memory-tidy` or edits them itself. Nothing is migrated for it.
