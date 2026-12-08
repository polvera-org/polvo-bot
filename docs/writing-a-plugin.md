# Writing a plugin

How to add a plugin to Polvo, with the GitHub plugin (`packages/plugins/github`) as the worked
example. Every file named here exists; open it next to this page.

For the full type contracts (harness, tool, channel, node, bundle, settings as data, service keys,
run events) see the [kernel README](../packages/kernel/README.md). For the step-by-step package
setup see [Patterns › Add a plugin](patterns.md#add-a-plugin). This page is the why and the how
in between.

## What a plugin is

A plugin is an object handed to the kernel at boot. It runs **inside the API's Node process**.
There is no discovery, no plugin code in the browser, and no sandbox around plugin code: a plugin
can do anything the process can. Everything below that limits what a plugin does is a guard rail
for honest code and a record for review, not a security boundary. The [security notes](security.md#plugins-are-trusted-code)
say the same.

```text
load(host)        once per process, at boot: provide process-wide services, read host.env
enable(ctx)       once per (space, plugin) while it is on: register tools, nodes, channels, harnesses
health(ctx)       on demand: is it ready in this space?
action(ctx, id)   a settings button
facts             data for the plugins page, also while the plugin is off
bundle            data: agents, skills, automations it ships
```

## 1. The manifest

`packages/plugins/github/src/plugin.ts`, `manifest`:

```ts
manifest: {
  id: "github",                 // ^[a-z][a-z0-9-]{1,30}$; "core" is reserved for the host
  name: "GitHub",
  version: "0.1.0",             // semver, checked
  apiVersion: 1,                // required: the kernel contract it was written against
  icon: "github-logo",          // a Phosphor icon name for the plugins page
  summary: "…", description: "…",
  provides: ["tool_provider", "automation_node", "bundled_content", "ui"],
  defaultEnabled: false,
  uses: {
    services: ["runs", "approvals", "audit", "budget", "redact", "bundled-agents",
               "managed-workspaces", "sandbox", "tools"],
    secrets: ["token"],
    hosts: env.allowedHosts,    // shown on the plugins page
    emits: ["github.run.changed"],
  },
  settings: { fields: [ /* the token (kind "secret") and the "paused" toggle */ ] },
}
```

- **`apiVersion`.** The kernel accepts the versions in `KERNEL_API_VERSIONS`
  (`packages/kernel/src/plugin.ts`, today `[1]`). Any other value, or none, is refused at `load`
  with `invalid_manifest`. The whole manifest is checked by a Zod schema
  (`packages/kernel/src/manifest.ts`): id, semver `version`, `requires` naming loaded plugins,
  and so on.
- **`provides`** lists exactly the kinds of thing `enable` registers. The conformance suite checks
  it both ways.
- **Names.** Tool names start with `<id>_` (`github_comment`) and node types with `<id>.`
  (`github.review`). The kernel enforces this at registration.
- **Settings are data.** `settings.fields` is drawn by the app. A `secret` field is stored as an
  encrypted credential and never appears in `ctx.config`.

### `uses`: what the plugin declares it reaches

`uses` is a declaration, and the kernel records every step outside it:

| Field | What happens |
| --- | --- |
| `services` | `ctx.services.get(key)` for a key not listed writes one `plugin.undeclared_service` row to the audit log, once per scope and key, and still returns the service. With `POLVO_PLUGIN_STRICT=1` on the host, it throws instead |
| `emits` | `ctx.events.emit` refuses any event key not listed. Listening is always allowed |
| `secrets` | The secret fields it reads, for the plugins page and review |
| `hosts` | The network hosts it talks to, shown on the plugins page. **Not enforced**: Node has no per-plugin network filter |

**Declarations are advisory.** They make a plugin's reach visible and keep honest code honest.
They cannot stop a plugin that imports `node:http` or reads a file. Do not rely on them as a
sandbox.

The service ids are the `serviceKey` ids in `packages/kernel/src/services.ts`: `runs`, `tools`,
`approvals`, `sessions`, `budget`, `channel-intake`, `audit`, `redact`, `bundled-agents`,
`managed-workspaces`, `sandbox`, `run-network`, `run-permissions` and `fast-model` (a voice call's
model turn, provided by the API), plus `plugin-failures` in `packages/kernel/src/guard.ts` and
`voice-keys` and `voice-control` in `packages/kernel/src/points/voice.ts` (which the Voice calls
plugin provides rather than uses).

### Scoped services

What `ctx.services` hands a plugin in `enable` is a per-space proxy
(`packages/kernel/src/runtime/scoped-services.ts`), not the raw container:

- every space-bound call checks that the `SpaceRef` it is given is this space. Another space's
  ref throws `KernelError("foreign_space")`;
- `approvals` has `request`, `get` and `wait`. There is no `decide`: only the owner decides;
- `tools.invoke` refuses `grants.credentials: "plugin_slots"`, and any origin that is not an
  automation's: a plugin invokes tools only from its nodes;
- `tools.invokeForCall` (a voice call's lookups) runs only a tool whose registered effect is
  `read`, with the called agent's own grants, and refuses anything that would need an approval;
  `tools.readToolsFor` lists those tools;
- there is no `provide`. A process-wide service is provided in `load`, through `host.services`.

The GitHub plugin provides `GitHubControl` in `load` (`plugin.ts`, `host.services.provide(...)`)
for its API routes in `apps/api/src/modules/github/github.routes.ts`. That service is process-wide by design.

## 2. The registry and facts

A first-party plugin is one entry in `apps/api/src/plugins/registry.ts`, `firstPartyPlugins()`.
That file is the only place in `apps/api/src` allowed to import a plugin package;
`apps/api/test/kernel-registry.test.ts` fails otherwise. The GitHub plugin's entry is
`createGithubPlugin()`.

Everything the plugins page shows comes from the plugin object:

- `manifest.icon`, `summary` and `description`;
- `plugin.facts` (`PluginFacts` in `packages/kernel/src/plugin.ts`): `abilities` and `needs` in
  plain words, `contributes()` (an inert list of its tools, nodes and bundle entries, so the page
  can explain a plugin that is off), `setupGuide()`, and optionally `listings` and `loginSlot`.

See `GITHUB_FACTS` and `GITHUB_SETUP_GUIDE` in `packages/plugins/github/src/plugin.ts`.
`contributes()` builds the real tool and node definitions over a scope lookup that always answers
null, and reads only their names and words. It must not touch the network or the database.

Host-side environment reaches a plugin only through `host.env` in `load`, and only the keys the
host passes (`pluginHostEnv` in `apps/api/src/config/plugins.ts`, built from the parsed
configuration, so every value is already canonical). The GitHub plugin reads
`POLVO_GITHUB_API_BASE` and `POLVO_GITHUB_GIT_BASE` there (`src/env.ts`), never from its
settings, so a settings edit cannot send the token somewhere else. The Voice calls plugin reads
`POLVO_ELEVENLABS_API_BASE` and `POLVO_VOICE_URL` the same way.

## 3. Per-space state

`enable` can run for many spaces. Keep state per space, never in module scope. The GitHub plugin
keeps a `Map<spaceId, Scope>` in the closure of `createGithubPlugin`, sets it in `enable`, and
removes it in `ctx.onDispose` (`plugin.ts`). Tools and nodes look the scope up by
`ctx.space.id` and fail clearly when the plugin is off there (`scoped()` in `src/tools.ts`).

`ctx.config` is a frozen snapshot. A settings save disposes the scope and calls `enable` again.

### Plugin data: `ctx.data`

`ctx.data` is a small store the plugin keeps for itself in a space, such as the result of a check
the owner ran. It survives a restart, a settings save and a disable.

```ts
const last = ctx.data.get("lastCheck");               // a copy, or undefined
await ctx.data.set("lastCheck", { passed: true });    // JSON only; undefined removes the key
```

- It is not a setting: a settings save never writes it, the plugins page never shows it, and runs
  and other plugins cannot reach it.
- Keys match `/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/`, and all of a plugin's data in a space is at most
  64 KB. A bad key, a value that is not JSON or too much data rejects with `invalid_data`, and
  `get` still answers the old value.
- Stored in `plugin_state.data` (tenant migration `0011_plugin_data`).
- Treat a stored value as untrusted shape: check it before use. The Cursor plugin counts a record
  that is not exactly `{ passed, cliVersion, checkedAt }` as no check.

### Toggles that need something first: `settingLocks`

A toggle that only works after a check (Cursor's "Continue chats" and "Polvo's tools") must not
show on while it is not in effect. **The rule: a toggle is shown on only while it is in effect.**
Implement `Plugin.settingLocks(ctx)`:

```ts
settingLocks: (ctx) => ({
  continueChats: check.passed && check.cliVersion === cli.version
    ? null
    : { reason: "Not checked yet. Press Check continue.", final: true },
}),
```

- It returns, by toggle key, why the toggle cannot be on now, or `null`. The page puts "Off for now." before the reason. Answer from what the
  plugin already knows. It must not do slow work.
- The kernel refuses a settings save that switches a locked toggle on. The plugins API sends a
  locked toggle as off, with its reason, whatever is stored, and the page shows it off and
  disabled.
- `final: true` means the plugin knows it cannot be on (a check failed, the CLI changed): after
  each `health` and `action` the kernel switches a stored "on" off and saves it. `final: false`
  means it cannot tell yet (before it read a version): the stored value is kept and the page still
  shows it off.
- If `settingLocks` throws, every toggle is locked (not final) until it answers again. It fails
  closed.
- The page reads the plugins again every 5 seconds while it is open, so a lock that changes shows
  without a reload.
- `ctx.locksChanged()` tells the kernel the answer may have changed for a reason that is not a
  `health` or an `action` (a CLI that updated itself). The kernel reads the locks again and
  switches off what is now final. It returns at once and does nothing on a scope that is not live.

## 4. The guard, timeouts and the failure ledger

Every call into plugin code runs under `guard()` (`packages/kernel/src/guard.ts`): a deadline,
an `AbortSignal`, and an error boundary. A plugin that throws or hangs cannot take down the API,
the space, or another plugin.

| Call | Deadline |
| --- | --- |
| `load` | 10 s |
| `enable` | 15 s |
| `dispose` (each disposer) | 5 s |
| `health` | 5 s |
| `action` | 30 s |
| tool `confirm`, `estimateCost` | 5 s each |
| trigger `arm` | 10 s |
| channel `send`, `update` | 15 s each |
| harness `models` | 10 s |
| an event handler | 10 s |
| tool `execute`, node `run` and `resume`, a job | their own timeout (see below) |

What happens at a deadline:

- `enable` or `dispose` timing out releases the lifecycle lock, disposes what was registered, and
  shows "timed out after N s" for the plugin in that space. If the late call finishes later, what
  it built is disposed.
- A `confirm` that times out refuses the call: "The tool's check took too long." An
  `estimateCost` that times out counts as an unknown cost.
- A late `health` or `action` result from a scope that has since been rebuilt is dropped.

Pass the signal on. `guard` aborts it at the deadline, so a `fetch(url, { signal })` stops
instead of running on.

**The failure ledger** (`packages/kernel/src/runtime/failures.ts`) counts what failed per space and
plugin: guarded calls, event handlers, job ticks, and, through the `PluginFailures` service, tool
outcomes, node runs and channel intake. Three failures in a row, with no success between them,
mark the plugin **degraded** in that space. The plugins page shows it with the last error and
the operation. A success clears it. The ledger never switches a plugin off.

## 5. Jobs and pollers (`ctx.jobs`)

Background work belongs to the kernel, not to `setInterval` in plugin code (the lint ratchet in
`eslint.config.js` warns on `setInterval`: "Use ctx.jobs"). `ctx.jobs` (`JobRegistrar` in `packages/kernel/src/plugin.ts`,
implemented in `runtime/jobs.ts`) has two calls:

```ts
// Repeating work. Returns a disposer; the scope disposes it too.
ctx.jobs.poller({
  id: "pr:<automation id>",         // unique in the plugin's scope
  intervalMs: 60_000,               // at least 15 000
  jitter: 0.3,                      // ± fraction, default 0.2; also staggers first ticks
  backoff: { baseMs: 60_000, maxMs: 30 * 60_000 },  // on a throw; reset on success
  timeoutMs: 60_000,                // per tick; the signal aborts
  tick: async (signal, { lastRunAt, overdueBy }) => {
    // …
    return { nextInMs: 120_000 };   // optional: when to run next (e.g. a rate-limit reset)
  },
});

// One-off work: a timeout (default 10 min), an error boundary, single-flight by key.
ctx.jobs.run("review:<row id>", async (signal) => { /* … */ }, { timeoutMs: 50 * 60_000 });
```

What the kernel guarantees:

- **Single flight** per (space, plugin, id): a tick never overlaps the one before, even across a
  settings save.
- **Sleep aware.** Timers never wait more than 15 s before looking at the wall clock. After the
  machine slept, the poller runs one catch-up tick with `overdueBy` set. Missed ticks are never
  replayed.
- **Stopped with the scope** (disable, settings save, space closed). Timers are `unref`'d.
- **Failures** are caught, logged, backed off and reported to the ledger. A tick past its
  `timeoutMs` is aborted.
- Each poller's last success, last error and next run appear in the plugin's status
  (`PluginStatus.jobs`).

The worked example is the pull-request trigger, `armPullRequest` in
`packages/plugins/github/src/trigger.ts`: one poller per armed automation. Each tick reads the
open pull requests with the stored ETag (a `304` costs nothing), returns `nextInMs` when GitHub
says the rate limit is used up, and throws on other errors so the kernel backs off. The
tool-started review that outlives its tool call is finished with `ctx.jobs.run` (`finishLater`
in `src/tools.ts`).

## 6. Automation nodes

A node is a step type in the automations editor: a **trigger** (`arm`) or an **action** (`run`,
and `resume` if it waits). See `NodeType` in `packages/kernel/src/points/node.ts`, and the
GitHub nodes in `packages/plugins/github/src/nodes.ts`:

| Type | Kind | What it does |
| --- | --- | --- |
| `github.pull_request` | trigger | Polls one repository; fires once per new head commit with key `<repo>#<n>@<sha>` |
| `github.review` | action | Starts the review run; waits on it; ports `reviewed`, `skipped` |
| `github.escalate` | action | Comment, label, approval; waits on it; ports `approved`, `denied` |
| `github.fix` | action | The fix flow; ports `fixed`, `not_fixed` |
| `github.sync` | action | Brings a pull request up to date with its base (GitHub update or a checked merge commit); ports `synced`, `not_synced` |
| `github.comment`, `github.label`, `github.list_prs` | action | Made from the tools with `nodeFromTool` |

Rules that matter:

- **Config, output and ports are Zod schemas and data.** The editor draws its form from `config`.
  The GitHub schemas live in `packages/shared/src/github.ts` so the web app shares them. Hard
  ceilings go in the schema (`GITHUB_MAX_CAPS`), so a custom automation cannot raise them.
- **Waiting holds no worker.** `github.review` returns
  `{ status: "waiting", wait: { kind: "run", ref: runId } }` and the runner calls `resume` when
  the run ends, including after a restart.
- **Policy.** `policy` sets retries, backoff, a timeout and what a failure does to the rest of the
  graph. `github.review` has no retries and 45 minutes; `github.escalate` retries twice.
- **Put the safety rules inside the node,** not in the bundled graph. The GitHub nodes check
  pause, caps, forks, the loop guard and the pinned head themselves, so an automation a user
  builds from them is as safe as the ready-made one.
- **Overlap.** A trigger fires with `overlap: "skip"` (the default: one run at a time) or
  `"allow"` (each key runs, even while another run waits). The pull-request trigger uses
  `"allow"`, because a review waiting on an approval must not hold back the next pull request.

### Bundled automations with per-instance params

A plugin's `bundle` (`packages/plugins/github/src/bundle.ts`) is data: agents, skills and
automation graphs. A config value that is exactly `{ "$param": "<name>" }` is a slot:

```ts
{ id: "review", type: "github.review",
  config: { repo: "{{trigger.repo}}", agentId: KEYS.reviewer,
            harness: { $param: "harness" }, reviewsPerDay: { $param: "reviewsPerDay" } } }
```

An **instance** is one installed copy of a bundled automation, with its slots filled
(`packages/automations/src/service/instances.ts`):

| Call | What it does |
| --- | --- |
| `installInstance(space, { pluginId, key, instance, params })` | Installs a copy, **switched off**, slots filled, agent keys swapped for ids. A missing param is an error. Returns the existing copy if there is one |
| `updateInstanceParams(space, id, params)` | Re-renders an unedited instance with new params. Throws `edited` if the owner changed it |
| `listInstances(space, { pluginId, key?, instance? })` | Installed instances, on and off |
| `resetInstance(space, id, { params? })` | Drops the owner's edits and re-renders from the source |
| `setEnabled(space, id, on)` | Switches it on or off. Nothing is ever deleted this way |

The GitHub screen is a view over these. One repository is one instance, keyed by its full name.
The switches call `installInstance`, `updateInstanceParams` and `setEnabled`
(`applySwitches` in `apps/api/src/modules/github/github.routes.ts`), and **Reset…** calls `resetInstance`. Once
the owner edits an instance, it shows as custom and the switches step aside.

Instances and bundle installs always land switched off. No agent tool creates or enables an
automation, so an agent cannot manufacture the owner's consent to post on GitHub.

## 7. Tools: `effect` and `confirm`

A tool is a `ToolDef` (`packages/kernel/src/points/tool.ts`), registered with
`ctx.register.tool`. Every call, from an agent or an automation, goes through one pipeline:
granted, input valid, budget, approval if needed, execute, output valid and redacted, cost and
audit.

| `effect` | Meaning | Approval |
| --- | --- | --- |
| `read` | Reads, changes nothing. A voice call's talker may run it (`invokeForCall`) | None |
| `write` | Changes something inside Polvo | None |
| `outward` | Leaves the app: posts, sends, publishes | **Always**, and `confirm` is required |

The rules `defineTool` and `register.tool` both check (one rule set, `checkTool`):

- an `outward` tool must define `confirm`;
- `everyAgent` only for a `read` tool with no credential slots;
- `helperKeeps` never with credential slots;
- `surface` is `"agent"`, `"automation"` or both.

**`confirm` describes exactly what will happen** and returns a **binding**: plain JSON of the
action. After the owner says yes, `execute` acts on `ctx.approved.binding`, never on the input the
model sends again. See `github_comment` in `packages/plugins/github/src/tools.ts`: `confirm`
escapes the text with `toGithubMarkdown`, shows it "as posted", and binds
`{ repo, prNumber, body }`; `execute` reads the binding through `bound()` and refuses a call that
was not approved as it stands.

`confirm` may also answer `{ blocked: "<why>" }` to refuse before any card appears, as
`github_review_pr` does when the chosen harness cannot run untrusted reviews.

Mark a tool `untrusted: true` when its output is someone else's text (titles, comments, web
pages): the model then sees it wrapped as data.

**Label the effect honestly.** The effect is read from your registration, and the host trusts it:
a tool marked `read` can be called by an agent's voice call without any approval. A tool that
changes anything is `write` or `outward`.

**Nodes and approvals.** `github.review`, `github.fix` and `github.escalate` post without a
per-post approval: switching the repository's automation on is the owner's consent, and each of
those nodes can only make one narrow, host-built post. Anything broader goes through an
`outward` tool with `confirm`. If you add a node that acts outward without asking, keep it that
narrow, and write down why.

## 8. Bundled agents a plugin uses: `BundledAgents`

A plugin can ship its own bundled agents in `bundle.ts` (as `packages/plugins/research` ships
`research/editor`), or reuse agents from the core catalog (`@polvo/bundles`, plugin id `"bundles"`),
as GitHub does for Vero (`core/wren`) and Ayan (`core/bram`). When a node or tool needs a bundled
agent's id in a space, it asks the `BundledAgents` service:

```ts
const { agentId } = await ctx.services.get(BundledAgents)
  .ensure(ctx.space, { pluginId: GITHUB_AGENT_SOURCE, key: GITHUB_BUNDLE_KEYS.reviewer });
```

`ensure` installs the agent if it is missing and returns its id. It is idempotent. See
`github_review_pr` in `src/tools.ts`.

## 9. Untrusted content: managed workspaces, pinned checkouts, the untrusted profile

If your plugin hands an agent content from outside (a pull request, an email, an issue), use the
host's untrusted path instead of building your own. The GitHub review (`startReview` in
`packages/plugins/github/src/review.ts`) does:

1. `ManagedWorkspaces.ensure(space, { pluginId, key, name, cloneUrl, credentialSlot })`: a
   workspace the plugin owns, network off, cloned with the plugin's own credential.
2. `Runs.start(space, { …, checkout: { workspaceId, fetchRef, sha, mode: "read" }, profile: "untrusted" })`:
   - the host fetches the ref, checks the commit is exactly `sha`, and makes a fresh checkout
     with no remote and no git credentials;
   - agent configuration files are removed from it, and the change is written as data to
     `.polvo/pr/diff.patch` and `.polvo/pr/meta.json`. The diff holds the change's own commits
     against its base: commits merged into it that another branch of the repository holds (as
     the mirror fetched it; not the base, the change's own branch or `agent/*`) are left out and
     listed in `meta.json` as `mergedIn`; any other merged-in work stays in the diff. With `scope: "all"` and a `scopeNote` when they could not be
     (a conflict, or more than 8 of them). A branch stacked by plain commits is not told apart;
   - the run gets read tools only (edit tools too for `mode: "edit"`), no shell, no app tools, no
     skills, no memory and no resume. The engine refuses the run if the harness lacks
     `capabilities.untrusted`.
3. For a fix: `ManagedWorkspaces.commitFix`, then `Sandbox.exec` for the checks, then
   `ManagedWorkspaces.publishFix` (refuses a local branch that is not `agent/*`, pushes it as
   `polvo/<slug>`; refuses CI files, hook files,
   `package.json` script changes, sensitive paths, or a head that moved), then `discardFix`.

The rules and their limits are in [Security notes](security.md).

### Channels: who may start a computer run

A message from a channel (Slack, or any later messaging plugin) starts a run with the agent's
computer ([security.md](security.md#the-agents-computer)) only when its sender is on the channel's
own allowlist. To take part, a channel plugin:

1. Adds a settings field with the key `TRUSTED_SENDERS_KEY` (`"trustedSenders"`, from
   `@polvo/kernel`), kind `text`: the platform's user ids, separated by commas or white space. The
   Slack plugin's is `SLACK_TRUSTED_SENDERS_FIELD` in `packages/plugins/slack/src/setup.ts`.
2. Implements `Channel.trustedSenders()`, returning `parseTrustedSenders(ctx.config[TRUSTED_SENDERS_KEY])`.
3. Sets `InboundMessage.sender.externalId` from the platform's verified event (the signed payload),
   never from message text or a display name. The engine compares that id, exactly, with the list.

Absent, empty or unparsable: nobody. The API lets only the space's owner change the list
(`PATCH /api/plugins/:id`), and writes an audit row `plugin.trusted_senders` with the ids before
and after. A channel that does none of this never starts a computer run.

### Channels: chats the plugin keeps

The owner can delete a chat (`DELETE /api/threads/:id`). A chat your channel needs to exist, such
as Slack's direct message with the bot, should not be deletable: set `keepChat: true` on the
`InboundMessage` that makes it. The engine marks the new chat with your plugin's id
(`threads.protected_by`), the chat's `canDelete` is false, and a delete answers 409 with
`reason: "protected"`. A chat that already exists keeps the mark it had. Slack sets it on a direct
message's top level only (`packages/plugins/slack/src/inbound.ts`); its threads stay deletable.

## 10. Tables

Plugins do not own migrations. Their tables go in the tenant schema in `packages/db`, one
migration per change. The GitHub plugin's are `gh_*`, created by tenant migration `0005`,
with repository functions in `packages/db/src/repos/github.ts`, exported as `@polvo/db/github`.

## 11. Testing and the conformance suite

Test against fakes, never the real service. Everything below runs without a database, a network
or a real CLI, unless a test says otherwise.

**Fakes** from `@polvo/kernel/testing`: `createTestHost` (a real kernel over memory stores),
`createFakeServices`, `createFakeManagedWorkspaces`, `createFakeBundledAgents`,
`createFakeSandbox`, `createFakePluginFailures`, and `createFakeJobClock` (pass it as
`createTestHost({ jobClock })` to drive pollers, including `clock.sleep(ms)` for a laptop that
slept). The GitHub plugin also ships a fake GitHub (`@polvo/plugin-github/testing`,
`startFakeGithub`), with an HTTP API and `git http-backend` for clones and pushes.

**The conformance suites** are lists of named checks, so they run under any runner. The GitHub
plugin's are in `packages/plugins/github/test/conformance.test.ts`:

```ts
import { nodeConformance, pluginConformance, registerConformance, toolConformance } from "@polvo/kernel/testing";

describe("plugin conformance", () => {
  registerConformance(pluginConformance(createGithubPlugin()), it);
  registerConformance(pluginConformance(createGithubPlugin(), { config: { paused: true }, secrets: { token: TOKEN } }), it);
});
// …and nodeConformance / toolConformance for each node and tool.
```

`pluginConformance(plugin, { config?, secrets?, with?, actions? })` checks:

- the manifest and bundle are valid, and a plugin with settings `provides` `ui`;
- `enable` registers exactly what `provides` says, with the right prefixes;
- disable removes every contribution, and enable brings them back;
- two spaces do not share state;
- `health` answers within its deadline;
- `apiVersion` is one this kernel accepts, and `uses` is declared;
- `enable`, `health` (and the buttons, with `actions: true`) use only declared services;
- saving the same settings again rebuilds the same contributions;
- **nothing leaks** across five disable, enable and reconfigure cycles: active handles, event
  listeners, scopes, registrations and jobs stay at the baseline.

`actions: true` presses every settings button. Opt in only when your fixtures fake whatever the
button reaches.

Run a plugin's tests:

```sh
pnpm --filter @polvo/plugin-github test
```

The GitHub tests that need a database run on SQLite with `POLVO_TEST_DB=sqlite` (no server), or
on Postgres from `TEST_DATABASE_URL` (`postgres://polvo:polvo@127.0.0.1:5440/polvo_api` with the
development stack), and are skipped with neither. A plugin's tables and queries live in
`packages/db` (section 10); the plugin itself holds no SQL.

## 12. Harness plugins: state, refusals, ACP and billing

The harness contract is in [packages/kernel/README.md](../packages/kernel/README.md). Three pieces
a harness plugin needs to know, then how to write one over ACP.

**`RunRequest.stateDir`.** The space's folder for what a harness keeps across runs (Cursor's chat
store), at `<data>/harness-state/<hex>`. The host owns it: the run's group may enter and read it,
not write it. Make your own folder inside, named for the harness, and give it to `runAs.gid`. It
is never set for an untrusted run, nor by an older engine, so handle `undefined` by keeping
nothing across runs. Do not use the space's HOME for this: in users mode the host cannot write
there.

### Harness errors

A fatal `error` event may carry `retry: false`: a refusal before anything started (a planted
file, a refused sign-in) that a fresh attempt would meet again. Without it, the engine starts a
resumed run that failed before any output over once as a fresh conversation. Build it with
`failedHandle(message, prepared, { retry: false })`.

### A harness over ACP

For an agent that speaks the Agent Client Protocol, do not write the protocol: build on
[`@polvo/acp`](../packages/acp/README.md). The plugin is an `AcpProfile` (data and pure functions:
how to launch the agent, its folders and links, its modes, its tool names, its sign-in env) and a
manifest; `createAcpHarness(profile, options)` gives the `Harness`. Codex
(`packages/plugins/codex`) and Antigravity (`packages/plugins/antigravity`) are the examples to
copy. The base gives you:

- one process per run, through the kernel's `runHarnessDuplex`; nothing else sees a pid or a path;
- hardening on every session, new or resumed: the mode that asks, checked on the agent's own
  report (`modeReport: "changes"` for an agent that reports only a change), then the model;
- every permission request answered in the host through `RunPermissions` (`hostPrompts`), the
  owner's card when it must ask; never an "always" option;
- the `approvals` setting (`approvalsSettingsField`, `approvalsFromSettings`);
- the agent's skills as a session folder when the profile sets `skills: "extraRoot"` (the agent
  must load `<folder>/.agents/skills/<slug>/SKILL.md` from its extra folders);
- computer runs, when the profile has `computer`; without it they are refused;
- conformance fixtures in `@polvo/acp/testing` over the kernel's scripted agent (`fake-acp.mjs`),
  so no test needs the real CLI.

Your agent has no model-proxy route if its sign-in lives in its own files or env. Then pass
`ownLoginAutonomy: true`: its runs may work without asking on the space's own sign-in or a stored
key, the agent editor warns that the agent can read and copy it, and that sign-in is no
credential the run-env guard keeps apart ([security.md](security.md#work-without-asking-one-space-no-secrets-beside-it)).
A space's own sign-in from the plugins page is a file sign-in recipe (`AcpLoginRecipe`; see
`codexLoginRecipe`, `antigravityLoginRecipe`), registered in `apps/api/src/plugins/registry.ts`
with the install recipe.

**Billing.** `billingSettingsFields(help)` gives the plugin the Billing select and the two
subscription limits, and `billingFromSettings(config, { estimateFactor })` makes `Harness.billing`
from them. A select field may have a `default`: the choice a missing value means, so the form
offers no "Not set" (Billing's is `metered`). What billing does to a run:
[architecture.md](architecture.md#safety-layer).

## Checklist

- [ ] `apiVersion: 1`, `uses` with every service, secret, host and emitted event.
- [ ] Per-space state in the closure of `enable`, cleaned up with `ctx.onDispose`.
- [ ] Every outside call takes the `AbortSignal` it is given.
- [ ] Background work through `ctx.jobs`, never a bare timer.
- [ ] A toggle that needs a check first has a `settingLocks` entry, so it shows on only while in effect.
- [ ] Outward tools have `confirm` and act on the binding only.
- [ ] Safety rules inside the nodes, so custom automations keep them.
- [ ] One entry in `apps/api/src/plugins/registry.ts`, and `facts` for the plugins page.
- [ ] `pluginConformance`, and the tool, node, channel or harness suites for what it registers.
- [ ] A README that says what ran against the real service and what only against a fake.
