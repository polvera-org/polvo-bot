# Work loop: first run and goals (v0.2.1) — Architecture

- **Decision:** The hourly heartbeat never wakes the main agent until goals exist: `work_status`
  reads the goals in `work-loop.md` itself and folds "no goals" into `go`, so a goal-less hour
  costs no model turn, no message and no push. The ask to set goals lives on the routine's page
  (a banner, and a toast when it is switched on) and in the morning brief, never in the hourly
  chat. Goals are set and changed only in chat with the main agent; the routine's page shows them
  read-only with a "Set goals with Ori" / "Re-plan with Ori" button that opens that chat with a
  draft. Rounds that do wake are quieter: the routine's prompt shows as one line, the reply to an
  empty round is one line, and a routine's successful turn in the owner's chat does not push.

Base: `origin/dev` at 4e914509 (goal-first loop merged at 7169e59f). One branch, one implementer.

## 0. What happens today (evidence)

- **Each round that passes the gate is a visible turn in the owner's chat.** `core.prompt_agent`
  with `thread: "agent"` starts a run in the main agent's own chat
  (`packages/automations/src/nodes/actions.ts:164-201`, `Sessions.agentThread` then `Runs.start`
  with `origin.kind = "automation"`). The prompt shows as a left bubble headed "From an
  automation" with the whole prompt text (`apps/web/src/routes/chat/Conversation.tsx:70-75`,
  `MessageBubble` 79-131; the 900-char / 14-line clamp at 66-68 never triggers on a 6-line
  prompt). The agent's reply (at most 5 lines) follows.
- **Each of those turns also pushes "Ori is done"** to the owner's phone when they are away:
  `runNotice` (`apps/api/src/push/notices.ts:99-135`) only stays quiet for delegated runs and
  child chats (`notices.ts:232-234`); a routine's run in the agent chat is neither.
- **No goals, today:** the gate (`go`) knows nothing about goals
  (`packages/engine/src/orchestration/work-status.ts:114-148`), so every idle hour inside
  06:00–22:00 wakes the agent, which reads that `work-loop.md` is missing, "says so in one line
  and stops" (`packages/bundles/content/skills/work-loop/SKILL.md:20`). That is up to 16 model
  turns, 16 bubbles + replies and 16 pushes a day, all saying the same thing. A note holding the
  template's `<...>` placeholders, or no goals, is not handled: the agent builds by Priority.
- **No silent-turn machinery exists.** Message authors are `owner | agent | automation | system |
  channel` (`packages/shared/src/sessions.ts:143`); there is no hidden or silent message, and
  adding one is engine + DB + web work. The cheap lever is not waking the agent at all.
- **The graph can already skip the turn.** `core.branch` on `{{nodes.status.output.go}}`
  (`hourly-work-loop.json` node `go`) ends the run with no agent step and no message; the
  automation run is only listed on the routine's page. An automation run's end pushes nothing
  (`notices.ts` has approval, run and review sources only).

## 1. Shapes considered and trade-offs

### Gate: where "no goals" stops the hour

- **Shape A (chosen): goals inside `work_status`.** The tool reads `work-loop.md` from shared
  memory (the host already reads that folder: `packages/engine/src/runs/memory.ts:162-176`,
  `@polvo/workspaces` `readMemoryFile`), always reports `goals` and `goalCount`, and with the new
  input `requireGoals: true` makes `go` false and `why` "No goals yet…" when they are not set.
  The existing branch skips the turn; the lead's re-check before a claim (SKILL.md section 6,
  same inputs) gets the same answer; the morning brief reads `goals` without gating.
  - Pros: zero model turns and zero messages for a goal-less hour; one rule in one place (the
    parser), shared by the gate, the lead's door and the web; no graph shape change.
  - Cons: the generic `work_status` learns one file name of one skill. Contained: the name is a
    constant next to the parser, and gating is opt-in (`requireGoals` defaults to false, so an
    edited v2 copy behaves as before).
- **Shape B (rejected): the skill alone.** The round wakes, sees no goals, replies one line.
  Rejected: still up to 16 paid turns, bubbles and pushes a day; it is exactly today's problem
  made shorter.
- **Shape C (rejected): a second tool (`work_goals`) and a second branch.** Cleaner separation,
  but two branches in the graph, a second contract to freeze, and the lead's re-check would need a
  second call to stay consistent. More moving parts for the same bit.

### Where goals are edited: text area versus chat

- **Shape A (chosen): chat edits, the routine's page reads.** A read-only Goals block on the
  routine's page (the goals list, or a "No goals yet" banner) with one button that opens the
  owner's chat with the main agent and leaves a draft in the composer.
  - Cheap: the read path exists (above); the "open the chat with a draft" pattern exists
    (`apps/web/src/lib/messageAgent.ts:8-13,34-40`, `{ before: (id) => writeDraft(id, text) }`,
    used at `apps/web/src/routes/pages/PagesPage.tsx:110`). New: one read route, one hook, one
    component.
  - Keeps decision 3 whole: a change of goals still goes propose → agree → re-rank → write
    (`references/replan.md`).
- **Shape B (rejected for v0.2.1): a text area on the routine's settings that edits the Goals
  section.** Possible, but not cheap:
  - There is no write path for memory from the web or API. The only memory routes are a
    read-only folder list (`apps/api/src/modules/agents/agent-memory.routes.ts:15-19`) and a run's
    undo; `memory-files.ts` is read-only by design (`packages/workspaces/src/memory-files.ts:1`).
  - Memory is a git repository committed after each run (`recordRunMemory`,
    `packages/engine/src/runs/memory.ts:31-46`; `packages/workspaces/src/memory.ts`). A host
    write needs the memory lock, a commit with its own attribution, and a rule for a run of the
    main agent writing the same note at the same moment (lost update either way).
  - Section editing means a round-trip parser that rewrites one section of a free-form markdown
    note without touching the rest, plus validating each done-when.
  - The routine's page has no per-automation custom fields: `AutomationDetail.tsx` is generic
    (State group at 386-435); settings live in the graph editor's step forms. A custom field
    there is a new extension point.
  - It skips the re-rank step of a re-plan (decision 3).
  - Deferred to "Later" (section 5).

### The ask: where "please set goals" appears

- **Chosen:** on the routine's page (persistent banner, passive) + one toast when switched on +
  the morning brief's first line while goals are missing (at most once a day, and only if the
  owner turned the brief on). No hourly ask, no chat message from the app.
- **Rejected:** a chat message from the main agent when the routine is switched on. There is no
  "switched on" trigger (triggers are `core.schedule`, `core.manual`, plugin ones:
  `packages/automations/src/nodes/triggers.ts`), so it needs a new event + a paid turn; the toast
  and banner say the same thing for free.

## 2. Frozen contracts and boundaries

### 2.1 The goals rule (one parser, `packages/engine/src/orchestration/work-goals.ts`, new)

```ts
export const WORK_LOOP_NOTE = "work-loop.md";             // in the space's shared memory folder
export const WORK_GOAL_STATES = ["set", "missing", "empty", "placeholder", "unreadable"] as const;
export type WorkGoalState = (typeof WORK_GOAL_STATES)[number];
export interface WorkGoals { state: WorkGoalState; goals: string[] }  // goals only when "set"

/** Pure. The note's text → its goals. Never sees "missing" or "unreadable" (the reader's). */
export function readWorkGoals(text: string): WorkGoals;
```

The rule, exactly:

1. Drop a leading front matter block (`---` line … `---` line).
2. The goals header is the first line matching
   `/^\s*(?:[-*+]\s+|#{1,6}\s+)?(?:short-term\s+)?goals\b/i` (the template's
   `- Short-term goals (most important first):`, or a `## Goals` heading). None: `empty`.
3. The section is every line after the header up to the next heading (`/^#{1,6}\s/`), the next
   top-level bullet at column 0 (`/^[-*+]\s/`), or the end.
4. A goal is a section line matching `/^\s*\d+[.)]\s+(\S.*)$/`; its text is the capture, trimmed.
   Other lines are ignored.
5. A goal whose text matches `/<[^<>\n]+>/` still holds a template placeholder and does not count.
6. No goal lines: `empty`. Goal lines but none counts: `placeholder`. Otherwise `set`, with the
   counted goals in order, at most 10, each cut to 300 characters.

The reader adds the other two states: the note is not there → `missing`; any refusal other than
`not_found` (binary, unreadable, a link) or a thrown read → `unreadable`. Both fail closed (the
loop treats them as no goals). A goal without a "Done when:" still counts here; saying it lacks
one is the skill's job (the brief), not the gate's.

### 2.2 Reading the note (engine)

`packages/engine/src/runs/memory.ts`: export one function and expose it on `EngineMemory`.

```ts
export type SharedNote =
  | { ok: true; text: string; modifiedAt: string }      // text redacted whole (redactLines)
  | { ok: false; reason: "not_found" | "unreadable" };

// EngineMemory gains:
sharedNote(space: SpaceRef, name: string): Promise<SharedNote>;
```

Roots `[{ name: "shared", dir: <memoryRoot>/_shared }]` with the space's `runAs`, read through
`workspaces.readMemoryFile(o, "shared/" + name)`: every path rule stays in `@polvo/workspaces`.
Mirror `files.read` in the same file for redaction. `modifiedAt`: take it from
`listMemoryFiles(o, "shared")` for that entry, or from the read if Ayan finds it cheaper; ISO
string either way.

Then `readNoteGoals(read: (space, name) => Promise<SharedNote>, space): Promise<WorkGoals &
{ modifiedAt: string | null }>` in `work-goals.ts` maps `SharedNote` to the five states.

### 2.3 `work_status` (engine, `work-status.ts`)

Input, one field added:

```ts
requireGoals: z.boolean().default(false)
  .describe("When true, go is false until work-loop.md in shared memory holds goals. Default false."),
```

Output, two fields added (always present, whatever `requireGoals` says):

```ts
goals: z.enum(WORK_GOAL_STATES),
goalCount: z.number(),
```

`decideWorkStatus(input, counts, clock, goals: { state: WorkGoalState; count: number })`.
`go` becomes `(!input.requireGoals || goals.state === "set") && idle && hours && left > 0 &&
ownerFree`. `why` checks goals **first** when `requireGoals` is true (nothing can start without
them, and it is the one reason the owner can act on from the routine's page):

| state | `why` |
| --- | --- |
| `missing` | `No goals yet: work-loop.md is not in shared memory.` |
| `empty` | `No goals yet: work-loop.md lists none.` |
| `placeholder` | `No goals yet: work-loop.md still holds the template's placeholders.` |
| `unreadable` | `Could not read work-loop.md in shared memory, so nothing starts.` |

Wiring (the reader is injected, so `work-status.ts` stays free of path code):

- `workStatusHost(deps: { readNote: (space, name) => Promise<SharedNote> })` and
  `workStatusKernelTool(deps)`; in `apps/api/src/compose.ts:398`,
  `workStatusHost({ readNote: (space, name) => engine.memory.sharedNote(space, name) })`
  (the engine is made later at line 425; the closure runs only at tool time, as `kernel: () =>
  kernel` does above it).
- `workStatusTool(deps)` (the lead's door) in `packages/engine/src/orchestration/index.ts:121`,
  with a reader built from the orchestration context's `spaces`, `workspaces` and redactor
  through the same exported function as `sharedNote`.
- Update the tool's `DESCRIPTION` with one sentence on `requireGoals` and `goals`.

### 2.4 Read route for the web

- Shape (`packages/shared/src/work.ts`, export from the package index):

  ```ts
  export const workLoopGoalsSchema = z.object({
    state: z.enum(["set", "missing", "empty", "placeholder", "unreadable"]),
    goals: z.array(z.string()),            // in order; empty unless state is "set"
    modifiedAt: isoDate.nullable(),        // the note's, null when missing
  });
  export type WorkLoopGoalsDto = z.infer<typeof workLoopGoalsSchema>;
  ```

  The enum's values must equal `WORK_GOAL_STATES` (a test compares them, like the closed sets in
  that file).
- Route: `GET /api/work-loop/goals` in `apps/api/src/modules/work/work-loop.routes.ts`, exporting
  `workLoopRoutes(app, ctx)`, called in `apps/api/src/app.ts` beside `workRoutes` (line 190).
  Fixed note name, no path parameter. Open to any member of the space, like the Work strip
  (`work.routes.ts:1-4`). Mapper `workLoopGoalsDto` in `apps/api/src/dto/memory.ts`.
- Web: `getWorkLoopGoals` and `useWorkLoopGoals(enabled: boolean)` in `apps/web/src/api/work.ts`
  (query key `["work-loop", "goals"]`, refetch on window focus, so a goals chat shows on return);
  the same route in `apps/web/src/mock/domains/work.ts` (default `set` with two sample goals; one
  test sets `missing`).

### 2.5 The routine's page (web)

New `apps/web/src/routes/automations/WorkLoopGoals.tsx`, rendered by `AutomationDetail.tsx`
after the action buttons (line 384) and before the State group. Shown only when the graph has a
`core.call_tool` node whose `config.tool === "work_status"` (works for copies and both routines).
The agent is the graph's `core.prompt_agent` node's `config.agentId`; its name from the
automation context (`useAutomationContext().agentOf`).

- `state` is `set`: a `RowGroup` titled "Goals" with the goals as a numbered list (plain text,
  no markdown rendering needed), the line "Goals change only in your chat with <Name>." and a
  `NavRow` "Re-plan with <Name>" (draft: `Let's re-plan the work loop's goals.`).
- Any other state: a `Banner tone="info"` titled "No goals yet", body "The work loop starts
  nothing until you and <Name> agree on your first goals. Until then it checks quietly and says
  nothing.", action `Button size="sm"` "Set goals with <Name>" (draft: `Let's set the work
  loop's first goals.`). `unreadable` uses the title "Couldn't read your goals" and the same
  button.
- The button: `useMessageAgent().message(agentId, { before: (id) => writeDraft(id, draft) })`.
  It drafts; it never sends. The owner presses send.
- The switch (`toggle`, `AutomationDetail.tsx:185-209`): on a successful switch-on of a
  work-loop routine whose goals are not `set`, the toast reads title `<name> is on`, description
  `It starts nothing until you set goals with <Name>.`, action `{ label: "Set goals", onClick:
  <the same chat opening> }`. Every other toast stays as it is.
- Only `@polvo/ui` components; check light and dark; no new raw colour.

### 2.6 Quieter turns that do wake (web + api)

- **One-line routine prompt.** In `MessageBubble` (`Conversation.tsx:79-131`), a message with
  `author === "automation"` is clamped to one line until "Show all" is pressed, whatever its
  length: a new modifier `bubble__text--line` (`-webkit-line-clamp: 1; line-clamp: 1`, next to
  `.bubble__text--clamped` in `chat.css:506`), and the "Show all"/"Show less" button always shown
  for it. The "From an automation" header stays.
- **No push for a routine's successful turn in the agent chat.** `RunFacts` gains
  `fromRoutine: boolean`, set in `createNoticeSource().run` as `run.origin === "automation" &&
  thread.kind === "agent"` (`Run.origin` is `packages/db/src/repos/conversation-rows.ts:268`).
  `runNotice` returns null for `fromRoutine && state === "succeeded"`. Failed, timed-out and
  capped turns still push: those need the owner. Review-queue pushes (a pull request opened) are
  untouched and remain the loop's "needs you" signal.

### 2.7 Bundle content (draft text, in the skill's voice)

Versions: `core/work-loop` 5 → 6, `core/hourly-work-loop` 2 → 3, `core/morning-brief` 1 → 2.
Then `pnpm --filter @polvo/bundles lock`.

**`hourly-work-loop.json`**

- `status.config.input`: `{ "dailyChildCap": 8, "awaitingOwnerCap": 6, "fromHour": 6,
  "toHour": 22, "requireGoals": true }`.
- `loop.config.prompt`: the `Gate:` list gains `, requireGoals true` (the content test checks the
  prompt names every input as `<key> <value>`). The last sentence becomes `Answer in at most 5
  lines; a round that starts nothing answers in one.`
- `whenOn`: replace "and a work-loop.md note in shared memory naming the board and your goals"
  with "and your goals: until you set them with your main agent, it checks quietly each hour and
  wakes no one". Keep "readies 3 Backlog issues a day" and "change the same numbers in the prompt"
  (pinned).

**`morning-brief.json`**

- `brief.config.prompt`: after `waiting on me: {{nodes.status.output.awaitingOwner}}.` add
  ` Goals: {{nodes.status.output.goals}}.`
- `whenOn`: add after "and one question.": " With no goals set yet, it opens by offering to set
  them with you."

**`SKILL.md`**

- Front matter `description`: `Use this when the Work loop or Morning brief routine wakes you, or
  the owner asks you to run the board, set or re-plan the loop's goals, pick the next issues or
  brief them on the board.`
- Section 1, item 1, replaces the "Missing: …" sentence:

  > 1. Settings: `work-loop.md` in the shared memory folder (the board, the folders in scope, the
  >    owner's goals with a done-when each, their preferences). No goals in it (see No goals
  >    below): start nothing and spec nothing, write nothing, and answer in one line:
  >    "No goals yet: say 'set goals' when you want to plan them." The routine skips you while
  >    there are none, so this is rare.

- Section 8, appended: `A round that started, nudged and returned nothing: one line, "Nothing to
  start: <why, in a few words>."`
- New section `## No goals`, between `## Goals` and `## Trust`:

  > There are no goals when `work-loop.md` is missing from the shared memory folder, when it has
  > no goals list (the `Short-term goals` line and its numbered goals), or when every numbered
  > goal still holds a `<...>` placeholder from the template. A goal with a `<...>` in it is not a
  > goal: leave it out. `work_status` says the same in its `goals` field.
  >
  > Without goals the loop builds nothing and specs nothing, whoever asks for a round. When the
  > owner asks you to run the board anyway, say goals come first and offer to set them now
  > (`references/replan.md`, First goals). Never write goals the owner has not agreed to.

**`references/replan.md`**, new section after `## Never`:

> ## First goals
>
> There are no goals yet (SKILL.md, No goals), and the owner asked to set them or said yes to the
> brief's offer. The loop builds and specs nothing until you agree on them. The steps above
> hold, with these changes:
>
> 1. **Find the board.** `references/board.md`, Find the board. `gh` refused, or no board found:
>    say what the owner must set up, and stop here.
> 2. **Propose.** Read the board and the open milestones. Propose one to three goals, most
>    important first, each with a done-when GitHub can answer. Propose the folders in scope: the
>    workspace folders whose repositories have issues on the board. Say the defaults for the
>    rest: builds per round 4, specs per day 3, finish epics before starting new ones.
> 3. **Agree.** The owner changes, drops or adds. Agreed when they say so.
> 4. **Re-rank the board.** As in step 3 above. Often nothing needs to change: say so and go on.
> 5. **Write.** Write the whole note from `references/settings-template.md` with nothing in
>    `<...>` left: the Board line, the folders, the agreed goals with their done-whens, and the
>    Preferences line. List it in the shared `INDEX.md`. Write a line in today's ledger: first
>    goals set. Tell the owner the next round starts within the hour, inside the loop's hours.
>
> One question at a time. The owner may stop at any step; nothing is written until step 5.

**`references/brief.md`**, `## Goal check`, a first bullet:

> - No goals (the routine's prompt says `Goals: missing`, `empty`, `placeholder` or
>   `unreadable`; SKILL.md, No goals): the brief opens with its one question: "There are no
>   goals yet, so the work loop starts nothing. Shall we set the first ones now? It takes a few
>   minutes." Then brief the rest from the board as usual, if it was found. Ask it here only,
>   once a brief; never in a round.

And in `## Shape`, item 7, after "Every goal looks done: …": `No goals: the first-goals question
comes first instead.`

**`references/settings-template.md`**: after the code block's first paragraph, one line:
"Easier: ask the lead to set your first goals. It proposes them from your board and writes this
note for you (`references/replan.md`, First goals)."

The skill body stays under the 150-line pin (111 now, about +12).

### 2.8 Patterns to mirror

- Pure decision + thin tool: `decideWorkStatus` / `workStatusKernelTool`
  (`work-status.ts:114-179`) and their tests (`packages/engine/test/orchestration/work-status.test.ts`).
- Shared-folder read with redaction: `createRunMemory().files.read` (`runs/memory.ts:205-232`).
- Chat with a draft: `PagesPage.tsx:110`.
- Push quiet rule: the `delegated` fact (`notices.ts:89-101`, test `apps/api/test/review.test.ts:66`).
- A route file of an existing domain: `apps/api/src/modules/work/work.routes.ts`.

## 3. Failure modes and invariants

- **Fail closed on goals.** Missing, empty, placeholder or unreadable note → `go` false when
  `requireGoals`. A bug in the parser can only make the loop quieter, never build without goals
  (decision 1).
- **Read-only everywhere.** Nothing in this change writes memory from the host. The only writer
  of `work-loop.md` is the main agent, in chat, after agreement (decision 3). No lock or conflict
  rule is needed.
- **Idempotent and repeatable.** `work_status` stays a read (`effect: "read"`, retried twice by
  `core.call_tool`). The web read is a GET. The draft button only writes local storage.
- **No new trust edge.** The route reads one fixed file name in the shared folder, with every
  path rule of `memory-files.ts` and the run user's permissions; text is redacted before it
  leaves the engine. No path parameter reaches the reader. Goal text shown in the web is plain
  text, not rendered markdown.
- **Backward compatible.** `requireGoals` defaults to false; an installed v2 Work loop (including
  an edited one) keeps today's gate; the new skill text then handles no goals in the round with a
  one-line answer. Existing `work_status` callers get two more output fields and nothing else.
- **Brief untouched in shape.** The brief still has no branch and still runs with work in flight;
  it only reads `goals` (content test "the brief runs daily … starts nothing" stays green).
- **What must not break:** the content pins on ranking, re-plan order and the Never list
  (`packages/bundles/test/content.test.ts:584-835`); the contract test that runs every bundled
  routine once and expects its first step to succeed (`apps/api/test/contract/automations.test.ts:412-420`:
  with no note, `work_status` succeeds with `go: false`); the market mock mirror of versions
  (`apps/web/test/market-mock.test.ts:124-175`).
- **Noise budget after the change, with the owner's limits (06–22, 40 a day, pause at 8
  waiting):** no goals → 0 turns, 0 messages, 0 pushes a day (16 automation runs listed only on
  the routine's page). Goals set → a turn only when the space is idle and under both caps; each
  shows one prompt line and at most 5 reply lines (1 when empty), no push on success. The
  remaining noise is an idle space with goals and nothing Ready: up to one prompt line + one
  reply line per hour. Back-off for that is "Later".

## 4. Implementation DAG seams

One branch (`feat/work-loop-first-run` from `origin/dev`), one implementer. Slices in order of
dependency; S2, S4 and S5 may go in parallel once S1's names exist, because every shared name is
frozen above.

| Slice | Files | Depends on |
| --- | --- | --- |
| S1 engine: parser, reader, gate | `packages/engine/src/orchestration/work-goals.ts` (new), `work-status.ts`, `orchestration/index.ts`, `runs/memory.ts`, `packages/engine/src/index.ts` (exports) | — |
| S2 bundles: content | `content/automations/hourly-work-loop.json`, `morning-brief.json`, `content/skills/work-loop/SKILL.md`, `references/replan.md`, `brief.md`, `settings-template.md`, `test/content.test.ts`, `test/versions.lock.json` | S1 names (`requireGoals`, `goals`, `goalCount`) |
| S3 api: route, wiring, push | `packages/shared/src/work.ts`, `apps/api/src/modules/work/work-loop.routes.ts` (new), `apps/api/src/app.ts`, `apps/api/src/dto/memory.ts`, `apps/api/src/compose.ts`, `apps/api/src/push/notices.ts` | S1 |
| S4 web | `apps/web/src/api/work.ts`, `apps/web/src/mock/domains/work.ts`, `apps/web/src/routes/automations/WorkLoopGoals.tsx` (new), `AutomationDetail.tsx`, `automations.css`, `apps/web/src/routes/chat/Conversation.tsx`, `chat.css`, `apps/web/src/mock/fixtures/market.ts` and `automations-bundled.ts` (versions, prompt, input) | S3's shared schema |
| S5 docs | `CHANGELOG.md` (Unreleased), `packages/bundles/README.md` (work loop paragraph, automations table), `docs/market.md`, `docs/orchestration.md`, `packages/engine/README.md`, `apps/api/README.md` (route list) | S1–S4 settled |

Shared-file warnings: `packages/shared/src/work.ts` is S3's; S4 only imports it. The two web mock
fixtures are S4's but copy S2's text and versions: edit them after S2. `compose.ts` is S3's only.

### Tests to add or change

- **Engine** (`packages/engine/test/orchestration/work-status.test.ts`, plus a new
  `work-goals.test.ts`):
  - `readWorkGoals`, table-driven: the template as shipped → `placeholder`; template with goal 1
    filled and goal 2 left → `set` with 1 goal; `## Goals` heading form → `set`; front matter
    only → `empty`; header with no numbered lines → `empty`; a section ended by the next
    top-level bullet (Preferences) does not swallow it; 12 goals → 10; a 400-char goal → 300.
  - `decideWorkStatus`: `requireGoals` with each non-`set` state → `go: false` and the exact
    `why` above, even when busy; `requireGoals` false → `go` unchanged, `goals` still reported;
    `workStatusOutput.parse` accepts the new shape.
  - The kernel tool with a fake `readNote` (`not_found`, `unreadable`, text); the lead's door
    reports the same `goals`.
  - `sharedNote`: reads `_shared/work-loop.md`, `not_found` without it, refuses a dot-name or a
    link (one case each), redacts a token in the text.
- **Bundles** (`packages/bundles/test/content.test.ts`): `STATUS_INPUT` gains `requireGoals`;
  `STATUS_OUTPUT` gains `goals`, `goalCount`; the hourly input `toEqual` gains `requireGoals:
  true`; the brief prompt contains `{{nodes.status.output.goals}}`; pins for: the No goals
  section (missing / no list / every goal a placeholder; builds and specs nothing), section 8's
  one-line empty answer, replan's First goals steps in order (Find the board, Propose, Agree,
  Re-rank, Write) and "nothing is written until step 5", the brief's first-goals question and
  "never in a round". Versions lock refreshed.
- **API**: a contract test for `GET /api/work-loop/goals` (no note → `missing`; a written note →
  `set` with its goals; template → `placeholder`), mirroring `apps/api/test/memory.test.ts` for
  writing the file; `runNotice` with `fromRoutine` (succeeded → null; failed → notice) beside
  `apps/api/test/review.test.ts:66`; the existing bundled-routine run test stays green.
- **Shared**: the enum equals `WORK_GOAL_STATES` (beside the existing closed-set comparison).
- **Web**: `WorkLoopGoals` renders the list when `set` and the banner otherwise, and the button
  leaves the draft and opens the chat (mock); the switch-on toast for a goal-less work loop; an
  automation bubble is one line with "Show all"; `market-mock.test.ts` versions match.
- **Browser check** (`agent-browser`, light and dark): the routine's page in both goal states,
  the toast, the one-line bubble expanded and collapsed; hover against active on the new rows.

### Verification surface for Vero

1. With no `work-loop.md`, run the Work loop by hand: the run ends at the branch, `why` reads "No
   goals yet: work-loop.md is not in shared memory.", the owner's chat gains nothing, no push.
2. With the template copied unfilled: same, with the placeholder `why`.
3. Run the Morning brief with no goals: its prompt carries `Goals: missing`; the brief opens with
   the first-goals question and starts nothing.
4. Press "Set goals with Ori": the chat opens with the draft, unsent.
5. After goals are written: the routine's page lists them; the next manual run of the Work loop
   wakes the agent (when idle); its prompt bubble is one line; no "is done" push.
6. Gate integrity: `requireGoals` false keeps the old `go` truth table (existing tests unchanged,
   not weakened); no test loosened to pass.

## 5. Later (not in v0.2.1)

- **Goals text area** on the routine's page. Needs: a host write path into the memory repository
  (memory lock, a commit attributed to the owner, a conflict rule against a running turn), a
  section-preserving rewrite of `work-loop.md`, done-when validation, and a decision on whether
  an owner's direct edit skips the re-rank step. Revisit if owners ask for it after using the
  chat flow.
- **Empty-round back-off.** With goals set and nothing Ready, an idle hour still wakes the agent
  for a one-line answer. A back-off (after a round that started nothing, skip until a child
  closes, the awaiting count changes, or N hours pass) needs `work_status` to know the routine's
  last wake; the engine cannot see the owner moving cards on the board, so it needs a cap.
- **A per-step "notify" option** on `core.prompt_agent`, if the owner wants the brief to push
  while the hourly loop stays quiet (needs the option carried onto the run).
- **A "switched on" trigger** for a one-time welcome turn, if the banner and toast prove too
  quiet.
