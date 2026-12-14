# @polvo/automations

Automations for polvo-bot: checking a graph, running it, firing it on time, and surviving a
restart in the middle (architecture section 9, requirements AUTO-1 to AUTO-20).

An automation is a small graph: one trigger, then steps. A **routine** is an automation that is
switched on. This package imports `@polvo/kernel`, `@polvo/db`, `@polvo/shared`, `@polvo/base`,
`zod` and node builtins. Everything
it needs from the engine (agent runs, tools, approvals, threads, budget, redaction) goes through
kernel service keys, so it never imports the engine or a plugin.

```ts
import { createAutomations } from "@polvo/automations";

const automations = createAutomations({ kernel: () => kernel, log });
const kernel = createKernel({ host: [automations.host /* registers core.* */], ... });
await kernel.load(plugins);

// per space, after kernel.openSpace(space):
await automations.openSpace(space); // recovers open runs, then arms triggers
automations.start(); // the 30 s tick
// on shutdown:
await automations.stop();
```

`kernel` is a getter because the kernel is built with `automations.host` in it.

## The graph

Stored as JSON on `automations.graph` (the kernel's `AutomationGraph`). At most 100 steps and 200
connections.

```json
{
  "nodes": [
    { "id": "every_morning", "type": "core.schedule", "config": { "at": "daily 08:00" },
      "position": { "x": 0, "y": 0 } },
    { "id": "find", "type": "core.call_tool",
      "config": { "tool": "research_web", "input": { "query": "octopus news" } },
      "position": { "x": 220, "y": 0 } },
    { "id": "any", "type": "core.branch",
      "config": { "left": "{{find.output.count}}", "op": "gt", "right": "0" },
      "position": { "x": 440, "y": 0 } },
    { "id": "write", "type": "core.prompt_agent", "label": "Write the digest",
      "config": { "agentId": "<agent id>", "prompt": "Summarise: {{find.output.items}}" },
      "policy": { "retries": 0, "onFailure": "stop" },
      "position": { "x": 660, "y": -80 } },
    { "id": "tell", "type": "core.send_message",
      "config": { "text": "{{write.output.text}}" }, "position": { "x": 880, "y": -80 } },
    { "id": "quiet", "type": "core.send_message",
      "config": { "text": "Nothing new today." }, "position": { "x": 660, "y": 80 } }
  ],
  "edges": [
    { "id": "e1", "source": "every_morning", "target": "find" },
    { "id": "e2", "source": "find", "target": "any" },
    { "id": "e3", "source": "any", "sourcePort": "true", "target": "write" },
    { "id": "e4", "source": "write", "target": "tell" },
    { "id": "e5", "source": "any", "sourcePort": "false", "target": "quiet" }
  ]
}
```

- A step id is `^[a-z][a-z0-9_]{0,31}$`. Other steps refer to it, so it is stable.
- `sourcePort` names the output handle; it is `out` when left away. Only `core.branch` has others.
- `policy` is optional per step: `retries` (0 to 10), `backoffMs`, `timeoutMs`, `onFailure`
  (`stop` or `continue`). Missing fields come from the step type, then from the kernel's defaults
  (0 retries, 5 s backoff, 2 minute timeout, stop).

### References

A step's settings may use results of earlier steps. Nothing is ever evaluated as code.

| Reference | Value |
| --- | --- |
| `{{trigger.<field>}}` | What started the run. |
| `{{nodes.<id>.output.<field>}}` or `{{<id>.output.<field>}}` | The result of an earlier step. Array items by number: `items.0.title`. |
| `{{automation.name}}`, `{{run.id}}` | The automation's name, the run's id. |
| `{{now}}` | When this attempt of the step started (ISO). |

- A reference that is the **whole value** keeps its JSON type (`"{{find.output.items}}"` passes the
  array). Inside a longer text everything becomes text (objects as JSON). Where the step's
  schema wants text and the value is not text, it is turned into text.
- A step can only refer to steps that lead into it. That is checked on save.
- A reference with no value when the step is about to run (its source was skipped, the field is
  not there) fails that step with a sentence saying which reference and why. It is not retried.
- Values are data: a value that itself contains `{{ }}` is not filled in a second time. Lookups
  touch own properties only; `__proto__`, `prototype` and `constructor` are refused.
- A step's result is plain JSON of at most 64 KB. Bigger data stays in the tool's own tables and
  a reference to it is passed on.

### Validation

`validateGraph(graph, lookup)` answers a list of `GraphIssue`:

```ts
interface GraphIssue {
  code: GraphIssueCode;          // see below
  severity: "error" | "warning"; // warnings do not stop a run
  message: string;               // a sentence for the owner; show it as it is
  nodeId?: string;               // the step to highlight
  edgeId?: string;               // or the connection
  field?: string;                // dotted path into the step's config: "input.query"
}
```

| Code | Meaning |
| --- | --- |
| `malformed`, `too_large` | Not a graph, or over the limits. Never stored. |
| `invalid_id`, `duplicate_id` | A step id is not usable or used twice. |
| `unknown_type` | No such step type in this space; names the plugin to switch on. |
| `no_trigger`, `many_triggers`, `trigger_has_input` | Exactly one trigger, and nothing leads into it. |
| `bad_edge` | A connection to nowhere, a double connection, a port the step does not have. |
| `cycle` | A loop, listed step by step. |
| `unreachable` | A step not connected to the trigger. |
| `invalid_config`, `invalid_policy` | Settings do not fit the step type; one issue per field. Includes: unknown tool, unknown agent, tool input that does not fit the tool. |
| `invalid_template`, `not_upstream`, `unknown_field` | A reference that cannot be read, points at a step that does not run before, or names a field the result does not have. For a trigger field `unknown_field` is a warning. |
| `nothing_to_do` | Warning: a trigger with nothing after it. |

Save rule: a graph with errors can be saved **while the automation is off** (a draft). It cannot
be switched on or run, and an automation that is on cannot be saved with errors.

## Step types

Ten core types, each passing the kernel's node conformance suite.

| Type | Kind | Config | Output | Notes |
| --- | --- | --- | --- | --- |
| `core.schedule` | trigger | `{ at }` | `{ scheduledFor, firedAt, by?, note? }` | `daily HH:MM`, `mon,wed HH:MM`, `every Nh` (N 1 to 24, from local midnight), in the space's time zone. No cron. |
| `core.manual` | trigger | `{}` | `{ by, note?, text, firedAt }` | Only "Run now". |
| `core.prompt_agent` | action | `{ agentId, prompt, workspaceId?, thread?, threadId?, notify?, harness?, model? }` | `{ text, state, sessionId, runId, costMicrousd }` | `agentId` `"main"` (`MAIN_AGENT_REF`) asks the space's main agent, read with `Sessions.mainAgent` on every try, so a change of main agent needs no edit; with none the step fails before any spend ("This space has no main agent, so nothing was asked. Open an agent in Agents and choose Make main agent.", `NO_MAIN_AGENT`). With `chat`, a picked chat that is still there but another agent's (the former main agent's) fails with `PICKED_CHAT_OF_FORMER_MAIN` rather than "gone". Then `Budget.check`, then `Runs.start`, then waits on the run. `thread`: `separate` (default, a session of its own, opened from the run), `agent` (the owner's main thread with that agent, from `Sessions.agentThread`) or `chat` (the chat `threadId` names, one of the owner's chats with that agent; refused on save without one). Before each try `chat` reads the chat with `Sessions.thread`: one deleted, archived, a child chat, a routine's thread or another agent's fails the step ("The chat this step posts in is gone. Pick another chat in the step."), never falling back to the main chat. 0 retries. With `agent` or `chat`, a chat that has a run going (the owner is talking, the agent handles a report) answers `busy`: the step waits its turn (`until`, asks again each minute under the same key) and fails as `timeout` when the chat stays busy past the step's `timeoutMs`, counted from the attempt's start. `notify` (default on; its schema says `default: true`) is for `agent` and `chat`: a turn there that ends well pushes to the owner's phone unless it is `false`, so a graph made before the field keeps pushing; a failed, timed-out or capped turn always pushes. The run finds its step from its idempotency key (`stepKey`/`stepOfKey`). |
| `core.call_tool` | action | `{ tool, input? }` | the tool's output | `Tools.invoke` with `grants = { tools: [tool], credentials: "plugin_slots" }`. An outward tool waits for its own approval. 2 retries for a `read` tool, else 0. |
| `core.branch` | action | `{ left, op, right? }` | `{ result }` | Ports `true` and `false`. `op`: `eq`, `ne`, `contains` (ignores case), `gt`, `lt` (numbers), `empty`, `not_empty`. |
| `core.wait_approval` | action | `{ summary, timeoutHours? }` | `{ decidedAt, decidedBy? }` | `Approvals.request`, default 24 h. Denied or expired fails the step (`denied` / `expired`). |
| `core.send_message` | action | `{ text, sessionId? }` | `{ messageId }` | Posts to the routine's own thread (`Sessions.routineThread`) unless `sessionId` is given. |
| `core.read_agent_runs` | action | `{}` | `{ localDate, localHour, started, queued, running, succeeded, failed, cancelled, capped, timedOut, childrenStarted }` | "Agent runs today": the space's agent runs created since local midnight (the space's time zone), by state, and the children leads started since then (`readRunsSince` in `@polvo/db`). `localDate` is YYYY-MM-DD, `localHour` 0 to 23, for an hours window in a branch. |
| `core.read_agents_working` | action | `{}` | `{ idle, runsActive, runsQueued, agents, childrenWorking, childrenStuck }` | "Agents working now": runs going and waiting for a slot with their agents' names, open children at work (`queued`, `running`, `waiting`) and stuck (`failed`, `conflicts`, `stopped`). `idle` is no run going or queued and no child at work (`readAgentsWorking`). |
| `core.read_waiting_on_owner` | action | `{}` | `{ count }` | "Waiting on you": open review items, pending approvals, change and pull request proposals waiting on a decision, and open pull requests the space's agents opened (drafts left out), each once (`readWaitingOnOwner`). |

The three read steps are pure reads of the space's records: they cost nothing (`paid` false), are
safe to repeat after a restart, retry twice, sit with the logic steps in the editor, and count as
gates for the run card (below). `createCoreNodes({ reads })` takes another reader for tests.

**Every run by hand** carries the trigger's own fields too (a schedule's `scheduledFor`), plus
`by`, `note`, `text`, `firedAt` and `manual: true`, so references to the trigger keep working.

**Outward steps always ask.** An outward tool step raises its own approval bound to the exact
content, also when a `core.wait_approval` step comes before it.

### A plugin adds a step type

Register a kernel `NodeType` in `enable`. Nothing in this package changes.

```ts
import { definePlugin, nodeFromTool } from "@polvo/kernel";

export default definePlugin({
  manifest: { id: "research", provides: ["tool_provider", "automation_node"], ... },
  enable(ctx) {
    ctx.register.tool(collectTool);
    ctx.register.node(nodeFromTool(collectTool, { type: "research.collect", label: "Collect" }));
  },
});
```

The type must start with `<plugin id>.`. The config schema is what the editor draws as a form
and what validation checks; the output schema is what references are checked against (use a
strict object so a misspelt field is caught on save). Field hints go in zod `.meta()`: `title`,
`description`, `examples`, `advanced: true`, and `widget` (`agent`, `workspace`, `tool`,
`tool_input`, `textarea`, `schedule`, `harness`, `model`). Run `nodeConformance` from
`@polvo/kernel/testing` on it.

A node may also carry the optional extras of `NodeExtras` (plain extra properties on the object):
`check` (save-time checks beyond the schema), `requires` (other plugins it needs), `policyFor`,
`paid`, `repeatable`, `outputFor`, `manualPayload`, `nextFire`, `category`. None is required. A
plugin's step counts as paid (the daily cap is checked before it) unless `paid` says otherwise.

## Running

### States

Run: `queued`, `running`, `succeeded`, `partial`, `failed`, `cancelled`, `skipped` (with
`skipReason` `missed`, `overlap` or `budget`).

Step: `pending`, `running`, `waiting`, `succeeded`, `failed`, `skipped`. A failed step has
`errorReason`: `error`, `timeout`, `budget`, `denied`, `expired`, `restart`, `cancelled`.

### The algorithm

`runner.advance(space, runId)` is all of it. It runs under a per-run lock in the process and a
`select ... for update` on the run row, after every result, every wake-up and at boot. The
decision itself is the pure function `planStep`.

1. The run executes the **graph snapshot** taken when it fired. Editing the automation never
   changes a run in flight.
2. A connection is *taken* when its source succeeded on that port, *not taken* when the source
   succeeded on another port, failed or was skipped.
3. A pending step is ready when all its incoming connections are decided. It runs if at least one
   was taken, else it is skipped. A join waits for every branch and runs if any arrived.
4. Ready steps start together, at most four at once per run.
5. Succeeded: output and port are stored. Waiting: the step holds no worker; it is woken by
   `run.finished` / `approval.resolved`, and by the tick. Failed: with attempts left it goes back
   to `pending` with `nextAttemptAt`; otherwise `stop` skips everything not yet started and lets
   running steps finish, `continue` lets the rest proceed.
6. With nothing pending, running or waiting the run closes: `succeeded` if nothing failed,
   `failed` if a `stop` step failed or no step succeeded, else `partial`.

A step that cannot even start (a reference with no value, a step type that is gone) fails at
once with the reason, without retries.

**Budget** (AUTO-13). The trigger manager asks `Budget.check` before firing: over the space's week
a scheduled firing is recorded as `skipped` / `budget`, a run by hand is refused. The
automation's own daily cap (`dailyCapMicrousd`, else the space default) is checked at firing and
again before every step that can cost money; over it the step fails with `budget`. The runner
adds each step's reported cost to the run. It never calls `Budget.record`: the engine's tool
pipeline and agent runs record their own spending.

**The run card.** One message per run in the routine's thread, with the card
`{ kind: "automation_run", automationId, automationRunId }`, under the key `<runId>:card`. The
card renders live from `automation.run.changed`. It is posted once the run has done something
worth a message (`earnsCard` in `runner/plan.ts`): a step starts that is not a gate (`isGate`: a
`core.branch`, a core read step, or a `core.call_tool` whose tool's effect is `read`; a tool that
writes, or one the space does not know, is not a gate), a step waits, the run fails, or it ends
with no step skipped. A run that only read and branched to nothing (the Work loop's "not now" hour)
posts nothing and adds no unread; it is still in the routine's run history. A firing that was skipped posts one line of
text instead (one line for a whole outage).

**Secrets.** Stored inputs, outputs and errors go through the kernel's `Redact`.

### Idempotency keys

| Where | Key |
| --- | --- |
| `ctx.idempotencyKey` (`Runs.start`, `Tools.invoke`) | `<automationRunId>:<nodeId>:<attempt>` |
| `core.send_message` | `<automationRunId>:<nodeId>` |
| The run card | `<automationRunId>:card` |
| A firing | `(automation_id, trigger_key)`: the slot's ISO time, `manual:<uuid>`, `retry:<runId>:<uuid>` |

### Recovery

All state is in `automation_runs` and `automation_node_runs`. `openSpace` and every tick do the
same three things, so the tick makes events a shortcut, not a dependency:

- **A step left `running`** had a worker that died. It becomes a failed attempt with reason
  `restart` and goes through the retry policy, without backoff. A step that is harmless to
  repeat (`core.branch`, `core.send_message`, `core.call_tool` with a `read` tool, any plugin
  step that says `repeatable`) is always run again, up to three restarts in a row. Any other step
  with no retries left fails with "The app stopped while this step was running, so it is not
  known whether it finished." and the owner decides (Retry).
- **A step left `waiting`** is checked again against what it waits for, with the same attempt
  and the same key. An approval decided or an agent run finished while the app was down is
  picked up here. An approved outward action is carried out once: the approval is used once.
  A `core.prompt_agent` waiting for a busy chat asks again when its minute is up; its key is
  unused until a run starts, and a start under a used key finds that run, so it starts one run.
  In `openSpace` this check runs in the background (`runner.recover`): resuming a step can run
  its long tail (a GitHub fix's repository checks take minutes), and boot must not wait on it
  before the API listens. The tick awaits it.
- **Every run `queued` or `running`** is advanced.

What this guarantees, and the test that shows it (`test/recovery.test.ts`, which kills the
runner after every single transition of a ten-step run and restarts it):

| Guarantee | How it is checked |
| --- | --- |
| The run reaches the same end state as a run nobody killed | status and every step status compared with the reference run, for every kill point |
| It closes once and then stays closed | exactly one `run.closed`; further ticks cause no transition and no side effect |
| No attempt of a step starts twice | `(step, attempt)` of every start is unique |
| A step not in flight at the kill runs once; one in flight runs at most twice, under different keys | executions counted per idempotency key |
| The approved outward action happens exactly once | one execution of the publish tool at every kill point |
| One run card and one closing message | counted in the thread |
| A step waiting for a busy agent chat starts exactly one agent run | a second run, whose chat refuses each key twice, killed after every transition; agent runs counted under its keys |

The honest limit: execution is at-least-once. If the app dies between a side effect and the row
update, a retried step repeats the side effect under a new key. That is why steps that change
the outside world have no retries by default and fail with `restart` instead.

**Cancel** marks pending steps `skipped`, running and waiting ones `failed` / `cancelled`, closes
the run as `cancelled`, aborts running steps through `ctx.signal`, cancels their agent runs and
their approvals. A result that arrives afterwards is dropped.

**Retry** makes a new run (`retryOf`) on the automation as it is now, with the old trigger
payload. A step keeps its earlier result when it succeeded, its definition did not change and
the same holds for everything leading into it; the rest runs again.

## Triggers

`TriggerManager` arms the trigger of every enabled automation when the space opens, re-arms after
a save, and disposes when it is switched off or its plugin is. Firing is one
`insert ... on conflict (automation_id, trigger_key) do nothing`: a firing happens once however
often it is reported, across restarts too.

- **Schedule.** One tick serves all spaces. Slots are computed in the space's time zone since
  the last slot the automation already has a run for (never from before the automation was last
  saved: switching it on does not replay the past).
- **Missed-fire policy.** A slot missed by less than 30 minutes runs now. An older one is
  recorded as `skipped` / `missed`, never run. At most the five latest missed slots are
  recorded, with one note in the thread.
- **Overlap.** A firing while a run is in progress is recorded as `skipped` / `overlap`.
- **Manual.** `runNow` works whatever the trigger and whether the automation is on or off. It
  throws `already_running` or `over_budget` instead of recording a skipped run.
- **Channel message and other plugin triggers** are plugin node types of kind `trigger`
  (`slack.message` from the kernel's `channelMessageTrigger`). They call `ctx.fire({ key,
  payload })` and need nothing here.

## Bundled automations

A plugin's `bundle.automations` are data. `install` copies one into the space, **switched off**
(AUTO-19), with `sourcePlugin`, `sourceKey`, `sourceVersion`, `sourceHash`. Entries with
`installOnEnable` are installed when the plugin is switched on. `AutomationView.source` says:

- `edited`: the copy differs from what was installed (moving steps on the canvas does not count).
- `updateAvailable`: the plugin now offers a higher version.

`previewUpdate` answers the step-level difference. `updateFromSource` replaces the copy; an
edited copy needs `{ force: true }` (`edited` error otherwise). The copy stays as it was: off
stays off.

In a bundled graph an agent is written by key (`"agentId": "agent:research/editor"`). On install
the keys become ids through `deps.bundleDeps`, which `apps/api` provides to install the bundled
agents and skills the automation lists. Without it, agents already in the space are matched by
their source key, oldest first (as the API's install picks one). `previewUpdate` installs nothing:
it asks `bundleDeps` with `install: false`, which finds the agents an install would use and writes
nothing, so a missing or deleted agent stays a key in the incoming graph.

An agent the owner deleted is never created again by an install, an update, a reset, a change of
an instance's parameters or a plugin switched on (#100): only the owner's own add from the Market
brings it back. `bundleDeps` names such agents in `deleted` (key to name) and leaves their keys
without an id. When a step of the rendered graph needs one, the write throws `agent_deleted`
(`deletedAgentsMessage`: who, and "Add it again from the Market first") before anything is
written. A plugin switched on still installs its `installOnEnable` copy, off, with the key left
in the step, which then reads "The agent it should ask no longer exists". A plugin's own step with
an `agentId` (GitHub's review and fix) gets the same check on save as `core.prompt_agent`, so an
automation that names a deleted agent cannot be switched on.

`"main"` (`MAIN_AGENT_REF`) is not a key: it is never swapped, so the installed graph is the same
in every space. When a prompt step holds it, `BundleDepsRequest.mainAgent` is true (`asksMainAgent`):
`apps/api` gives the space's main agent the automation's `skills`, and a space with no main agent
and no bundled lead gets the catalog lead, made the main agent. A lead the owner already has is
left as it is; the step then fails with `NO_MAIN_AGENT` until the space has a main agent.

Switching a plugin off switches off the automations that need it, with a `disabledReason`
sentence. Switching it on again does not switch them back on.

## For the API

Every method takes the `SpaceRef`. Errors are `AutomationError` with a `code` (`not_found`,
`invalid_graph`, `already_running`, `over_budget`, `wrong_state`, `plugin_disabled`, `edited`,
`space_closed`, `invalid_input`), a `message` to show as it is, and `issues` for `invalid_graph`.

| Route's job | Call | Answers |
| --- | --- | --- |
| List | `list(space)` | `AutomationView[]` |
| Read one | `get(space, id)` | `AutomationView \| null` |
| Create | `create(space, { name, description?, graph?, enabled?, dailyCapMicrousd? })` | `AutomationView` |
| Save, switch on or off | `update(space, id, patch)` | `AutomationView`; the version goes up only if the graph changed |
| Delete | `remove(space, id, by)` | `boolean`; cancels its runs |
| Validate without saving | `validate(space, graph)` | `GraphIssue[]` |
| Run now | `runNow(space, id, { userId, note? })` | the `AutomationRun`, `queued` |
| Run history | `listRuns(space, id, limit?)` | newest first, skipped firings included |
| Run detail | `getRun(space, runId)` | `{ run, nodes, graph, result, waitingOn }` |
| Cancel, retry | `cancelRun(space, runId, by)`, `retryRun(space, runId, by)` | the run |
| Editor catalog | `catalog(space)` | `EditorCatalog` |
| Bundled | `bundled(space)`, `install`, `previewUpdate`, `updateFromSource` | see above |
| Plugins page | `requiredBy(space, pluginId)` | automation ids |

`AutomationView` is `{ automation, issues, runnable, triggerSummary, nextRunAt, armed, armError,
source }`. `triggerSummary` is one line ("Every day at 08:00"); `nextRunAt` is set for a schedule
that is on.

Events emitted on the kernel bus: `automation.changed` and `automation.run.changed`. Consumed:
`run.finished`, `approval.resolved`, `plugin.enabled`, `plugin.disabled`, `plugin.reconfigured`.

### The editor catalog

```ts
interface EditorCatalog {
  nodeTypes: NodeTypeInfo[];  // triggers first, then actions, by type
  tools: ToolInfo[];          // what core.call_tool can run
  presets: NodePreset[];      // palette entries that are a step type with config filled in
  references: { syntax: string; description: string }[];
  branchOps: readonly string[];
  limits: { nodes: number; edges: number; outputBytes: number; maxParallel: number };
  defaultPort: string;        // "out"
}

interface NodeTypeInfo {
  type: string;               // "core.branch"
  kind: "trigger" | "action";
  pluginId: string;           // "core" for the built-in ones
  pluginName: string;
  label: string;
  description: string;
  category: "trigger" | "agent" | "tool" | "logic" | "message";
  ports: string[];            // output handles: ["out"] or ["true", "false"]
  policy: NodePolicy;         // the defaults a step of this type gets
  configSchema: JsonSchema;   // draw the form from this
  outputSchema: JsonSchema;
  outputs: { path: string; type: string; description?: string }[]; // for the reference picker
  mayAskApproval: boolean;
}

interface ToolInfo {
  name: string; title: string; description: string;
  effect: "read" | "write" | "outward";
  pluginId: string;
  needsApproval: boolean;     // outward
  paid: boolean;
  inputSchema: JsonSchema;    // the form under core.call_tool's "input"
  outputSchema: JsonSchema;
  outputs: { path: string; type: string; description?: string }[];
}
```

Schemas are JSON Schema from zod. Per field: `title`, `description`, `examples`, `enum`,
`widget`, `advanced`. A field with `widget: "tool_input"` is drawn from the chosen tool's
`inputSchema`. A field with `widget: "limit"` is an optional number behind a switch: off stores
nothing, on fills in `examples[0]`, and `limitLabel` names the number. The catalog has no presets today (`presets` is empty). The catalog is plain JSON.

## Tests

```sh
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_automations \
  pnpm --filter @polvo/automations test
POLVO_TEST_DB=sqlite pnpm --filter @polvo/automations test   # the same suites on SQLite
```

With neither `TEST_DATABASE_URL` nor `POLVO_TEST_DB=sqlite` the database suites skip and say so; the pure ones (slots, templates,
validation, planning, node conformance) still run. Tests use the kernel's fake services, an
injected clock and timers that never fire, so nothing sleeps. `test/pipeline.test.ts` runs the
research pipeline's shape (architecture 9.7) from a schedule tick to the digest in the thread.
