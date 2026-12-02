# Tool call rows: data contract

- **Decision:** a new `tool.updated` event carries what a call learns after it starts (input,
  summary, kind, diff). The server sets a closed `kind` per call. `tool.finished` carries a
  redacted 4 KB tail of a terminal call's output. The engine's `RunLog`, which already redacts and
  bounds every event, also bounds diffs and output, so every producer gets the same caps.

Root cause, verified: `packages/acp/src/events.ts` `toolEvents` emits `start` on the first
`tool_call`, before `rawInput`. Later frames are merged by `mergeView` but never emitted, and
`endEvent` carries no input. Then the `auto_approved` notice (`engine/src/tools/permission.ts`
`createRunPermissions.allowed`) has no `toolCallId`, though `RunPermissionRequest.toolCallId`
exists. So `apps/web/src/routes/chat/run.ts` `workRows` cannot match it to the step with `{}`
input, and the command shows twice.

## 1. Shapes considered

**Late input**
- **A (chosen): new event `tool.updated`.** Emitted when the call's input, summary, kind or diff
  changes. A 15-minute command shows its command as soon as the agent sends it.
- B (rejected): fields on `tool.finished`. The row shows nothing for the 15 minutes the command runs.
- C (rejected): hold `start` until input arrives. Some calls never send input, so it needs a
  timer. A permission request can then arrive before its row exists, and the turn count shifts.

**Kind**
- **A (chosen): `kind` set on the server, per transport.** Each adapter knows its own tool
  vocabulary. The web app reads one closed enum.
- B (rejected): name-matching in the web app, which is what we have today. The web would have to
  learn every harness's names ("Bash", "shell", "execute", "Terminal"). It fails silently on ACP.
  Kept only as the fallback for stored runs.

**Diff**
- **A (chosen): `oldText`/`newText` per file, trimmed on the server to the changed region plus 3
  lines of context.** The web already has `apps/web/src/lib/diff.ts` `lineDiff`. Trimming needs no
  diff algorithm on the server.
- B (rejected): a unified patch computed on the server. It needs a diff dependency in the engine
  (none exists). Trimming already gets the size win.

## 2. Frozen contracts

### 2.1 Kernel `packages/kernel/src/points/harness.ts` (beside `RUN_STATES`)

```ts
export const STEP_KINDS = ["terminal", "edit", "read", "search", "web", "skill", "app", "other"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** Raw, uncapped. The engine's RunLog bounds it (§2.3). */
export interface HarnessDiff { path: string; oldText?: string; newText: string }

// HarnessEvent, kind "tool": phase gains "update"; three optional fields.
| { kind: "tool"; callId: string; name: string;
    phase: "start" | "update" | "end";
    origin: "harness" | "app"; summary: string;
    input?: unknown; ok?: boolean;
    /** start/update. Named stepKind because `kind` is this union's tag. */
    stepKind?: StepKind;
    /** start/update: every file the call changes, latest text per path. */
    diff?: HarnessDiff[];
    /** end only: what the call printed. Raw. */
    output?: { text: string; exitCode?: number } }
```
`harnessEventSchema` mirrors this: `phase: z.enum(["start","update","end"])`,
`stepKind: z.enum(STEP_KINDS).optional()`,
`diff: z.array(z.strictObject({ path: z.string(), oldText: z.string().optional(), newText: z.string() })).optional()`,
`output: z.strictObject({ text: z.string(), exitCode: z.number().int().optional() }).optional()`.

### 2.2 Run events: `packages/kernel/src/points/run-events.ts` (zod) and `packages/shared/src/run-events.ts` (hand-written TS mirror)

```ts
export const stepKindSchema = z.enum(STEP_KINDS);
/** One file of an edit. Text: the changed region plus 3 lines of context. */
export const toolDiffSchema = z.union([
  z.strictObject({
    path: z.string(),
    /** Absent: a new file, or the harness did not say (cli Write). */
    oldText: z.string().optional(),
    newText: z.string(),
    /**
     * 1-based line within the oldText the harness sent where this oldText starts; it is the file's
     * line only when the harness sent the whole file (an Edit sends a fragment). Absent: unknown or 1.
     */
    startLine: z.number().int().positive().optional(),
  }),
  /** Path only. sensitive: SAFE-5 path. binary: a NUL in either text. too_large: over a cap. */
  z.strictObject({ path: z.string(), omitted: z.enum(["sensitive", "binary", "too_large"]) }),
]);
export const toolOutputSchema = z.strictObject({
  /** The last ≤4096 characters, redacted. */
  text: z.string(),
  /** True when earlier output was cut. */
  truncated: z.boolean(),
  exitCode: z.number().int().optional(),
});
```
Changes to the union (all new fields optional, so stored runs still parse):

| Event | Added |
| --- | --- |
| `tool.started` | `kind: stepKindSchema.optional()`, `diff: z.array(toolDiffSchema).optional()` |
| `tool.updated` (new) | `toolCallId: z.string()`, `summary: z.string().optional()`, `kind: stepKindSchema.optional()`, `input: z.unknown().optional()`, `diff: z.array(toolDiffSchema).optional()` |
| `tool.finished` | `output: toolOutputSchema.optional()` |
| `notice` | `toolCallId: z.string().optional()` (set only for `auto_approved`) |

How `tool.updated` applies: each field it carries replaces that field on the step, and a field it
leaves out stays as it was. `"tool.updated"` goes into `RUN_EVENT_TYPES` right after
`"tool.started"`. Shared exports `STEP_KINDS`, `StepKind`, `ToolDiff` and `ToolOutput` with the
same fields.

### 2.3 Engine rules: `RunLog.append` (`packages/engine/src/events/log.ts`), one place for every producer
The pure helpers live in a new file, `packages/engine/src/events/tool-payload.ts`:
`boundDiff(raw: HarnessDiff[], isSensitive: (p: string) => boolean): ToolDiff[]` and
`boundOutput(raw: string, redact: (s: string) => string, exitCode?: number): ToolOutput`.
- `openTools` becomes `Map<id, { name: string; kind: StepKind | null }>`. `kind` is set by
  `started`/`updated`. `adoptOpenTools` keeps its signature and stores `kind: null`.
- `tool.updated`: dropped unless the call is open, and after the 20th update for one call. Its
  `input` passes through the existing `boundedInput` (16 KB).
- `diff` (on `started` and `updated`), applied per entry in order:
  1. sensitive path (`redactor.isSensitivePath`) → `omitted:"sensitive"`.
  2. NUL in either text → `binary`.
  3. When `oldText` is present, trim the common leading and trailing lines to 3 lines of context
     and set `startLine`.
  4. Either side over 24 000 chars → `too_large`.
  5. Once the call's running total of kept text passes 64 000 chars → `too_large`.
  6. Over 50 entries → the rest are dropped (the run's report still lists every file).
- **Sensitive edits:** when any diff path is sensitive, `input` is cut to
  `{ file_path | path }` only. Today a cli `Write .env` stores its content in `input`.
- `tool.finished.output`: kept only when the call's kind is `"terminal"`, and never when its
  command names a sensitive path as one of its words (`cat ~/.aws/credentials`); the command
  itself stays in `input`. Steps: last 65 536
  chars of raw, then `redactor.redact`, then the last 4 096 chars, then cut forward to the first
  `\n` if there is one in the first 200 chars. `truncated` is true when anything was cut.
  Redacting before the tail cut means a secret is never split by the cut and missed.
- After that, `redactJson(body)` runs as it does today. It covers every new string field.

### 2.4 Producers
- **Engine `packages/engine/src/runs/stream.ts`:** `start` becomes `tool.started` with
  `kind: ev.stepKind` and `diff`. `update` becomes `tool.updated` (harness origin and live only,
  as today). `end` becomes `tool.finished` with `output`.
- **`packages/engine/src/tools/proxy.ts`:** app tools send `kind: "app"` on both `tool.started`
  calls.
- **`packages/engine/src/tools/permission.ts`:** the `auto_approved` notice adds
  `toolCallId: request.toolCallId ?? undefined` (omitted when null).
- **`packages/engine/src/budget/estimate.ts`:** skips `phase: "update"`, so the estimate is
  unchanged and input is not counted twice.
- **ACP, `packages/acp/src/events.ts`:** the same rules cover Claude ACP, Codex and Antigravity.
  - Each start, update and end carries `input: profile.describe(view).input`, which the profile
    has already normalized to canonical keys (`command`, `file_path`, `url`, `query`,
    `description`), and `stepKind: stepKindOf(view, profile)`.
  - Diffs come from a new `ToolCallView.diffs` (`profile.ts`): every `type:"diff"` content,
    latest per path, kept by `mergeView`. `diff` stays as it is, for the bridge.
  - `OpenTool` gains `sent: string`, a JSON fingerprint of `{summary, stepKind, input, diff}`. On
    a frame after start, while the call is open and the fingerprint changed, emit `update`. In a
    completing frame the `update` goes before the `end`.
  - `end` gains `output` from `outputOf(frame)`: the frame's `content[]` items of
    `{type:"content", content:{type:"text"}}`, joined, with one wrapping ``` fence stripped. If
    none, `rawOutput` when it is a string, else `rawOutput.{output|stdout|stderr}` joined.
    `exitCode` comes from `rawOutput.{exitCode|exit_code}` when it is an integer.
    `clientCapabilities.terminal` stays `false` (`session.ts`): output arrives as content, never
    as a terminal id.
- **cli, `packages/plugins/claude/src/stream.ts`:** the input is complete at start, so cli sends
  no update.
  - `start` gains `stepKind: claudeStepKind(name)` and a `diff` built from the input:
    `Edit {file_path, old_string, new_string}` gives one entry. `MultiEdit.edits[]` gives one
    entry per edit, on the same path. `Write {file_path, content}` gives `newText` only.
  - `end` gains `output: { text }` from the `tool_result` content (a string, or its text blocks
    joined). The cli reports no exit code.
- **Not changed:** `packages/kernel/src/testing/fake-harness.ts`, and plugins that do not send the
  new fields. Every field is optional.

### 2.5 Kind mapping

| Transport | Where | Mapping (first match wins) |
| --- | --- | --- |
| ACP, all agents | `acp/src/events.ts` `stepKindOf` | `profile.appTool(view)` gives `app`. `profile.stepKind?.(view)` when not null. ACP `view.kind`: `execute` gives `terminal`; `edit`, `delete` and `move` give `edit`; `read` gives `read`; `search` gives `search`; `fetch` gives `web`; anything else gives `other`. |
| Claude (cli and ACP) | `plugins/claude/src/step-kind.ts` `claudeStepKind(name)` | `mcp__polvo__*` gives `app`. `Bash`, `BashOutput`, `KillShell` and `KillBash` give `terminal`. `Edit`, `MultiEdit`, `Write` and `NotebookEdit` give `edit`. `Read` gives `read`. `Glob`, `Grep` and `LS` give `search`. `WebFetch` and `WebSearch` give `web`. `Skill` gives `skill`. Anything else gives `other`. The ACP profile sets `stepKind: (v) => toolNameOf(v) ? claudeStepKind(toolNameOf(v)!) : null`. |
| Codex | default ACP mapping | A non-polvo MCP call gives `other`. |
| Antigravity | default ACP mapping | Add a `stepKind` hook only if recorded frames show non-standard kinds (check `plugins/antigravity/test/support.ts`). |
| App tools (proxy) | `engine/src/tools/proxy.ts` | Always `app`. |
| Stored runs, no `kind` | web `steps.ts` `legacyKind(name, origin)` | `origin` app or a `mcp__` name gives `app`. Otherwise the lowercased name goes through the Claude table above, then `shell`, `execute` and `terminal` give `terminal`, `fetch` gives `web`, and `edit`, `read` and `search` map to themselves. Anything else gives `other`. |

### 2.6 Web model (`apps/web/src/routes/chat/run.ts`, `steps.ts`)

```ts
// WorkStep gains:
kind: StepKind;                 // event kind ?? legacyKind(name, origin)
diff: ToolDiff[] | null;
output: ToolOutput | null;
// RunNote gains:
toolCallId: string | null;
```
- **`applyRunEvent`:**
  - `tool.updated` patches the step that has its `toolCallId` and recomputes `summary` with
    `stepWords`. An update for an unknown step changes nothing.
  - `tool.finished` sets `output`.
  - `notice` stores `toolCallId`.
- **`stepWords(step)`:** switches on `kind` first, reading the canonical input keys:
  - `terminal`: `commandWords`.
  - `edit`: "Writing X".
  - `read`: the notes and skill rules, then "Reading X".
  - `search`, `web`, `skill`: as today.
  - `app`: `APP_TOOLS`, then the summary.
  - `other`: today's name switch (todowrite, task) and `description`.
  The real command stays in `input.command` for the step's details.
- **`workRows`:** a note whose `toolCallId` matches a step is folded into that step (`allowed` is
  set, no extra row). A note with no `toolCallId` (a stored run) keeps today's text match. Only a
  note that matches neither becomes its own row.
- **Helper runs:** use the same reducer, so nothing more is needed.
- **UI slice reads:** `kind`, `summary`, `input.command`, `diff` (rendered with `lib/diff.ts`
  `lineDiff`), `output`, `ok`, `error`, `durationMs` and `allowed`.

## 3. Failure modes and invariants
- **Update after end, or for an unknown id:** `events.ts` emits nothing after `ended`, and
  `RunLog` drops it. Output in a late frame after `completed` is lost. This is accepted.
- **Update storm:** fingerprint dedupe plus a cap of 20 per call. Text deltas are never updates.
- **Name stays fixed at start:** `started` and `finished` carry the same name, as today.
  `kind`/`summary` can be corrected by `updated`.
- **Redaction:** every new string passes through the existing `RunLog` redactor
  (`redactor.redact`/`redactJson`: literal sources, token shapes, sensitive keys). There is no
  new mechanism. Its known gap is a secret the process never knew and no shape matches, printed by
  a command. That is the same exposure as text replies today, so it is proportionate.
- **Sensitive files:** no diff text and no input content for SAFE-5 paths. Output is kept only for
  `terminal` calls, so `Read .env` stores nothing new.
- **Restart:** adopted open tools have `kind: null`, so they keep no output. They are closed as
  failed anyway.
- **Replay:** a stored run with no `kind`, `diff`, `output` or `toolCallId` uses `legacyKind`, the
  `input` details as today, and the text match. Stored events are never rewritten.
- **Version skew:** web and API ship in one image. An old bundle ignores `tool.updated` because
  `isRunEvent` checks `RUN_EVENT_TYPES`.
- **Delegation progress** (`engine/src/delegation/delegation.ts`) keeps listening to
  `tool.started` only.

**Storage, rough figures for a 30-call run (40% terminal, 20% edits):**
- Today: about 600 B per call, so about 18 KB per run.
- After: started about 450 B, updated about 600 B, finished about 250 B, plus about 1.5 KB of
  output per terminal call and about 2 KB of trimmed diff per edit. That is about 2.2 KB per call,
  so **about 70 KB per run**.
- Worst case per call: input 16 KB (started and up to 20 updates are each bounded, so a long
  update stream is the outlier) + diff 64 KB + output 4 KB.
- cli Edit stores its text twice (in `input` and in `diff`). This is accepted for now.

## 4. Implementation DAG
`impl-contract` → (`impl-events` ∥ `impl-web-model`) → `impl-web-ui`. There is a new serial
step 0 because both slices compile against the same types, and the flow lists none.

**Slice 0, `impl-contract` (small, first):**
- `packages/kernel/src/points/harness.ts`
- `packages/kernel/src/points/run-events.ts`
- `packages/shared/src/run-events.ts`
- `packages/kernel/test/contracts.test.ts`
- `packages/shared/test/schemas.test.ts`
- the `packages/kernel/README.md` event table rows

**Slice A, `impl-events`:**
- `packages/acp/src/events.ts`
- `packages/acp/src/profile.ts`
- `packages/acp/test/events.test.ts`
- `packages/plugins/claude/src/stream.ts`
- `packages/plugins/claude/src/step-kind.ts` (new)
- `packages/plugins/claude/src/acp.ts`
- the Claude plugin's stream and ACP tests
- `packages/engine/src/events/log.ts`
- `packages/engine/src/events/tool-payload.ts` (new)
- `packages/engine/src/runs/stream.ts`
- `packages/engine/src/tools/permission.ts`
- `packages/engine/src/tools/proxy.ts`
- `packages/engine/src/budget/estimate.ts`
- their tests under `packages/engine/test/`

The flow lists none of the engine files today; they belong to slice A.

**Slice B, `impl-web-model`:**
- `apps/web/src/routes/chat/run.ts`
- `apps/web/src/routes/chat/steps.ts`
- `apps/web/src/mock/scripts.ts` (a script with `tool.updated`, a diff and output, for the UI slice)
- `apps/web/test/chat-run.test.ts`
- `apps/web/test/chat-steps.test.ts`
- `apps/web/test/mock-player.test.ts`

No file is in both A and B.

**Vero verifies:**
- The kernel contracts test parses every new field, and the union matches `RUN_EVENT_TYPES`.
- ACP: a call whose first frame has `rawInput:{}` gives `start` then `update` with
  `input.command`. A completing frame gives `update` before `end`, and `end` has `output`.
- `RunLog` caps, one test each: sensitive, binary, trim plus `startLine`, 24k, 64k, 50 entries,
  the 20-update cap, output tail and line cut, and a secret straddling the 4 KB boundary still
  redacted. Output is dropped for a non-terminal kind.
- `workRows`: a notice with `toolCallId` folds into its step; a stored run with no id keeps
  today's behaviour; an old fixture replays unchanged.
- Live: a long `sleep`-loop command over ACP shows its command while running, and the run has one
  row per command.

## 5. For the owner to decide
1. **Output only for terminal calls.** Read, search and web results keep no output. This keeps
   file contents out of the log. Recommended: yes.
2. **Tail size of 4 KB.** Raising it to 16 KB costs about +5 KB per terminal call. Recommended: 4 KB.
3. **cli `Write` over an existing file shows as all added**, because the input has no old text.
   The fix is to take `tool_use_result.originalFile` at the end and send a second diff on
   `tool.finished`. Recommended: accept it for now.
4. **Flow change:** add `impl-contract` before the two parallel slices, and give the engine files
   to `impl-events`.
