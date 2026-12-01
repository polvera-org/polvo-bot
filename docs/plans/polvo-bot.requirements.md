# polvo-bot v1: requirements and acceptance criteria

Step `requirements` of `docs/plans/polvo-bot.flow.yaml`. Author: Kepler. Date: 2026-11-10.
Input: `polvo-bot.brief.md` (decisions 1 to 11 are settled), `PIVOT.md`. Output feeds Turing (`architecture`) and Nebula (`review`).

This document says **what** must be true, not how. Where a requirement rests on an item from the brief's "Proposed, not yet decided" list, it is tagged **[P]**. If Nicolas rejects that proposal, the tagged requirement must be revisited.

Source paths are abbreviated:
- `ref-a:` = an earlier assistant app (private reference repository)
- `cib:` = an earlier Polvera repository (private reference repository)

## 0. Problem statement

Nicolas runs work for several companies (polvera and others) through coding agents. Today that runs through a Slack bot (agentd) with one harness, config in YAML and no place to see or shape agents, skills, schedules or pages. He wants one chat app where he defines and plans the work, and agents carry it out on Claude Code or Cursor. The app owns everything around the agent loop: who the agents are, what they may touch, how they hand off work, when they run and where their output goes. It does not run the loop itself.

Success for v1 means Nicolas uses it daily from his phone and desktop on his own homelab, for real work on the polvera brand repo, with no Slack bot needed.

## 1. Global conventions (apply to every section)

- **G-1** "The owner" means the single authenticated user (decision 3). Every requirement below is satisfied for that user only.
- **G-2** Everything the owner sees is scoped to the currently selected space. No list, search or count leaks rows from another space.
- **G-3** "Outward action" means anything that leaves the app's trust boundary: a git push or PR, a message sent through a channel (Slack) other than a reply in the owner's own conversation, a page publish, a paid call above the configured per-call cap. Every outward action needs an explicit owner approval (SAFE-6).
- **G-4** All money is stored and shown in USD, from integer micro-USD (as `cib:packages/budget/src/budget.ts`). Costs from a harness that only estimates are labelled as estimates wherever they appear.

---

## 2. Spaces and single-owner auth (AUTH)

**Stories.** As the owner I sign in once per device and stay signed in. I switch between polvera and my other companies in one tap. I create, rename and archive spaces.

**Acceptance criteria**
- **AUTH-1** Given a fresh install with no users, when the owner opens the app, then a one-time setup creates the owner account and a first space. After that, the setup route returns 404 or redirects to sign-in.
- **AUTH-2** Given an owner exists, when anyone tries to sign up through the UI or the API, then the request is refused (4xx) and no user row is created.
- **AUTH-3** Unauthenticated requests to any `/api/*` route except sign-in, health and the static PWA shell return 401.
- **AUTH-4** The membership and invitation tables from `ref-a:packages/db/src/schema/landlord.ts` exist in the schema. No UI shows members or invitations, and no API route creates an invitation.
- **AUTH-5** The owner can create a space (name, slug), rename it, and archive it. An archived space disappears from the switcher. Its data stays in the database, and no automation in it fires.
- **AUTH-6** The space switcher shows every non-archived space. Switching changes every list in the app (chats, agents, skills, automations, pages, plugins) without a full page reload.
- **AUTH-7** A sign-in session survives an app restart and lasts at least 30 days on a device unless the owner signs out.

**Out of v1:** teammates, roles, invitations UI, SSO, password reset by email (a CLI reset command is enough), deleting a space permanently.

**Open question.** How does the owner reset a lost password on a homelab? *Default:* a CLI command on the host (`ref-a:apps/api/src/ops/cli.ts` has the pattern).

---

## 3. Workspaces (WS)

**Stories.** As the owner I register the git repos a space works on, by local path or by clone URL. I give each agent a default workspace. I can override it when I start a chat. I can chat without a repo.

**Acceptance criteria**
- **WS-1** The owner can add a workspace to a space by local path. Given the path is not a git repo, or is not readable by the service user, when saved, then it is rejected with a plain reason.
- **WS-2** The owner can add a workspace by clone URL. The app clones it into its data directory and shows progress and failure. Given the clone needs a key, then the key comes from a stored credential (SAFE-1). It is never pasted into the URL.
- **WS-3** Each workspace has a name, a base branch (default: the repo's default branch) and a network policy (on or off), as `RepoEntry` in `cib:apps/agentd/src/types.ts`.
- **WS-4** A space can have zero or more workspaces. The same repo path may be registered in two spaces. Sessions from different spaces never share a worktree.
- **WS-5** Every session on a workspace gets its own git worktree on a new `agent/<slug>` branch from the base branch, as `Workspace.create` in `cib:apps/agentd/src/workspace.ts`. Two concurrent sessions on one workspace never write to the same directory.
- **WS-6** Every space has one scratch directory, outside every git repo. A chat started with "no workspace" runs in its own subfolder of that scratch directory. *(Assumption: a subfolder per session. The brief says only "a per-space scratch directory".)*
- **WS-7** Removing a workspace is refused while it has an active run. Otherwise it removes the registration and, after confirmation, its worktrees. The original repo at a local path is never deleted.
- **WS-8** Stale worktrees (no activity for N days, default 14, configurable) are listed for cleanup. Nothing is deleted without the owner's confirmation if it has uncommitted changes (`Workspace.stale` and `hasUnsavedWork` in agentd).

**Out of v1:** non-git workspaces, monorepo sub-path scoping, automatic base sync on every session (manual "update base" is enough), remote workspaces on another machine.

---

## 4. Chat and sessions (CHAT)

**Stories.** As the owner I open the app, tap an agent (or the default), type and send. I watch the work stream in. I can reload or switch device and see the same transcript. I can follow up, stop a run, answer an approval, and act on the result: look at the diff, commit, discard or open a PR.

### 4.1 Starting a chat and the router

- **CHAT-1** The chat list shows agents as contacts (avatar, name, last message, time), plus recent conversations. Tapping "new chat" puts the cursor in the composer with the space's default agent selected. One tap and typing is enough to start (see UX-1).
- **CHAT-2** Before the first send, the composer shows three chips: agent, workspace (defaulting to the agent's default workspace, else scratch) and "auto" for harness and model. Each chip can be changed before the first send.
- **CHAT-3** **[P: router behaviour]** Given the harness/model chip is "auto", when the first prompt is sent, then the router model (`cloudflare/clef-flash` on OpenRouter) picks a harness among those enabled in the space and a model the harness supports. The pick and a one-line reason appear in the transcript.
- **CHAT-4** Given the primary router model errors or times out (default 5 s), then `openai/gpt-6-luna-decisions` is tried. Given both fail, then the session uses the agent's default harness and model, and the transcript says the router was skipped. The chat never blocks on the router.
- **CHAT-5** The router never receives secrets, file contents or credentials. It receives only the first prompt, the agent's name and description, and the list of available harnesses and models. Router spend is recorded against the space budget.
- **CHAT-6** Harness and model are pinned to the session after the first run starts. Follow-ups use the same harness and model. The chips are read-only once pinned. To change harness, the owner starts a new chat.
- **CHAT-7** Given the owner picks the harness and model by hand, then the router is not called.

### 4.2 Streaming, replay and resume

- **CHAT-8** While a run is active, the transcript shows streamed assistant text, tool activity (name plus a short summary, start and end, success or failure), turn count, elapsed time and running cost. These map from the `HarnessEvent` kinds in `cib:apps/agentd/src/types.ts`.
- **CHAT-9** Every run event is stored with a per-run sequence number before it is shown, as `run_events` in `ref-a:packages/db/src/schema/tenant.ts`.
- **CHAT-10** Given a run is in progress, when the owner reloads the page or opens the chat on another device, then the transcript shows every event so far in order, with no gaps or duplicates, and continues live. Resumption uses `Last-Event-ID` or `?after=` as in `ref-a:apps/api/src/routes/chats.ts:223`.
- **CHAT-11** Given a finished run, when the chat is reopened, then the transcript matches what was shown live. Consecutive text deltas may be merged into one stored row (`ref-a:apps/api/src/services/runs.ts:68`).
- **CHAT-12** Given a session with a finished run, when the owner sends a follow-up, then the same harness conversation resumes (harness `resume` with the stored conversation id) in the same worktree.
- **CHAT-13** Given a run is active, when the owner sends another message, then it is queued and shown as queued. It starts after the current run ends. Only one run per session is active at a time (`Store.createRun` throws `ACTIVE_RUN` in agentd).
- **CHAT-14** Given a run is active, when the owner taps Stop, then the harness process tree is terminated within the kill grace (default 10 s), the run ends as `cancelled` with reason `user`, and the worktree keeps whatever changes were made.
- **CHAT-15** Every run ends in exactly one terminal state from `RUN_STATES` in agentd (`succeeded`, `failed`, `cancelled`, `capped`, `timed_out`). The final card shows state, a summary, files changed, cost and duration (`FinalReport`).
- **CHAT-16** Failures are shown in plain language with no stack traces, secrets or absolute host paths.

### 4.3 Approvals

- **CHAT-17** Given an agent calls an app-provided tool marked as needing approval (an outward action, G-3), then the run pauses on that call and an approval card shows what will happen and its exact target (for example the page name and URL, the Slack channel and message text).
- **CHAT-18** Approve runs the action exactly as described on the card (the binding the card showed, as `ConfirmRequest.binding` in `ref-a:packages/tools/src/tool.ts`). Deny returns a refusal to the agent, and the run continues.
- **CHAT-19** The first decision wins. A second decision on the same card, from any device, is ignored and the card shows the decision already made.
- **CHAT-20** Given no decision within the timeout (default 15 min), then the card expires, the agent gets a refusal and the card reads "expired".
- **CHAT-21** Approvals cover only tools the app provides through the MCP proxy. A harness's own built-in tools (shell, file edits) are bounded by the worktree, the OS user and the network policy, not by per-call approval (brief, key assumption 2). The UI must not suggest otherwise.

### 4.4 Session actions (diff, commit, discard, PR)

These port the agentd commands (`COMMANDS` in `cib:apps/agentd/src/types.ts`, handlers in `cib:apps/agentd/src/runner.ts:590-680`).

- **CHAT-22** Session actions appear only for sessions on a git workspace. Scratch sessions do not show them.
- **CHAT-23** **Diff**: shows changed files with insertions and deletions, and the unified diff per file. Sensitive files (per the redactor's `isSensitivePath`) are listed but their content is hidden.
- **CHAT-24** **Commit**: commits all pending changes on the session branch with an editable message (default from the session title). Sensitive files are never committed and are listed as skipped. "Nothing to commit" is a clear message, not an error.
- **CHAT-25** Commits made by the agent itself during a run are reverted to uncommitted changes at run end, and the transcript says so (agentd FR-18, `runner.ts:295`). Only the owner's Commit action creates commits.
- **CHAT-26** **Discard**: given the worktree has uncommitted changes or commits, then a confirmation dialog is required. Confirmed discard deletes the worktree and its branch and closes the session. The transcript stays readable.
- **CHAT-27** **Open PR** is an outward action. It commits pending changes, pushes the `agent/*` branch, and opens a PR (or returns the compare URL when no token is configured), as `Remote` in agentd. It refuses branches outside `agent/*`, force pushes, pushes to the base branch, and changes to CI workflow files (`runner.ts:629`).
- **CHAT-28** Commit, discard and PR are refused while a run is active in the session, and never run concurrently with each other.

**Out of v1:** branch merge from the app, conflict resolution, editing files by hand in the UI, multiple harnesses in one session, voice input, file attachments other than images (*open question below*).

**Open question.** Can the owner attach images or files to a prompt in v1? *Default:* images only, copied into the worktree's ignored scratch area. Turing confirms that both harnesses accept them.

---

## 5. Harness plugins (HAR)

**Stories.** As the owner I get the same chat experience whether a session runs on Claude Code or Cursor CLI. I can see which harness ran, and how reliable its cost figures are.

- **HAR-1** Both harnesses are plugins **[P: plugin kernel]**. Disabling a harness plugin in a space removes it from the router's options and the manual picker. Existing sessions pinned to it show "harness disabled" and refuse follow-ups until it is re-enabled.
- **HAR-2** **Required parity.** Every harness must: start a run in the session's working directory; resume a conversation by id; stream text, tool start and end, turn, result and error events into the common event model; be cancellable; get the app's MCP tools through the proxy; see the agent's instructions and attached skills; run with the exact env the host gives it (no inherited host env, `RunRequest.env` in agentd); respect the time and turn limits.
- **HAR-3** **May differ.** Cost reporting (`exact`, `estimated` or `none`, as `HarnessCapabilities.cost`); available models; how detailed tool summaries are; native subagents (not used for delegation, see DEL).
- **HAR-4** Given a harness reports no cost, then the app records an estimate (tokens times a price table, or time-based if no tokens are reported) and marks it estimated. Budgets still apply to the estimate (SAFE-9).
- **HAR-5** A conformance test suite runs against each harness plugin with a fake binary (as `cib:apps/agentd/src/harness/fake.ts` and `test/fixtures/agentd/claude-stream.jsonl`). It covers start, resume, cancel, tool events, error and the timeout. The same suite passes for both plugins with no browser and no network.
- **HAR-6** Given the harness binary is missing, not logged in, or the wrong version, then the plugin's settings panel shows that state and the router excludes it. A run on it fails with an actionable message.
- **HAR-7** The harness runs as a separate OS user when one is configured (`RunAs` in agentd) and cannot read the app's data directory, the per-run MCP config directory, or other spaces' worktrees.

**Out of v1:** ref-a's in-process loop as a third harness, Codex or other CLIs, mid-session harness switch.

---

## 6. Agents (AGT)

**Stories.** As the owner I create an agent in under two minutes: name it, shuffle an octopus I like, pick traits, describe its job in a sentence and let AI draft the instructions. I set its default workspace, its budget and what it may use. It remembers things across sessions.

- **AGT-1** The owner can create, edit, duplicate and delete agents in a space. Fields: name, slug (derived and editable), description (one line, shown to the router and in the picker), instructions, avatar seed, default workspace, default harness and model (used when the router is skipped), budget, grants, attached skills, "offered in chat" flag (as `directChat` in `ref-a:packages/db/src/schema/tenant.ts`).
- **AGT-2** **Avatar.** The avatar is a plain minimal octopus generated from the seed. The same seed gives the same octopus on every device. A shuffle button changes the seed. No agent avatar has a wizard hat or round glasses (those are polvera's only). Subtle idle animation respects `prefers-reduced-motion`.
- **AGT-3** **Trait composer.** The owner picks from a short fixed set of trait groups (see UX-4). Picking traits writes or updates a clearly delimited traits block in the instructions, which the owner can still edit as text. Removing a trait removes its line.
- **AGT-4** **AI help in instructions.** From a one-line description plus traits, "Draft with AI" proposes full instructions. A short selection can be rewritten ("tighten", "expand"). The proposal is shown as a suggestion the owner accepts or rejects. It never overwrites text without acceptance. The AI help sees no secrets and no workspace content.
- **AGT-5** **Grants.** An agent has an explicit allow list of app tools (MCP tools from enabled plugins) and of credentials it may use through those tools. Given a tool or credential is not granted, then it is not offered to the harness, and a call to it is refused by the proxy.
- **AGT-6** A grant never exposes a credential's secret value to the agent. The agent can only cause a host-side tool to use it (SAFE-1).
- **AGT-7** **Budget.** Each agent has a per-run cost cap and a weekly cap (defaults from the space). See SAFE-8 to SAFE-10.
- **AGT-8** **Memory.** An agent's memory is markdown files at a fixed path in the workspace (proposed `.polvo/memory/<agent-slug>/`). The agent is told the path in its instructions. The owner can read the files from the agent page. For scratch sessions, memory lives in the space scratch directory. *See question N-2: memory written in a worktree lives on the session branch until committed and merged.*
- **AGT-9** Deleting an agent is refused while it has an active run. Its past chats stay readable and show "agent deleted".
- **AGT-10** An agent with "offered in chat" off does not appear in the picker but can still be reached by delegation (DEL).

**Out of v1:** per-agent model fine-tuning, voice, agent version history (beyond git for memory), agent import/export files.

---

## 7. Skills (SKL)

**Stories.** As the owner I write a skill as a markdown file with a name and description, or let a wizard walk me through it. I attach skills to agents. The agent uses them on either harness.

- **SKL-1** The owner can create, edit and delete skills in a space. A skill is a `SKILL.md`: frontmatter `name` (space-unique) and `description`, plus a markdown body, as `skills` in ref-a's tenant schema. Bundled skills may also carry supporting files.
- **SKL-2** The editor validates the frontmatter as the owner types: name format, uniqueness, description present and under a length limit.
- **SKL-3** **Wizard (optional).** A "Help me write it" entry runs a short guided flow: what the skill is for, when it should trigger, steps, examples, what to avoid. It produces a draft in the editor. The wizard can be closed at any step, and the draft so far stays. The plain editor is the default view (UX-5).
- **SKL-4** The owner can attach and detach skills on an agent's page and see which agents use a skill on its page.
- **SKL-5** Given a skill is attached to an agent, when a run starts on either harness, then the skill is available to that run in the harness's native skill or rule form. Test: a skill containing a sentinel instruction ("when asked for the sentinel, reply X") gives X on Claude and on Cursor.
- **SKL-6** Skills given to a run never get written into the workspace's tracked files and never show up in the session diff.
- **SKL-7** Editing a skill affects only runs that start after the edit.

**Out of v1:** skill versioning beyond "bundled vs edited", sharing skills across spaces (copy is enough), skill evals.

---

## 8. Delegation (DEL)

**Stories.** As the owner I draw which agent may hand work to which, as a graph. When an agent delegates, I see it in the transcript and can open the child's work.

- **DEL-1** The team view is a react-flow canvas of the space's agents. The owner draws directed edges "A may delegate to B" and removes them. Changes are saved and survive reload.
- **DEL-2** The canvas refuses an edge that would create a cycle, and says why.
- **DEL-3** **[P: delegation through the host]** Delegation is one app-provided MCP tool. Given agent A calls it for agent B, then the call succeeds only if the edge A→B exists. It is refused otherwise, with the list of allowed targets.
- **DEL-4** The child run's grants are the intersection of the child agent's grants and the parent run's grants. Given B has a tool that A lacks, then B's delegated run cannot use it. Exception: a tool marked `helperKeeps` (the page tools; no credential slots, anything outward still asks the owner) stays with B when B's own agent lists it, so a main agent with no tools can hand a page to its page maker.
- **DEL-5** The child's spend counts against its own budget and the parent run's per-run cap. The child cannot start if the parent's remaining cap is below a minimum (default $0.10).
- **DEL-6** Depth limit (default 3, measured from the owner's chat). A delegation beyond it is refused. The runtime also refuses a delegation to any agent already in the current chain, even if the graph allows it.
- **DEL-7** The parent transcript shows a delegation card: child agent, task text, live state, and the child's final summary. Tapping opens the child's own transcript (read-only, replayable like any run).
- **DEL-8** Stopping the parent run stops every running descendant.
- **DEL-9** The child's result returned to the parent is its final summary text. The parent never receives the child's secrets or raw tool output beyond what the child wrote in its summary.
- **DEL-10** Delegation works across harnesses: a Claude parent can delegate to an agent whose run is on Cursor, and the other way round.

**Open questions for Turing (not Nicolas).** (a) Does a child run in the parent's worktree or its own? *Recommended default:* the parent's worktree, children of one parent run one at a time, so there are no concurrent writes and the parent sees the child's edits. (b) Long child runs can exceed a harness's MCP tool-call timeout; the design must handle that (for example, an async pattern of "start, then poll").

**Out of v1:** parallel children writing to one worktree, delegation to another space, owner-defined delegation policies beyond edges.

---

## 9. Automations and routines (AUTO)

Decision 9: "simple nodal workflows that I can configure trigger/actions these will be closely related to routines (routines are implemented automations) so a flow/dag runner is a must - our research pipelines will be just a routine".

Terms used here: an **automation** is a saved graph of nodes. A **routine** is an automation that is installed in a space and switched on. A **run** is one execution of an automation.

**Stories.** As the owner I build a small flow on a canvas: a trigger, a few actions, maybe a branch or an approval. I switch it on. I see when it ran, what each step did, and what it produced, inside my chats. When it fails I can retry from the failing step.

### 9.1 v1 node set (the smallest useful set)

| Kind | Node | What it does | Output |
| --- | --- | --- | --- |
| Trigger | **Schedule** | Fires on `daily HH:MM`, `mon,wed HH:MM` (agentd `parseAt` syntax) or every N hours, in the space time zone | firing time |
| Trigger | **Manual** | "Run now" button, with optional text input | input text |
| Trigger | **Channel message** | A message from the owner on an enabled channel (Slack) that matches a rule: a specific channel, or text that starts with a keyword | message text, sender, channel |
| Action | **Prompt agent** | Starts a session for an agent with a templated prompt, on a workspace or scratch. Waits for the run to end | final summary, state, cost, session link |
| Action | **Call tool** | Calls one app-provided tool (from an enabled plugin) with templated arguments | tool result (JSON or text) |
| Action | **Branch** | Picks one of two paths on a simple condition over an upstream output: equals, contains, is empty, number compare, upstream state | the path taken |
| Action | **Wait for approval** | Pauses the run and shows an approval card. Approve continues, deny ends the path | decision, who, when |
| Action | **Publish page** | Publishes a page from a session's worktree (PAGE). Always preceded by an approval, implicit if no Wait node precedes it | page URL |
| Action | **Send message** | Posts text to the routine's thread in the app, or to a channel (Slack). Channel posts are outward and need approval | message ref |

- **AUTO-1** The node types come from plugins through a node registry **[P: extension points]**. The core ships Schedule, Manual, Prompt agent, Call tool, Branch, Wait for approval and Send message (in-app). Slack contributes Channel message and Send message (Slack). Research contributes its tool nodes.
- **AUTO-2** A node's string fields can reference upstream outputs with a simple template syntax (for example `{{collect.output.count}}`). Given a reference to a node that is not upstream, then saving is refused.
- **AUTO-3** **"Simple" excludes:** cycles and loops (including for-each over a list), arbitrary code or script nodes, sub-flows (an automation calling another), HTTP webhook triggers, manual edits to a running run's graph, more than one trigger per automation. Fan-out (one node feeding several) and fan-in (a node waiting for all its upstreams) are allowed.
- **AUTO-4** The editor refuses to save a graph with a cycle, a node with no path from the trigger, a missing required field, or a node type whose plugin is disabled. Each refusal names the node.

### 9.2 Runs, state, failure

- **AUTO-5** Each run stores its trigger payload, start and end time, final state (`succeeded`, `partial`, `failed`, `cancelled`, `skipped`) and cost. Each node stores its state (`pending`, `running`, `waiting`, `succeeded`, `failed`, `skipped`), attempts, start and end, redacted input and output, and error text.
- **AUTO-6** A schedule slot fires exactly once, across restarts and duplicate processes (agentd `claimScheduleSlot`, PK `(brand, job, slot)`). Given the app was down past the grace window (default 30 min, agentd `graceMin`), then the missed slot is recorded as `skipped: missed`, not replayed.
- **AUTO-7** Given a run of the same automation is still active when the trigger fires again, then the new run is recorded as `skipped: overlap`. *(Default; per-automation "allow overlap" is out of v1.)*
- **AUTO-8** Each action node has a retry policy: number of attempts (default 0 for Prompt agent, 2 for Call tool) and a fixed backoff. Given all attempts fail, then the node's failure mode applies: **stop** (default; downstream nodes are `skipped`, run is `failed`) or **continue** (downstream nodes that depend on it are `skipped`, other paths go on, run ends `partial`). This mirrors pulse, where a failed stage is recorded and the run goes on (`cib:apps/pulse/src/pipeline.ts:3`).
- **AUTO-9** The owner can retry a failed run from its failed node. Upstream outputs are reused, not recomputed.
- **AUTO-10** The owner can cancel a running run. Running agent sessions in it are stopped (CHAT-14).
- **AUTO-11** A run waiting for approval survives an app restart: the approval card is still answerable afterwards. *(Unlike ref-a chat confirmations, which die with the process: `ref-a:apps/api/src/services/runs.ts:70`.)* Approvals expire after a per-node timeout (default 24 h), which ends the path as denied.
- **AUTO-12** Given the app restarts while a node is `running`, then that node is marked `failed` with reason `restart` and the retry policy applies (AUTO-8).
- **AUTO-13** Every run checks budgets before each Prompt agent and paid Call tool node. Given a cap is reached, then the node fails with reason `budget` and no further paid nodes run (SAFE-10). An automation-level daily cap exists (default from the space, as `ScheduleCaps` in agentd).

### 9.3 Where routines and results appear (answers Kepler question 2)

- **AUTO-14** Each routine has its own thread in the chat list, under a "Routines" group, with the octopus of the agent it uses most or a routine icon. Each run posts a run card there: state, duration, cost, the final output of the last node, and a link to the run detail.
- **AUTO-15** A run waiting for approval puts a badge on the routine thread and on the app icon (PWA badge where supported). The approval card is answerable from the thread.
- **AUTO-16** Sessions started by a Prompt agent node are normal chats, marked "started by <routine>". The owner can follow up in them like any chat.
- **AUTO-17** The run detail view shows the graph with each node coloured by state, and per-node input, output, attempts and error.
- **AUTO-18** The automations list shows each automation: on or off, trigger summary, next fire time, last run state.

### 9.4 The research pipeline as a routine

The research routine ships with the Research plugin as data (PLG-5). Its shape, based on `cib:apps/pulse/src/pipeline.ts` and `cib:packages/research`:

1. **Schedule** every 6 hours (pulse's `SLOT_MS`).
2. **Call tool** `pulse.collect` (collectors, store, dedup), failure mode continue.
3. **Call tool** `pulse.enrich` → `pulse.cluster` → `pulse.score`.
4. **Call tool** `research.corroborate` (stories, corroboration).
5. **Branch**: is this the first run after 06:00 local time? Yes → **Call tool** `research.dossier`.
6. In parallel from 1: **Call tool** `markets.collect` (markets job).
7. **Prompt agent** (an editor agent) with the top stories (`pulse_stories`, `pulse_signals` tools) to draft a digest.
8. **Send message** in-app (routine thread). Optional: **Wait for approval** → **Send message** to Slack.

- **AUTO-19** Given the Research plugin is enabled in a space, then the routine above is installed in that space switched **off**, so nothing spends money until the owner turns it on. *(Recommendation: the brief says enabling installs it; it does not say switched on.)*
- **AUTO-20** The exact split of pulse stages into nodes is Turing's call. The requirement is that each paid stage is its own node so budget checks and per-node failures are visible.

**Out of v1:** loops, code nodes, sub-flows, webhooks, email triggers, file-change triggers, automation versioning, sharing automations across spaces, an expression language beyond AUTO-2 and the Branch conditions.

---

## 10. Plugins and marketplace (PLG)

**Stories.** As the owner I see the four bundled plugins and switch each on or off per space. I browse a catalog of bundled agents, skills and automations and add the ones I want to a space.

- **PLG-1** **[P: plugin kernel]** The plugins page lists Claude, Cursor, Slack and Research with name, description, what each contributes (harness, channel, nodes, content) and an on/off toggle for the current space.
- **PLG-2** Turning a plugin on or off takes effect without restarting the app. Turning it off removes its contributions from that space only: harness from the picker and router, tools from grants offered to runs, node types from the editor, settings panels.
- **PLG-3** Given a plugin is turned off and automations in the space use its nodes, then those automations are switched off and marked "needs <plugin>". Given it is turned back on, then they stay off until the owner switches them on.
- **PLG-4** Only first-party plugins, bundled with the app, can be loaded. There is no install-from-URL and no online registry. The API refuses any plugin id not in the bundled manifest list.
- **PLG-5** A plugin may bundle content as data: agents, skills and automations. The Research plugin bundles its automation and skills (AUTO-19).
- **PLG-6** The marketplace lists bundled catalog entries (agents, skills, automations) from the plugins and from the core bundle (the agents and skills in our Claude workspace, flow step `bundles`). "Add to space" creates an editable copy marked bundled with its version (`isBundled`, `bundledVersion` in ref-a's schema and `ref-a:packages/db/src/seed/bundled.ts`).
- **PLG-7** **Edited copies.** Given the owner edited a bundled copy, then a newer bundle version never overwrites it. The entry shows "update available", with a choice to keep, or to replace after seeing the difference.
- **PLG-8** **Uninstall.** Disabling a plugin keeps copies of its content. Unedited copies of its content can be removed in one step with the owner's confirmation. Edited copies are never removed automatically. They become plain user content.
- **PLG-9** Plugin settings (for example Slack tokens, Cursor binary path) are entered in the plugin's settings panel. Secret fields are stored as credentials (SAFE-1) and never shown again after saving.

**Out of v1:** third-party plugins, online registry, paid plugins, plugin sandboxing beyond first-party trust, UI contributions other than settings panels and transcript cards *(confirm with Turing)*.

---

## 11. Slack (SLK)

**Stories.** As the owner I DM an agent in Slack from my phone and get the same session as in the app. A Slack message can trigger a routine.

- **SLK-1** With the Slack plugin on and configured (socket mode, as `cib:apps/agentd/src/slack.ts` and the socket-mode hub), the owner can DM the space's bot. A top-level DM starts a session; a thread reply is a follow-up, as agentd today.
- **SLK-2** Only the owner's Slack user id (set in plugin settings) is accepted. Messages from anyone else are ignored and audited (agentd `access.ts`, `intake.ts`).
- **SLK-3** A Slack-started session also appears in the app's chat list, marked with a Slack badge. Its transcript in the app is the full one. Slack shows progress and the final summary, as agentd's `Ui` does.
- **SLK-4** Given a follow-up is sent in the app on a Slack-started session, then the reply also appears in the Slack thread. *(Default; see question N-6.)*
- **SLK-5** Session commands in Slack (`stop`, `status`, `diff`, `commit`, `discard`, `pr`) keep working, with the same rules as CHAT-22 to CHAT-28. `pr` from Slack still needs approval, given in Slack or the app.
- **SLK-6** Inbound messages are deduped (agentd `claimInbound`), rate-limited, and a Slack retry never starts a second run.
- **SLK-7** The **Channel message** trigger (AUTO, 9.1) fires only for owner messages in a configured channel or with a configured keyword prefix. A message that triggers a routine does not also start a chat session.
- **SLK-8** Posting to any Slack channel other than replying to the owner in their DM or thread is an outward action and needs approval (G-3).
- **SLK-9** One Slack app per space, or one app for all spaces with a channel-to-space mapping? *Default:* one bot token per space, as agentd's per-brand bots. Turing confirms.

**Out of v1:** other channels (WhatsApp, Telegram, email), Slack slash commands, Slack interactive approval buttons *(nice to have; text reply "approve" is acceptable)*.

---

## 12. Pages (PAGE)

**Stories.** As the owner I ask an agent for a page. It builds it in its worktree from site-kit. I preview it, publish it privately to my network with one approval, and roll back if it is wrong.

- **PAGE-1** An agent builds a page inside its session worktree from `site-kit` (`ref-a:packages/site-kit`, `USAGE.md`). The app provides a tool that packages the build output and submits it for publishing.
- **PAGE-2** Submitted output is validated before any deploy: size quota, file types, path safety, HTML scan and an accessibility check, as `ref-a:apps/api/src/services/sites/validate.ts`, `scan.ts`, `html-scan.ts`, `a11y.ts`. Given validation fails, then nothing is deployed and the agent gets the reasons.
- **PAGE-3** Each publish writes a new immutable `deploy/<id>`. A deploy is never modified after it is written.
- **PAGE-4** Going live switches the page's pointer to the new deploy atomically: a request during the switch gets either the old or the new version in full, never a mix.
- **PAGE-5** Rollback moves the pointer to any earlier deploy of the same page, in one action, without rebuilding.
- **PAGE-6** Every publish (first publish, update, rollback) is an outward action and needs an approval card showing the page name, target URL and deploy size. *(Default: yes even for local private publish; see question N-7.)*
- **PAGE-7** The default publish target is local: the app itself serves pages on the LAN or tailnet, behind the owner's sign-in. A page is not reachable from the public internet unless the owner configures a tunnel outside the app.
- **PAGE-8** **[P: extension points]** The publish target is a provider. v1 ships the local provider. ref-a's wildcard-domain publisher is a second provider for the dual-VPS deploy (not required to work in v1, only to fit the interface).
- **PAGE-9** The pages list shows each page: name, current deploy, published time, URL, and its deploy history with rollback. Unpublish takes the page offline and keeps its deploys.
- **PAGE-10** Preview: the owner can open a deploy before it goes live, at a URL that is not the live one.

**Out of v1:** custom domains, a visual page editor, public hosting from a homelab, page analytics, media library beyond what site-kit needs.

---

## 13. Safety (SAFE)

- **SAFE-1** Secrets (API keys, tokens, SSH keys, Slack tokens) are stored encrypted at rest (as `credentials` in ref-a's tenant schema). The encryption key is in the host env, not in the database.
- **SAFE-2** No secret value reaches model context: not in prompts, instructions, skills, tool results, the router call or harness env. Tools that need a key read it host-side (pattern: `cib:apps/agentd/src/tools/research.ts:1-3`).
- **SAFE-3** No secret value appears in logs, `run_events`, automation node outputs, error messages, test fixtures or any git commit. All stored text and log lines pass through the redactor (`cib:packages/redact`), which also scans `.env*` values in workspaces.
- **SAFE-4** Test: seed a known fake secret into a credential and into a workspace `.env`, run a session that tries to print it, read it and commit it. The secret string appears nowhere in the database, logs, transcript, diff or commit.
- **SAFE-5** Sensitive files (`.env*`, keys) are never committed by the app and their contents are never shown in a diff (CHAT-23, CHAT-24).
- **SAFE-6** Nothing is published, pushed or sent outward without the owner's explicit approval (G-3). This holds for chats, delegated runs, automations and Slack-started sessions alike. The harness never holds push credentials; only the host can push (agentd `Remote`).
- **SAFE-7** Each run's MCP proxy token is scoped to that run, dies with it, and resolves what the call may touch from the token, never from tool arguments (`ToolScope` in agentd).
- **SAFE-8** Budgets exist at three levels: per run, per agent per week, per space per week (reusing the weekly ledger in `cib:packages/budget`). Router and AI-help calls count against the space.
- **SAFE-9** Given a run reaches its per-run cap, then it is stopped and ends as `capped` with reason `budget`. Given a weekly cap is reached, then new runs for that agent or space are refused with a message that says which cap and when it resets. Estimated costs (HAR-4) count.
- **SAFE-10** Given an automation would exceed a cap, then it is skipped or the node fails with reason `budget`, as AUTO-13. Nothing silently overspends.
- **SAFE-11** Every outward action, approval decision, session command and plugin toggle writes an audit row (as `Store.audit` in agentd).
- **SAFE-12** Content fetched from the web by tools is marked as untrusted before it reaches the model (`cib:apps/agentd/src/tools/untrusted.ts`).

---

## 14. Deploy (DEP)

**Stories.** As the owner I install polvo-bot on one home machine by following one document, then install it as an app on my phone and laptop, reachable over my LAN or tailnet.

- **DEP-1** `deploy/homelab` contains a compose file for Postgres, systemd units for the API (and anything else that runs), a deploy script and an `.env.example` listing every variable with a comment. No variable holds a real value.
- **DEP-2** The runbook (`docs/runbooks/homelab.md`, step `docs`) takes a first-time user from a clean Linux machine with Node, git and Docker to a working app. It covers installing and logging in to Claude Code and Cursor CLI, creating the service and harness OS users, and adding the first workspace. Acceptance: someone following it literally, with no other help, reaches a working first chat.
- **DEP-3** The deploy script is idempotent: running it twice leaves the same working state and runs pending DB migrations.
- **DEP-4** A health endpoint reports API, DB, and each harness's availability.
- **DEP-5** The web app is an installable PWA (manifest, icons, service worker). Browsers only allow install over HTTPS or on localhost, so the runbook documents HTTPS on the tailnet (for example Tailscale's built-in certificates) or a LAN certificate. *(Plain http on a LAN IP is not installable. This is a real constraint, not a choice.)*
- **DEP-6** The API listens only on the interfaces the owner configures (default: localhost plus the tailnet interface). The MCP proxy binds to 127.0.0.1 only (`toolsPort` in agentd).
- **DEP-7** Backups: the runbook documents backing up Postgres and the data directory (deploys, scratch, cloned workspaces).

**Out of v1:** dual-VPS deploy working end to end (decision 7: it follows), Docker image builds on this dev machine (little disk), Kubernetes, auto-update.

---

## 15. Non-functional (NFR)

- **NFR-1** Every screen works in light and dark themes. Every `:hover` is checked against the active or selected state of the same control for contrast (WCAG AA 4.5:1 for text).
- **NFR-2** Every screen is usable at 360 px wide with no horizontal page scroll. Canvases (team, automations) can be panned and zoomed by touch. Editing a graph on a phone may be limited to viewing plus toggles *(default; full graph editing on phone is out of v1)*.
- **NFR-3** No raw HTML `<select>`, unstyled input, or default-styled scroll container where `@polvo/ui` has a component. Missing components are added to `@polvo/ui`. A lint or grep check in CI enforces no bare `<select>` in `apps/web`.
- **NFR-4** Raw colour values appear only in `packages/ui/src/theme/tokens.css`.
- **NFR-5** **Replay correctness**: a test streams a run, disconnects the client at random points, reconnects with the last seen sequence, and checks that the joined event list equals the server's list exactly (CHAT-10).
- **NFR-6** **Startup recovery**: on start, runs left `queued` or `running` become `failed` with reason `restart`, and each affected chat gets a notice that the worktree was kept (`failOrphans`, `cib:apps/agentd/src/runner.ts:721-728`). Automation nodes follow AUTO-12; waiting approvals follow AUTO-11.
- **NFR-7** Time to first streamed event after send, router excluded, is under 3 s on the homelab when the harness is warm. *(Target, not a gate; measured in the live check.)*
- **NFR-8** Brand: polvera theme, lowercase `polvera`, flat octopus art with no gradients or partial opacity in character art (AGENTS.md).
- **NFR-9** Every package with logic has unit tests that run with no browser and no network (`pnpm --filter <pkg> test`).
- **NFR-10** Motion respects `prefers-reduced-motion`. Every interactive control is reachable by keyboard and has an accessible name.

---

## 16. Answers to the brief's "Open Questions for Kepler"

**UX-1: One-tap chat start.** Make every choice default and visible, never required. "New chat" opens a composer with the space's default agent, that agent's default workspace and "auto" harness. The owner types and sends. Three chips above the composer let him change agent, workspace or harness before the first send. Tapping an agent in the contacts list starts a chat with it the same way. *Trade-off:* defaults can send work to the wrong repo silently. Mitigation: the workspace chip is always visible and the first transcript line says "on <workspace>, branch agent/<slug>".

**UX-2: Where routines and results appear.** In the chat list, as threads under a "Routines" group (AUTO-14 to AUTO-18), plus a separate automations editor for building them. Results are run cards in the routine's thread, and agent sessions a routine starts are ordinary chats. *Trade-off:* busy routines can crowd the chat list. Mitigation: the group collapses, and only failed or waiting runs show a badge. The v1 node set is in 9.1.

**UX-3: Diff, commit, discard, PR as chat actions.** They live in two places: buttons on each run's final card and a session menu in the chat header. Diff opens a side panel (a full-screen sheet on phone). Commit opens a small dialog with an editable message. Discard needs a confirmation dialog when there is unsaved work. PR shows an approval card, since it is outward. Typed commands (`diff`, `commit`) also work in the composer for parity with Slack. *Trade-off:* typed commands can clash with prompts. Rule: a message that is exactly a command word (with an optional argument) is a command; anything else is a prompt.

**UX-4: Trait composer scope.** Four groups, one choice each, plus free tags:
- Role: builder, researcher, writer, reviewer, operator.
- Tone: plain, warm, terse.
- Autonomy: ask first, act and report.
- Detail: short answers, thorough.
- Free expertise tags (for example "Postgres", "Instagram").

Traits write a delimited block into the instructions. AI help drafts the rest from a one-line job description and suggests rewrites of a selection, always as an accept/reject suggestion. *Trade-off:* fixed groups limit expression. That is deliberate. The free-text instructions stay the source of truth, and traits only start it.

**UX-5: Keeping the skill wizard optional.** The plain editor is the default. The wizard is a secondary button and side panel that fills the editor as it goes, can be left at any step, and is never required to save. *Trade-off:* new users may not find it. Mitigation: an empty skill editor shows a one-line hint pointing to it.

---

## 17. Questions for Nicolas

Each has a default. Work proceeds on the default if there is no answer.

- **N-1 Approval scope.** Is G-3 the right list of outward actions (push or PR, channel posts other than replies to you, page publish, paid calls above a per-call cap)? *Default:* yes.
- **N-2 Agent memory.** Memory is markdown in the workspace, but each session writes on its own `agent/*` branch, so memory only carries over once committed and merged. Should memory instead live in a per-agent directory outside the worktrees (still markdown, still in the workspace's data area, but not on a branch)? *Default:* outside the worktrees, in a per-space memory directory that is a git repo of its own, so it is shared at once and still versioned. This bends decision 5's wording ("in the workspace"), so it needs your confirmation.
- **N-3 Cursor budgets.** If Cursor CLI reports no cost, budgets for Cursor runs work on estimates (HAR-4). Acceptable? *Default:* yes, labelled as estimates, with time and turn limits as the hard stop.
- **N-4 Research routine on install.** Enabling the Research plugin installs the routine switched **off**. *Default:* off.
- **N-5 Router override.** Can you pick harness and model by hand at chat start (skipping the router)? *Default:* yes (CHAT-7).
- **N-6 Slack and app mirroring.** Does a reply in the app on a Slack-started session also post to the Slack thread? *Default:* yes.
- **N-7 Local page publish.** Does publishing to your own private LAN still need an approval card? *Default:* yes. It costs one tap, and the same flow is then safe when a public provider is added.
- **N-8 Uninstall behaviour.** When a plugin is turned off, are its unedited bundled copies removed or kept? *Default:* kept, with a one-step "remove unedited copies" option (PLG-8).

## 18. Assumptions

1. Decisions 1 to 11 of the brief stand. The "Proposed" items are built on and tagged **[P]**.
2. Claude Code and Cursor CLI can both run headless with streamed events, resume and MCP tools (brief, key assumption 1). The Cursor binary is updated before its adapter is written.
3. Per-call approval only covers app-provided tools. Built-in harness tools are limited by worktree, OS user and network policy (brief, key assumption 2).
4. One owner and one machine. A worktree plus a separate OS user is enough isolation (brief, key assumption 4).
5. The schedule syntax from agentd (`parseAt`) plus "every N hours" is enough for v1 schedules.
6. Scratch chats each get a subfolder of the space scratch directory (WS-6).
7. The space time zone is a space setting, default `America/Sao_Paulo` (as agentd and budget today).
8. The router model ids in decision 8 are available on OpenRouter. Not verified here.
9. Hosting customers' harness subscriptions is not part of v1. Self-hosted use with the owner's own logins is (brief, open research question 1).

## 19. Out of scope for v1 (consolidated)

- Teammates, roles, invitations UI, SSO, email password reset.
- Task surface and task trackers. ref-a CRM, finance, voice, geo.
- ref-a's in-process loop as a harness. Harnesses other than Claude Code and Cursor CLI. Switching harness mid-session.
- Non-git workspaces, remote workspaces, automatic base sync, merging branches or resolving conflicts in the app.
- Third-party plugins, an online registry, paid plugins.
- Automation loops, for-each, code nodes, sub-flows, webhook, email and file triggers, multiple triggers per automation, overlapping runs, automation versioning, cross-space sharing.
- Delegation across spaces, parallel children writing one worktree.
- Channels other than Slack. Slack slash commands.
- Custom domains, public hosting from a homelab, visual page editor, page analytics.
- A working dual-VPS deploy, Docker builds on the dev machine, auto-update.
- Full graph editing on phone.
- Browser automation in tests (AGENTS.md). Nicolas reviews visual work himself.

## 20. Traceability: flow step → requirements

| Flow step | Requirements |
| --- | --- |
| `architecture` | All sections. Open items handed over: CHAT open question (attachments), DEL (a) and (b), SLK-9, AUTO-20, PLG out-of-scope note on UI contributions, HAR-4 estimate method |
| `bootstrap`, `brand-landing` | NFR-1, NFR-3, NFR-4, NFR-8, NFR-10 |
| `avatar` | AGT-2, NFR-8, NFR-10 |
| `proto-shell` | AUTH-6, NFR-1 to NFR-4, DEP-5 (manifest and service worker) |
| `proto-chat` | CHAT-1 to CHAT-28 (mocked), UX-1, UX-3, AUTO-14 to AUTO-16 (routine threads) |
| `proto-agents` | AGT-1 to AGT-10, SKL-1 to SKL-4, UX-4, UX-5 |
| `proto-team` | DEL-1, DEL-2, DEL-7 |
| `proto-plugins` | PLG-1 to PLG-9, WS-1 to WS-8 (settings), SLK settings |
| `proto-pages` | PAGE-5, PAGE-9, PAGE-10 |
| `proto-automations` | AUTO-1 to AUTO-5, AUTO-14 to AUTO-19 |
| `db` | AUTH-4, WS-3, CHAT-9, AGT-1, AGT-5, SKL-1, AUTO-5, AUTO-6, PLG-6, SAFE-1, SAFE-8, SAFE-11 |
| `kernel` | HAR-1, PLG-1 to PLG-5, AUTO-1 |
| `engine-core` | WS-5, WS-6, WS-8, CHAT-8, CHAT-12 to CHAT-28, HAR-2, HAR-7, AGT-5, AGT-6, SKL-5, SKL-6, SAFE-2 to SAFE-7, SAFE-9, SAFE-12, NFR-6 |
| `automations` | AUTO-1 to AUTO-13, AUTO-19, AUTO-20 |
| `plugin-claude` | HAR-2 to HAR-6, SKL-5 |
| `plugin-cursor` | HAR-2 to HAR-6, SKL-5, N-3 |
| `router` | CHAT-3 to CHAT-7 |
| `bundles` | PLG-6, PLG-7 |
| `api` | AUTH-1 to AUTH-7, WS-1 to WS-7, CHAT-9 to CHAT-11, CHAT-17 to CHAT-20, AGT-4, AGT-7, SKL-7, SAFE-8 to SAFE-11, DEP-4, DEP-6, NFR-5 |
| `delegation` | DEL-3 to DEL-10 |
| `plugin-slack` | SLK-1 to SLK-9, AUTO-1 (channel nodes) |
| `plugin-research` | AUTO-19, AUTO-20, section 9.4, PLG-5 |
| `pages` | PAGE-1 to PAGE-8, PAGE-10 |
| `deploy-homelab` | DEP-1, DEP-3, DEP-5, DEP-6 |
| `contract-freeze` | answers to N-1 to N-8 folded in |
| `integrate-chat` | CHAT-1 to CHAT-28, NFR-5, NFR-7 |
| `integrate-manage` | AGT-*, SKL-*, DEL-1, DEL-7, PLG-*, SLK-3 |
| `integrate-pages` | PAGE-5, PAGE-6, PAGE-9, PAGE-10 |
| `integrate-automations` | AUTO-*, section 9.4 |
| `review` | every requirement; SAFE-4 and NFR-5 are mandatory tests |
| `live-check` | CHAT-3, CHAT-10, CHAT-12, HAR-2 (both), DEL-3, AUTO-6 or a manual run, PAGE-3 to PAGE-5, DEP-4 |
| `docs` | DEP-2, DEP-5, DEP-7 |
