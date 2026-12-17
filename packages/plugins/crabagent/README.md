# @polvo/plugin-crabagent

The crabagent harness: Sandcrab's own coding agent, one native binary started as
`crab acp --host-sandbox` inside polvo's own isolation (the default backend, `polvo`), or as
`crab --template <template> acp` with a Sandcrab sandbox of its own (`libkrun`, `docker`), and
driven over ACP v1 by the base (`@polvo/acp`). The
plugin is a profile (`src/profile.ts`), its settings (`src/plugin.ts`) and model lists
(`src/models.ts`). Off until the owner switches it on.

Sandcrab 0.5.0 renamed the binary to `crab` (#766). The plugin id, the harness id, the settings keys
and `POLVO_CRABAGENT_BIN` keep the name `crabagent`. crab reads only `SANDCRAB_AGENT_*` variables:
0.5.0 ignores every `CRABAGENT_*` one, so polvo sets none.

The unit tests run the kernel's scripted agent (`fake-acp.mjs`) in the binary's place. One live
test drives the real binary ("Checked against", below). The contract was read from crabagent's own
documentation and source (`docs/crab.md`, "ACP mode", and `crates/sandcrab-agent/src/acp/` of
the Sandcrab repository); "Not verified" at the end lists what is still open.

## Polvo's isolation (the default backend, `polvo`)

`crab acp --host-sandbox` (Sandcrab `docs/crab.md`, "Host-sandbox mode") runs the
session's tools in crabagent's own process, through the same native tool code `crabd` runs. There
is no sandbox of crabagent's own: like every other agent CLI the process starts on the run launcher
(`currentRunLauncher()`; the profile sets no `placement`), so polvo's isolation is its whole
boundary.

| `POLVO_ISOLATION` | Where crabagent and its tools run |
| --- | --- |
| `sandcrab` | in the run's Sandcrab sandbox: the run's mounts, network off but the loopback forwards to polvo's proxies, its labels, TTL and sweep |
| `users` | as the space's run user: file permissions, the run firewall, the egress and model proxies, the run-env guard and the run user's sweep |
| `none` | refused (`NO_RUN_USER`): no run user, so nothing below holds. Choose `libkrun` or `docker` there |

What crabagent cannot enforce in this mode, polvo does:

- **Read-only folders.** crabagent refuses a write into `_meta.sandcrab.readOnlyDirectories` (the
  git mirrors) in its file tools only; `bash` and `process_start` programs write as the process's
  user. The mirrors are read-only for that user at the OS level: host-owned and group read-only
  under `users` (`shareReadOnly` in `@polvo/workspaces`), a read-only mount under `sandcrab` (the
  launch spec gives them `ro`, role `mirror`). Tested: the launch spec here
  (`test/host-sandbox.test.ts`), and the space's own run user failing to add, edit, delete,
  chmod or move anything in its mirror (`packages/engine/test/isolation/files.test.ts`, inside
  the workspace container).
- **Leftovers.** A cancel stops a `bash` command's process group, and a closing session stops its
  `process_start` programs; a program that calls `setsid`, or one whose crabagent was killed with
  SIGKILL, stays. Under `users` the engine's guard sweeps the space's run user when the space's
  last run ends (review N2: SIGTERM, the kill grace, SIGKILL, until none is left); under
  `sandcrab` the run's sandbox is destroyed before the run's exit is handed back. Tested:
  `packages/engine/test/isolation/leftovers.test.ts` (a `setsid` program outlives its parent's
  SIGKILL and the guard's sweep ends it, as a real pool uid); the sandbox's destroy on exit is
  `@polvo/launcher-sandcrab`'s own tests. While other runs of the space go on, a leftover lives
  until the last one ends, as for every harness.
- **Flags.** `--host-sandbox` refuses `--template`, `--network`, `--env`, a backend
  (`--backend`, `SANDCRAB_BACKEND`) and `--fake-executor`. The argv is exactly
  `<binary> acp --host-sandbox`; neither `SANDCRAB_BACKEND`, `SANDCRAB_CRABD`, `--templates-dir`
  nor the `sandcrabHome` setting reaches the process, whatever the settings say.
- **Keys.** crabagent's state root (`SANDCRAB_HOME`) is `<runDir>/sandcrab-home`, a per-run
  folder polvo makes new (an earlier attempt's is removed first) and removes with the run, so no
  key saved by `/login` is in it; never `.sandcrab` in the space HOME. The environment holds the
  model proxy's per-run token in the key's variable, never the key: a provider the proxy cannot
  carry, or a run without the proxy's grant, is refused ("The key", below), and the key's
  variable outside a run (the health check) holds `PROBE_KEY`, a placeholder: `session/new` only
  needs a key to be there.

After the result the base waits its own default (2 s) before the group is killed: there is no
sandbox of crabagent's to take down.

A computer run (an agent that works without asking, on a server with `POLVO_COMPUTER=on`) is
taken here, as on Claude Code and Codex (#345). crabagent hands its `bash` and `process_start`
commands its own environment less the model key variables, except the key variables a run's credential proxy grants fill (`SANDCRAB_HOST_PROXY_KEY_VARS`, sandcrab#103; Sandcrab v0.4.2,
`crates/sandcrab-agent/src/acp/host.rs` `model_key_vars`, `crates/sandcrab-guest/src/tools/exec.rs`),
and changes neither HOME nor PATH. The process gets the engine's env unchanged (`@polvo/acp`'s
`checkComputerLaunch`: HOME, PATH with the agent's shims first, git, the egress proxy and the
broker's variables), and starts from the harness root only (`/opt/polvo-harness`, where the recipe
installs it; a `binaryPath` or `POLVO_CRABAGENT_BIN` elsewhere refuses a computer run). crabagent
reads nothing in HOME: its state root is `SANDCRAB_HOME`, the run's own. Under the engine's gate
every request is allowed and noted (`auto_approved`), never asked. Checked against the
v0.3.0 binary, pinned then (not run again on 0.4.1 or 0.4.2): `test/live/computer.test.ts` (set `CRABAGENT_HOST_SANDBOX_BIN`) runs a real
`bash` call through a loopback model and reads what the command saw.

A computer run can use the browser: `agent-browser` is the shim in `/opt/polvo/agent/bin`, first on
the PATH crabagent's commands get ([docs/security.md](../../../docs/security.md#the-browser)).
`test/live/browser.test.ts` (the same variable, plus the shim installed) has the agent's `bash` open
a loopback page in one call and screenshot it in the next, and reads the PNG.

## crabagent's own sandbox (`libkrun`, `docker`)

For a computer one person owns, where polvo runs agents as its own user (`POLVO_ISOLATION=none`).
Every other harness runs the run's work in its own process, so polvo isolates that process.
crabagent's process runs none of it here: for each session it creates a Sandcrab sandbox, mounts the
session's folders at their own paths, and runs every file and command tool there. Its own process
only talks to the model, to polvo's MCP server and to the sandbox.

So the profile sets `placement: "host"` (`@polvo/acp`, "On the host"): the process starts through
`currentLauncher()`, not `currentRunLauncher()`.

| `POLVO_ISOLATION` | Where crabagent's process runs | Where its tools run |
| --- | --- | --- |
| `sandcrab` | on the host, as the space's run user (the local launcher) | its own sandbox |
| `users` | on the host, as the space's run user (unchanged) | its own sandbox |
| `none` | as the developer (unchanged) | its own sandbox |

Why that weakens nothing:

- Only this profile sets the field. Every other harness keeps `currentRunLauncher()`, so with
  `sandcrab` it still starts in polvo's sandbox.
- The spec is the same `launchSpecOf` result, with a `run` identity: the local launcher drops to the
  space's run user, applies its limits, and the sweep of that uid stops the process. It is never
  polvo's own identity (`HOST`).
- The firewall for run uids still holds: the process reaches the egress proxy, the model proxy and
  polvo's MCP server, nothing else.
- crabagent hands a sandbox only what `--env` names, and the profile never passes `--env`
  (`acp/host.rs`: `config.env.extend(self.cli.env ...)`). The model key and the MCP token stay in
  the host process.

What it costs: the run user must be able to use the Sandcrab backend (next section), and
crabagent's sandboxes are not polvo's. They carry no `polvo.owner` / `polvo.group` label, so
polvo's sweep and `recoverSandboxes` do not find them; crabagent destroys its own when the session
closes, when stdin ends and on SIGTERM. After a SIGKILL a libkrun microVM ends with the process; a
Docker container does not.

## The backend

The plugin's `backend` setting, under Advanced: `polvo` when unset. A value that is none of the
three refuses every run before anything starts (`NO_BACKEND`), and health says to choose one.

| Backend | What the run user needs | When |
| --- | --- | --- |
| `polvo` | nothing: polvo's isolation (above) | the default; a server install |
| `libkrun` | nothing but the libkrun install: each sandbox is a microVM that user starts itself, no daemon | `POLVO_ISOLATION=none`, preferred |
| `docker` | the Docker socket, which is as good as root on the host | `POLVO_ISOLATION=none`, only on a computer one person owns |

For `libkrun` and `docker`, `SANDCRAB_BACKEND` is the backend.

crabagent embeds the Sandcrab SDK; it does not go through `sandcrab server`. Going through the
server's socket (so the run user needs only that socket) needs work in Sandcrab first: an ACP host
that opens sandboxes through the server API, the run uid allowed on the socket and in
`allow_sandbox_uids`, and the session's folders inside the server's mount roots.

The template (`template`, default `ts-dev`; `libkrun` and `docker` only) needs two things on the host:

- its image built and pinned (Sandcrab's `templates/build.sh`); the pins live in `SANDCRAB_HOME`,
  from the `sandcrabHome` setting. Empty, crabagent uses `.sandcrab` in the run's HOME, which has
  no pin unless one was made there;
- its folder (`<dir>/<template>/sandcrab.toml`) where crabagent looks: `./templates` of the
  process's working directory, then `<SANDCRAB_HOME>/templates`. A run's working directory is the
  checkout, so the first never matches. Either install the templates under the state folder, or
  name their folder in the `templatesDir` setting, which the launch passes as `--templates-dir`.
  Neither: the first prompt fails with "template not found" (`-32603`,
  `data.kind = template_unavailable`).

## Settings

On the settings page, **Add model** accepts any ID from the selected provider. OpenRouter
suggestions are available as you type. When OpenRouter is the selected provider, adding a match
fills its token prices. The page keeps each provider's model list and key separately.


| Key | What |
| --- | --- |
| `provider` | `openrouter` (default), `openai` (OpenAI's API over Responses, an API key), `openai-compatible`, `anthropic`, `subq` (SubQ Chat Completions), `opencode-go` (OpenCode Go, the subscription: the key must come from a workspace with a Go subscription, else Go answers 403; not verified), `opencode` (the OpenCode Console, pay as you go, on crab's `openai-compatible` client; not verified). Never `codex`: crab 0.5.0 removed it |
| `apiKey` | secret: the provider's key |
| `models` | model ids, comma-separated, the default first, e.g. `openai/gpt-5.4-nano, anthropic/claude-haiku-5.5` (OpenRouter) or `gpt-6.2-sol` (OpenAI). Empty: a short list per provider, with list prices (`src/models.ts`; OpenRouter's is those two; none for `openai-compatible`) |
| `modelPrices` | a model's price, one per line or separated by `;`: `model = input / output [/ cache read [/ cache write]]`, USD per million tokens, e.g. `my-model = 0.5 / 2 / 0.05; other = 1 / 4`. The settings form is one line, so use `;` there. Replaces a listed price; a line for a model not in `models` is not used. Health lists the lines it could not use (Cost) |
| `baseUrl` | required for `openai-compatible`; another address for the presets; ignored for `anthropic` |
| `backend` | Advanced: `polvo` (default), `libkrun` or `docker` |
| `template` | Sandcrab template, default `ts-dev` (`libkrun`, `docker`) |
| `templatesDir` | `--templates-dir`, absolute (`libkrun`, `docker`) |
| `sandcrabHome` | `SANDCRAB_HOME`, absolute (`libkrun`, `docker`) |
| `crabdPath` | `SANDCRAB_CRABD`, absolute (`libkrun`, `docker`) |
| `contextWindow` | Advanced: the window, in tokens, of a model with none of its own (below). Empty: crabagent's own figure (per model family, else 128000) |
| `compactAt` | Advanced: the compaction target of every model without its own, a whole percent from 1 to 100. Empty: crabagent's own 40 % |
| `modelContext` | Advanced: per model, `model = window / target%` separated by `;`, either part alone (`subq-savant-1.4 = 4000000 / 40%; my-model = 25%`). A line for a model not in the list, or one that does not read, is named on the health line |
| `maxTurns` | Advanced: `SANDCRAB_AGENT_MAX_TURNS`, the most model requests crabagent makes in one turn of its work (crabagent's own default is 100), default 1000. Past it, crabagent stops and asks you to say continue; polvo's run limits (320 turns, 2 h) still apply on top |
| `binaryPath` | the binary, absolute. Empty: `POLVO_CRABAGENT_BIN`, else the installed one |
| `approvals`, `billing` | as every ACP harness |

### Context window and compaction target (#644)

crabagent compacts a conversation once it takes a share of the model's context window, after the
20000 tokens it keeps for the answer (Sandcrab v0.4.2, `engine/context.rs`). polvo passes both:

- The window (`SANDCRAB_AGENT_CONTEXT_WINDOW`): the model's `modelContext` line, else the list's
  (the SubQ Savant models carry their true 4000000 tokens, from SubQ's models page), else
  `contextWindow`, else none and crabagent's own figure. A model crabagent does not know is taken
  to have 128000 tokens: at its default of 40 % that compacts near 43000 tokens.
- The target (`SANDCRAB_AGENT_COMPACT_AT`): the agent's own (`RunRequest.compactAtPct`, the agent
  editor's Advanced, Long conversations), else the model's `modelContext` line, else `compactAt`,
  else crabagent's own 40 %. Always passed, so the figure the agent editor shows is the one
  crabagent uses. 100 compacts only when the conversation no longer fits; polvo never passes 0
  (crabagent's "never").

Every model in the harness's list carries its resolved target (`HarnessModel.compactAtPct`) and
its window when known, so the agent editor says what an agent with no target of its own gets.
Other harnesses compact on their own and take no target: the editor hides the field for them.

crabagent's other limits (retries, wall time, tokens and cost per turn, the loop limit, the
compaction reserve) are not settings: polvo's own run limits (turns, time, budget)
end a run, and crabagent's defaults stand below them. `maxTurns` is a setting, and polvo's run
limits apply on top of it too: a run ends at 320 turns or 2 hours, whatever it says.

## The install

In the workspace container, **Install crabagent** on the plugin page (or
`POLVO_HARNESS_AUTO_INSTALL=crabagent`) runs the engine's `HarnessInstaller` with `crabagentRecipe`
(`src/recipe.ts`) and the pin in `src/pin.ts`: Sandcrab's release `v0.5.1`,
`crab-0.5.1-<x86_64|aarch64>-unknown-linux-musl.tar.gz` from
`https://github.com/polvera-org/sandcrab/releases/download`. The archive's SHA-256 is checked, then
`crab-0.5.1-<triple>/crab` alone is unpacked (`tar --no-same-owner --no-same-permissions`; not the
`sandcrab-agent` link beside it) and its own SHA-256 checked; only then is it put in place, 0755.
The installer runs `crab --version` (`crab 0.5.1`) as its check user with the network refused,
and switches `/opt/polvo-harness/crabagent/current` to it (the binary is `current/crab`). That path reaches the plugin as
`POLVO_CRABAGENT_BIN`; a `POLVO_CRABAGENT_BIN` set in the host's environment, or `binaryPath`,
wins over it. `/opt/polvo-harness` is mounted read-only in every Sandcrab sandbox, so the same path
runs under `POLVO_ISOLATION=users` and `POLVO_ISOLATION=sandcrab`.

The build is static musl, so it runs on the container's glibc 2.36 (Sandcrab's glibc builds need
2.39). A new pin: download both archives, check each against the release's `<archive>.sha256` and
`SHA256SUMS`, hash the `crab` inside each, and record the version and all four digests in
`CRABAGENT_CLI_PIN` (`src/pin.ts`), the one constant to change. Nothing
is read from the release at install time but the archive itself.

## The launch

argv is `<binary> acp --host-sandbox` (`polvo`), or `<binary> --template <template>
[--templates-dir <dir>] acp` (`libkrun`, `docker`). Everything else is environment, on top of the
run's own (`req.env`); the base refuses a run with a secret on argv.

| Variable | Value |
| --- | --- |
| `SANDCRAB_AGENT_PROVIDER` | the provider. SubQ and `opencode` (the OpenCode Console) use the `openai-compatible` client: crab 0.5.0 reads `opencode` as `opencode-go` |
| `SANDCRAB_AGENT_BASE_URL` | through the model proxy (a provider with a route, on crabagent's default address; not `openai-compatible`, nor a preset given another base URL): the proxy's URL plus `/v1`, and never for `anthropic` (`ANTHROPIC_BASE_URL` is the proxy's URL). Otherwise the base URL, when set |
| `SANDCRAB_AGENT_MODEL` | the run's model, else the first of the list. Absent for `anthropic` with neither (crabagent's own default); any other provider with neither is refused |
| the key | `OPENROUTER_API_KEY`, `OPENAI_API_KEY` (`openai-compatible`, `openai`, `subq` and `opencode`), `ANTHROPIC_API_KEY` or `OPENCODE_API_KEY` (`opencode-go`), by provider (crab's defaults; `SANDCRAB_AGENT_API_KEY_ENV` is not set). Through the model proxy it holds the run's token, not the key ("The key") |
| `SANDCRAB_HOST_PROXY_KEY_VARS` | `polvo` only (#506): comma-separated key variables of the other providers whose value in the run's env is a host-issued credential proxy token (`polvo-cred-` + 64 hex), never the active provider's variable and never a variable that merely is set. Absent without such a grant. crabagent then lets those variables reach its commands; a build that does not read the variable still scrubs them |
| `SANDCRAB_BACKEND` | the backend (`libkrun`, `docker`); never for `polvo` |
| `SANDCRAB_HOME` | `polvo`: `<runDir>/sandcrab-home`, new and empty each run. Otherwise from the settings, when set |
| `SANDCRAB_CRABD` | from the settings, when set (`libkrun`, `docker`) |
| `SANDCRAB_AGENT_SESSIONS_DIR` | `<stateDir>/crabagent/sessions`, kept so a later run can resume; without a state folder, `<runDir>/crabagent/sessions`. polvo makes the folder above it (its own, writable by the run's group) and crabagent makes `sessions` itself: it exits with code 1 at start when that folder belongs to another user than the one it runs as, which a folder polvo made would under a run user |
| `SANDCRAB_AGENT_ALLOWED_ROOTS` | the workdir and every other folder of the session (below), `:`-separated: crabagent itself refuses any other folder (`directory_not_allowed`). Left unset when a path holds a `:` |
| `SANDCRAB_AGENT_CONTEXT_WINDOW` | the model's window, when known (above) |
| `SANDCRAB_AGENT_COMPACT_AT` | the compaction target, 1 to 100, always (above) |
| `SANDCRAB_AGENT_MAX_TURNS` | from the `maxTurns` setting, 1000 when it is empty |
| `SANDCRAB_AGENT_ACP_MODE` | `ask` |
| `SANDCRAB_AGENT_PERMISSION_TIMEOUT_SECS` | 86400: an owner may answer hours later; polvo's run limits end the run first |
| `SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS` | 240: longer than polvo holds one tool call (below) |

A setting crabagent cannot work with (no base URL, no model) is refused by the profile before
the spawn; crabagent itself would exit with code 1. A missing key is its `-32000` on the session,
which reads as "no API key" here.

With `libkrun` or `docker`, after the result the base ends stdin and gives the process `CRABAGENT_SETTLE_MS` (8.5 s) to
destroy its sandbox and leave before its group is killed: crabagent is gone at the latest 8 s after
stdin ends or a signal, in every state (about 1.3 s measured). A cancel sends `session/cancel` and
SIGTERM, then SIGKILL after the run's kill grace (the engine's default is 10 s, above crabagent's
bound, so a cancel never needs the SIGKILL).

### What a kill leaves, and polvo's sweep

(`polvo`: see "Leftovers" above.) On Docker each `crab acp` starts a second process, `crab reap-on-exit`, in a session of
its own, with a cleared environment and no key. When the agent dies without cleaning up (SIGKILL),
it removes the agent's containers about a second later and exits. Measured on Linux
("Checked against"):

- polvo's process-group kill and its "is the group alive" check do not see it: it has its own
  session and group, and its output is not the agent's, so the run ends when the agent does.
- polvo's sweep of a space's run user (`POLVO_ISOLATION=users`: when the space's last run ends,
  SIGTERM to every process of the uid, then SIGKILL) does reach it, as it must. The watcher has no
  handler for SIGTERM. After a clean exit there is nothing left for it to do. After a SIGKILL of
  the agent the sweep arrives before the watcher has removed the container, and **the container
  stays**, with the session's folders mounted, until the next `crab acp` of the same user on
  the same `SANDCRAB_HOME` starts (its start sweep; 1.3 s measured), or `sandcrab doctor --fix`.
  The container's processes are not the run user's, so polvo's sweep neither sees nor stops them.
- A SIGKILL needs the process to overrun 8.5 s after the result or the kill grace after a cancel;
  with the engine's 10 s grace neither was seen. The 300 ms grace of the tests forces it.

Closing this needs one of: the watcher ignoring SIGTERM (it would finish inside the sweep's
grace), or polvo asking Sandcrab to remove a dead owner's containers after its sweep. Neither is
done here.

HOME stays the engine's. Nothing is stripped from the checkout: crabagent reads `AGENTS.md` and
`CLAUDE.md` as instructions and nothing that starts a program.

## The session

- `cwd` is the workdir. `additionalDirectories`: the extra folders, then the skills folder (below),
  then the agent's memory folder and the shared folder, then the git mirrors (`sessionDirs`). The
  sandbox sees only these, so without them the links in the checkout (`.polvo/memory/...`) and
  `git` point nowhere.
- The mirrors and the skills folder are read-only: `_meta.sandcrab.readOnlyDirectories`.
- polvo's MCP server is an `http` entry with the bearer token in a header; crabagent calls it from
  its own process, so a sandbox without network still has the app's tools.
- Instructions go as `systemPrompt` (append), the same on new, resume and load.
- Modes: `ask` for an edit run and a read run alike; `auto` is forbidden. polvo's bridge answers
  every request (`allow_once` / `reject_once`, never `allow_always`), and refuses a change in a
  read run. crabagent reports its mode after every `session/set_mode`.
- The model is set by its full id and must be echoed as sent.
- polvo's tools: crabagent offers the model each MCP tool as `mcp__<server>__<tool>` (reduced to
  letters, digits, `_` and `-`, cut and hashed when long) and asks before every call of one. The
  `tool_call` update and the request's own `toolCall` both carry `_meta.sandcrab` =
  `{ toolName, mcpServer, mcpTool }`; `mcpServer` and `mcpTool` are the names polvo gave, verbatim.
  A polvo tool is `mcpServer == "polvo"`, and `mcpTool` is its name; the model's `toolName` is
  never parsed. The bridge allows a granted polvo tool once without asking (polvo's own tool
  pipeline is its gate: grants, budget, the owner's approval), never `allow_always`.
- `SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS` is 240, a minute more than polvo holds a tool call
  (`toolCallHoldMs`, 180 s): polvo always answers first ("pending", then `wait`), so crabagent
  never times out on a call polvo is holding for the owner. polvo's MCP server listens before any
  run starts, which `session/new` needs (it connects there, within 20 s).
- Context: crabagent compacts its own conversation (capability `compaction: "self"`). A
  `usage_update` gives `context` events with the real window (`size`), and one with
  `_meta.sandcrab.compaction` is a `compacted` event first (`overflow` counts as `auto`), so the
  engine gives the run after it the memory index again and never summarises the thread itself.
- Manual compaction (`manualCompact: true`, since the Sandcrab 0.4.2 pin): the owner's `/compact`
  resumes the session with a bare `/compact` prompt, which crabagent runs without a model turn of
  its own and reports as `compaction_update` (`in_progress`, then `completed` with
  `_meta.sandcrab.{reason: "manual", tokensBefore, tokensAfter}`, or `failed` with
  `nothingToCompact` for a conversation too short to compact). The engine's summary is the fallback
  only when that run fails. Known cost, not fixed: a compact run is auxiliary, so it gets no skills
  index, and its appended system prompt differs from the chat's; the provider's prompt cache misses
  once for it (#553 review).
- How a turn ends, beyond `end_turn`, `refusal` and `cancelled`:

  | crabagent says | The owner reads |
  | --- | --- |
  | `max_turn_requests` | a failed result: "stopped this turn at its limit of model requests", or with `_meta.sandcrab.stop` the limit's own message (`budget_exceeded`) or "the model kept repeating the same calls" (`loop_detected`); never the model's half answer |
  | `-32603`, `data.kind: "context_limit"` | final, not retried: the conversation no longer fits, start a new chat |
  | `-32603`, `model_error` with `class` `credits`, `model_unavailable`, `invalid_request` | final, not retried, with the provider's message |
  | `model_error` with `class` `rate_limited` | an error that may be retried |
  | `-32000` (`class` `auth`) | "crabagent has no API key" |
  | `sandbox_unavailable`, `sandbox_lost` | "could not start" / "lost its Sandcrab sandbox", may be retried |
  | any other class (`transient`, ...) | a failed result with crabagent's message |

  The class is read from `data`, never from words in the message.
- A computer run is refused: its tools would run in crabagent's sandbox, not in the agent's
  computer. Use the `polvo` backend for one.
- Skills (#488): the profile sets `@polvo/acp`'s `skills: "index"` (its README, "Skills"). The run's skills are staged as `SKILL.md` folders in
  `<stateDir>/crabagent-skills/skills/<hash>` (`CRABAGENT_SKILLS_STATE_DIR`), beside
  `<stateDir>/crabagent`, which the run may write, never inside it. That folder is the host's
  (2750, files 0640), and it is in `additionalDirectories`, in `_meta.sandcrab.readOnlyDirectories`
  and in `SANDCRAB_AGENT_ALLOWED_ROOTS` (`crabagentSkillsRoot`). An index follows the instructions in
  the `systemPrompt` append, after a `---` line: one line saying to read a skill's `SKILL.md`
  before using it, then per skill its folder name, the path of its `SKILL.md` and its description
  on one line, cut at 300 characters (`SKILLS_INDEX_DESCRIPTION_MAX`). Bodies are not inlined. The
  same skills give the same folder and the same index, so the prompt cache holds across runs. A
  summary or untrusted run gets neither. Since Sandcrab 0.4.0 crabagent loads `.agents/skills`
  from every session folder itself, which would list each staged skill a second time, so every run
  starts with `SANDCRAB_AGENT_HOST_OWNED=skills` (`CRABAGENT_HOST_OWNED`): polvo owns skills and
  crabagent loads none, not even a checkout's own `.agents/skills`. In Sandcrab 0.4.2 that value
  turns off crabagent's skill loading and nothing else. `CRABAGENT_SKILLS` and
  `CRABAGENT_HOST_OWNED` in `src/profile.ts` are the switches to change together.

## The key

Every provider with a fixed address goes through the engine's model proxy (S-01), as Claude and
pi do: the run gets the proxy's URL and a per-run token in the key's place, and the proxy adds the
key host-side. Each upstream allows only the route crabagent's client calls (`CRABAGENT_UPSTREAMS` in `src/profile.ts`):

| Provider | The run's base URL | Route | Forwarded to, with |
| --- | --- | --- | --- |
| `anthropic` | `ANTHROPIC_BASE_URL` = the proxy | `POST /v1/messages` | `https://api.anthropic.com`, `x-api-key` |
| `openrouter` | `SANDCRAB_AGENT_BASE_URL` = the proxy + `/v1` | `POST /v1/chat/completions` | `https://openrouter.ai/api`, `Authorization: Bearer` |
| `opencode` | `SANDCRAB_AGENT_BASE_URL` = the proxy + `/v1` | `POST /v1/chat/completions` | `https://opencode.ai/inference/openai`, `Authorization: Bearer` |
| `opencode-go` | `SANDCRAB_AGENT_BASE_URL` = the proxy + `/v1` | `POST /v1/chat/completions` | `https://opencode.ai/inference/go/openai`, `Authorization: Bearer`. crab's `x-opencode-session` header passes through |
| `openai` | `SANDCRAB_AGENT_BASE_URL` = the proxy + `/v1` | `POST /v1/responses` | `https://api.openai.com`, `Authorization: Bearer` |
| `subq` | `SANDCRAB_AGENT_BASE_URL` = the proxy + `/v1` | `POST /v1/chat/completions` | `https://api.subq.ai`, `Authorization: Bearer` |

The proxy cannot carry `openai-compatible` (the address is the owner's own; the proxy forwards to
fixed upstreams only), nor a preset given another base URL than crabagent's default. Those runs
carry the key in the process's environment under the provider's variable, never in the sandbox;
their "Work without asking" follows the rule for Codex (`ownLoginAutonomy`). A routed provider's
follows Claude's (the model proxy). A routed run on an engine whose proxy is off or down falls
back to the key in the environment, as Claude and pi do.

### Where the tools run in crabagent's own process

The owner's condition for `crab acp --host-sandbox` (#291): crabagent never holds a real
provider key there. Its tools run in its own process, so a command running as the same user could
read the key from `/proc/<pid>/environ`. With any backend that is not crabagent's own sandbox
(`isOwnSandbox`: `docker` and `libkrun` are), a run is refused before the key is lent and anything
starts (`runRefusal`, the ACP base's hook; the health check is not a run, and opens no session
that runs a tool):

- an unroutable provider (`openai-compatible`, or a preset on another base URL):
  `UNROUTABLE_PROVIDER`, which names the providers to choose;
- a routed provider on a run without the proxy's grant: `NO_MODEL_PROXY`, never the key as a
  fallback. The profile cannot tell why there is no grant (no key saved, the proxy off or down, a
  failed grant), so the sentence names both fixes: the API key on the plugin page, and the proxy.

That is the `polvo` backend (`crabagentRunRefusal`, which first refuses a run with no run user).
Its `auth.env` never gives the key either, so even the health check's process holds `PROBE_KEY`.
Health says the same before its probe: with the `polvo` backend, no run user is `NO_RUN_USER` and
an unroutable provider is `UNROUTABLE_PROVIDER`, both unavailable, so the plugin page never shows
ready a setting every run would refuse.

### The boundary

crabagent's isolation is polvo's once it runs with `--host-sandbox`: its tools are no more
contained than the agent's own process. That is strongest under `POLVO_ISOLATION=sandcrab` (the
process and its tools inside the run's Sandcrab sandbox, its network only the loopback forwards to
polvo's proxies) and, under `POLVO_ISOLATION=users`, the same as every other agent CLI's (the
space's run user, file permissions, the run firewall, the egress and model proxies). With the
`docker` or `libkrun` backend the tools run in crabagent's own sandbox instead (above).

## Egress

crabagent's model clients honour `HTTPS_PROXY` (an `http://` proxy only, which polvo's egress
proxy is), which the run's env carries, with loopback in `NO_PROXY`; they follow no redirect. Its
MCP client never uses a proxy, and polvo's MCP server is on loopback. The egress proxy allows the harness's `modelHosts`:
`openrouter.ai`, `api.openai.com`, `api.anthropic.com` or `opencode.ai` by provider, or the host of
`baseUrl` when one is set. The manifest's `uses.hosts` lists the four fixed ones; an `openai-compatible` host is
the owner's own and is only in `modelHosts`.

The sandbox's own network is the template's default policy; polvo's egress proxy is not wired into
it.

## Cost

crabagent gives the cost of a run itself for two providers, and the profile reads it from
`usage_update._meta.sandcrab.runCostUsd` (`cost.amount` is the whole session's, which the engine
must not add twice) and declares `cost: "exact"`, the only kind the base's events can carry:

- `openrouter`: what OpenRouter says it billed. OpenRouter puts `usage.cost` in the last chunk of
  every streamed answer, and crabagent takes it over its own price table. polvo's model proxy
  is meant to pass the answer through unchanged; that `usage.cost` arrives through it has not been
  seen on a live run yet (below).
- `anthropic`: crabagent's list-price figure from its own table, not a bill.

crabagent sends `runCostUsd` only while every request of the session has a cost (`costKnown`);
without one the run has no cost event and the engine estimates it from the tokens below, as it
does for every other provider (`cost: "none"`). A run that never reached the model (refused before
it started) costs nothing and stores no tokens.

Where each provider's figure comes from:

| Provider | Run's cost |
| --- | --- |
| `openrouter` | what OpenRouter billed (`runCostUsd`); without it, the estimate at the list prices below |
| `anthropic` | crabagent's own list-price figure (`runCostUsd`); without it, the estimate |
| `openai`, `opencode`, `opencode-go` | the engine's estimate from the run's tokens and the model's list price |
| `openai-compatible` | the engine's estimate at the price in `modelPrices`, else $15 in / $75 out; no list price |

### Prices

The models in `src/models.ts` carry the provider's list price in USD per million tokens, read
from its public pricing page on 2026-12-08 (`CRABAGENT_PRICED_AT`, `price.pricedAt`); each list
names its page in a comment. Cache writes are at the shortest cache's price (OpenAI 30 minutes,
Anthropic 5 minutes).

| Provider | Model | Input | Cache read | Cache write | Output | Source |
| --- | --- | --- | --- | --- | --- | --- |
| `openai` | `gpt-6.2-sol` | 2.00 | 0.10 | 2.50 | 10.00 | developers.openai.com/api/docs/pricing |
| `openai` | `gpt-6-luna` | 0.10 | 0.01 | 0.125 | 0.50 | same |
| `openai` | `gpt-6.2-astra` | 8.00 | 0.40 | 10.00 | 40.00 | same |
| `opencode` | `kimi-k3` | 3.00 | 0.30 | 3.00 | 15.00 | opencode.ai/docs/zen |
| `opencode-go` | `kimi-k3.1-pro` | 2.00 | 0.20 | 2.00 | 10.00 | opencode.ai/inference/go/v1/models, read 2026-12-17 (`cost.text`). Go is a subscription with usage limits; this is its list's USD price |
| `openrouter` | `openai/gpt-5.4-nano` | 0.20 | 0.02 | (input) | 1.25 | OpenAI's pricing page |
| `openrouter` | `anthropic/claude-haiku-5.5` | 0.10 | 0.01 | 0.125 | 0.50 | platform.claude.com/docs/en/about-claude/pricing |
| `anthropic` | `claude-sonnet-5-5` | 2.00 | 0.10 | 2.50 | 10.00 | same |
| `anthropic` | `claude-opus-5-5` | 4.00 | 0.20 | 5.00 | 20.00 | same |
| `anthropic` | `claude-haiku-5-5` | 0.10 | 0.01 | 0.125 | 0.50 | same |
| `anthropic` | `claude-fable-5-2` | 8.00 | 0.20 | 10.00 | 40.00 | same |

They are the base tier. Known gaps, where the estimate comes in low: OpenAI's models cost twice
as much for input (1.5 times for output) in a request over 272K input tokens, and Haiku 5.5 five
times in a request over 100K; the estimate sees the run's tokens, not each request's size. On
OpenRouter some hosts charge less than the vendor's list price (there the estimate is high, and
OpenRouter's own figure replaces it whenever it comes).

The owner gives a price for any model in `modelPrices`: it replaces a listed price, and prices an
id typed in `models` (an OpenAI-compatible server's, a fine-tune). Its `pricedAt` is
`plugin setting`. A line that does not read as a price, or names a model not in `models`, is not
used, and health lists it.

A model with neither gets $15 in, $75 out per million tokens (the engine's `FALLBACK_PRICE`,
packages/engine), with `pricedAt` `no price known`. It carries that price itself, so the engine's
rule (`priceFor`: the most expensive model of the list) never estimates an unpriced id at a
cheaper listed neighbour's price. That stays deliberately high: a budget for a model whose price
polvo does not know stops early rather than late. A run started with no model (`model` null) is
priced at the dearest model of the list, while crabagent runs the first one.

### Tokens

crabagent answers `session/prompt` with `usage.inputTokens` (the uncached prompt tokens),
`cachedReadTokens` and `cachedWriteTokens` counted apart, and `outputTokens`. The run stores as
its input all three (`crabagentUsage`): every token the model read, with the cache reads and
writes in it passed on as `cacheReadTokens` and `cacheWriteTokens` of the `usage` event. The
engine's estimate prices those stored tokens at the model's price (Prices above), the cache reads
and writes at theirs (`cacheReadMicrousdPerMTok`, `cacheWriteMicrousdPerMTok`; the input price
where the model has none). That total comes at the end of the turn. While the
run works, each `usage_update` (one per model answer) adds that request's tokens as a `usage`
delta (`crabagentRequestUsage`):

- When the update carries `_meta.sandcrab.usage` (the request's own split), the delta is read
  from it through `crabagentUsage`, like the answer's total: its input is the uncached
  `inputTokens`, `cachedReadTokens` and `cachedWriteTokens` together, its output is
  `outputTokens`, and the cache reads and writes are priced at their own prices while the run
  works (#489).
- An older crabagent that sends no split, or a split without valid `inputTokens` and
  `outputTokens`, gives only `used`: the provider's count of the request and its answer, all of
  it counted as input. Those requests are priced at the full input price, so the cost the budget
  sees errs high until the total comes.
- A compaction's update (`_meta.sandcrab.compaction`) adds nothing: it reports the shorter
  context, and the summary's own request sent its own update.

The first delta replaces the engine's guess from the context's growth, which read the whole
context again on every tool call: crabagent runs an answer's calls in parallel, so a research run
was charged several reads per request, and reached its budget on that (#402). The answer's total
then replaces the deltas, lower or not, and the run's cost is that of the total's tokens.
`apps/api/test/crabagent-cost.test.ts` runs one prompt on OpenAI through the engine and checks
the stored cost against the list price, with and without the answer's total.

### Checked against OpenRouter

Not checked against a live run yet. The fix for #346 is tested only against the fake ACP backend;
a live OpenRouter run is still to do: its stored tokens and cost, beside OpenRouter's generation
stats for the same requests, go here once one is.

## Tests

`pnpm --filter @polvo/plugin-crabagent test`: the harness conformance suite for the default
provider (OpenRouter), for Anthropic and for OpenCode (no cost), the plugin conformance suite, the launch's exact argv and environment,
the refusals, the session's folders and allowed roots, the skills folder and its index, hardening, permissions, how a turn ends
(limits, a full context, model failures by class), compaction, cost and tokens, the model-proxy route of
each routed provider (the key absent from argv, the environment and every run file), the refusals
where the tools would share the process with a key, and that a launcher bound for harness runs
never sees the process of crabagent's own sandbox. `test/profile.test.ts` also checks that
`SANDCRAB_AGENT_MAX_TURNS` is in the launch's env only when a limit is set, and
`test/plugin.test.ts` that a saved `maxTurns` reaches it and the empty field gives 1000.
`test/host-sandbox.test.ts`: the `polvo`
backend on the run launcher, its argv, environment and per-run state root, the mirrors `ro` in the
launch spec, the key never in an environment, and the refusals (no run user, no proxy grant); a
computer run: the engine's env unchanged, crabagent from the harness root only, under the gate a
command allowed and noted without a card, and still refused on `libkrun` and `docker`.
`test/recipe.test.ts`: the install recipe against archives made in the release's layout (both
platforms' URLs and folders, an archive or a binary off its pin refused with nothing installed,
`versionMatches`).

Inside the workspace container (`pnpm test:isolation`, CI's isolation job):
`packages/engine/test/isolation/files.test.ts` (a run user cannot change its space's mirror) and
`leftovers.test.ts` (the run user's sweep ends a `setsid` program its SIGKILLed parent left).

`apps/api/test/live/crabagent-mcp.test.ts` (the engine's real tool proxy, with the engine's test
kit; in the API's tests, the only package that may list a plugin) and `test/live/real.test.ts` are skipped unless `CRABAGENT_LIVE_BIN`, `CRABAGENT_LIVE_BASE_URL` and
`CRABAGENT_LIVE_MODEL` are set (the plugin file's head lists every variable); the API's test is
also skipped when no test database answers (Postgres through `TEST_DATABASE_URL`, or SQLite with
`POLVO_TEST_DB=sqlite`). They start real
sandboxes and spend about ten model requests each.

`test/live/computer.test.ts` is skipped unless `CRABAGENT_HOST_SANDBOX_BIN` names a crabagent
binary. It spends nothing and starts no sandbox: a loopback stand-in for Anthropic's streaming
API, given as the model proxy, asks for one `bash` call that prints HOME, PATH, the broker's
variables, the egress proxy and the key's variable; the test reads the output from the next
model request.

## Checked against

The live test, 3 December 2026: crabagent of Sandcrab `c4b5364` (release build) with its static
`crabd`, Linux x86_64, the Docker backend, template `ts-dev`, provider `openai-compatible` with
`openai/gpt-5.4-nano`, the profile built from the plugin's settings and driven through
`createAcpHarness`. No run user (`runAs: null`), no MCP server, no extra folders. Three passes of
six tests; all six passed on the second and the third (in the first, with a settle time of 3 s, the
resume was killed before it left):

| Run | What was seen |
| --- | --- |
| A prompt that needs a command | hardened to `ask`, the model set and echoed; `bash` announced, asked through `RunPermissions` as `bash` with its command, allowed once; the file it wrote is in the mounted workdir; `usage` and `context` events; `end_turn`; exit 0; no container left |
| Resume of that conversation | `session/resume` from the journal in the state folder, in a new process; the model named the file; exit 0 |
| A refused request | `reject_once`; the command did not run, the call ended `ok: false`, the turn went on to a result |
| A read run | the command was refused by the bridge without asking the owner; nothing written |
| Cancel during `sleep 300` | below |

| Timing | Seen |
| --- | --- |
| From the result to the process's end (stdin ended) | 1.1 to 1.9 s in the second and third pass (eight runs). In the first pass, with a settle time of 3 s, two of four runs were still there at 3 s and were killed. So the settle time is not taken from these timings but from crabagent's own bound (gone at the latest 8 s after stdin ends) plus half a second: 8.5 s (`CRABAGENT_SETTLE_MS`) |
| Cancel, kill grace 15 s | left by itself after 1.9 and 1.8 s with code 143 (SIGTERM); no container left |
| Cancel, kill grace 3 s | once not gone at 3 s, killed |
| Cancel, kill grace 300 ms | killed each time; the container was still running right after (two passes) and gone within 3 s |

### polvo's tools

`apps/api/test/live/crabagent-mcp.test.ts`, 3 December 2026, crabagent of Sandcrab
`35e5bf7`, same host, backend and model. Real: the engine (threads, runs, the tool pipeline, the
MCP proxy with its per-run bearer token, approvals, Stop), the ACP base, the profile built from
the plugin's settings, the binary, its sandbox, the model. Not real: the two tools are test tools
(one read, one that asks the owner), the harness is registered by the engine's test kit and not
by the plugin's `enable`, the database is the engine's test database (Postgres through
`TEST_DATABASE_URL`, or SQLite with `POLVO_TEST_DB=sqlite`), and there is no run user. One pass, four tests,
all passing:

| Run | What was seen |
| --- | --- |
| A read tool | the model called `test_read` (to it, `mcp__polvo__test_read`) with the text asked for; the bridge let the request through; the pipeline ran the tool; the run succeeded with the tool's answer in its events. The session had the memory folders as session folders |
| A tool that asks the owner | `tool.started`, `approval.requested`; nothing posted until the approval; after it `approval.resolved`, `tool.finished`, and the run succeeded |
| Stop while polvo holds the call | the run ended `cancelled` / `user` 0.4 s after Stop (kill grace 300 ms in the test engine), nothing posted, no approval left pending, no container left |
| The bearer token | three runs' tokens: in no log line of the engine or of the ACP base, in no stored run event, and in none of the files left in the data folder (the session journals among them) |

### The final contract (Sandcrab `c76b16e`)

3 December 2026, same host, backend, template and model, the binary rebuilt from `c76b16e`. Both
live files again, one pass each, no regression: `test/live/real.test.ts` 6 of 6 and
`apps/api/test/live/crabagent-mcp.test.ts` 4 of 4, now with `CRABAGENT_ALLOWED_ROOTS` set
on every run and the sessions folder made by crabagent.

| What | Seen |
| --- | --- |
| From the result to the process's end | 1.2 to 1.6 s (four runs), exit 0, no container left |
| `context` events | `limitTokens` is the window crabagent works with |
| Cancel, kill grace 15 s | left by itself after 1.3 s with code 143 |
| Cancel, kill grace 300 ms | SIGKILL; the container was still there right after and gone within 3 s (the watcher) |
| Stop while polvo holds a tool call | `cancelled` / `user` after 0.4 s |
| The sessions folder under another user | a folder made by one user and handed to crabagent running as another: exit 1 at start. The folder above it made group-writable, `sessions` left to crabagent: starts, and the folder is the process's own, mode 0700 |

The watcher, with a script outside the tests (`session/new` only, no model request):

| Step | Seen |
| --- | --- |
| The agent and its watcher | the watcher is the agent's child with a session and process group of its own |
| SIGKILL to the agent's group | the group is gone at once (`kill(-pid, 0)` fails) while the watcher lives; the container is removed 1.4 s later and the watcher exits |
| SIGKILL to the group, then SIGTERM to the watcher (what the sweep of a run user sends) | the watcher dies; the container is still running 8 s later |
| The next `crabagent acp` on the same state folder | the left container is removed 1.3 s after the start |

polvo's tool list, measured from the composed server (`tools/list` of a run whose agent was granted
every tool the editor offers and may lead, every built-in plugin on): 21 tools; the largest input
schema is `spawn`'s, 1,209 bytes of JSON (crabagent's limit: 16 KiB a tool); the longest
description 582 bytes (4 KiB); names up to 16 characters (128); descriptions and schemas together
13,966 bytes (256 KiB a session).

### The `polvo` backend (`crabagent acp --host-sandbox`)

7 December 2026, the static musl `crabagent 0.2.0` of Sandcrab's
`scripts/package-crabagent-musl.sh` (the crates as on Sandcrab `main`, `532e9b1`), Linux x86_64, provider `openrouter` on default
settings, through the engine's real model proxy to a loopback fake model that asked for `bash` and
`file_write`; no provider was reached and no run user existed (the run launcher was a fake that
runs as the caller):

- health with the default settings: `ok`, `crabagent 0.2.0, signed in.`; with
  `POLVO_ISOLATION=none`: `unavailable`, `NO_RUN_USER`.
- the spawn went to the run launcher, never the host's, argv `acp --host-sandbox`, the mirror
  `ro` in the spec; the environment held `SANDCRAB_HOME=<runDir>/sandcrab-home` and the run's
  token in `OPENROUTER_API_KEY`; `/proc/<pid>/environ` held the token and not the key, though a
  key was saved in the space HOME's `.sandcrab/agent/credentials.json`.
- `bash` writing into the mirror (mode 0555): `Permission denied`; `file_write` into it:
  `path_not_allowed`; `bash` saw no key variable and an empty state root; the state root was gone
  after the run.
- a `setsid sleep` started by `bash` was still running after the run ended, as Sandcrab says:
  what the run user's sweep and the run's sandbox are for.

### The release install (Sandcrab `v0.5.1`)

17 December 2026, the pin moved to `v0.5.1`. The archive names and layout are the same as 0.5.0's.
Both archives downloaded from the release; each SHA-256 equals its `.sha256` file, its `SHA256SUMS`
line and GitHub's asset digest, and the binary digests in `src/pin.ts` were taken from the unpacked
archives. Neither Linux binary was started; the release's macOS arm64 build prints `crab 0.5.1`.

### The release install (Sandcrab `v0.5.0`)

17 December 2026, the pin moved to `v0.5.0` (#766). 0.5.0 renamed the binary to `crab`, removed the
`crabagent-*` archives and stopped reading the `CRABAGENT_*` variables; the recipe now takes
`crab-0.5.0-<triple>.tar.gz` and its `crab`, and the profile sets `SANDCRAB_AGENT_*` names only.
Both archives downloaded from the release; each SHA-256 equals its `.sha256` file, its `SHA256SUMS`
line and GitHub's asset digest, and the binary digests in `src/pin.ts` were taken from the unpacked
archives. Neither Linux binary was started and the install through `HarnessInstaller` was not
repeated; the release's macOS arm64 build prints `crab 0.5.0`. The `v0.4.2` record follows.

13 December 2026, the pin moved to `v0.4.2`, the release with sandcrab#135 (ACP compaction).
Between `v0.4.1` and `v0.4.2` only `sandcrab-agent`'s ACP layer changed (`acp/map.rs`,
`acp/server.rs`): nothing in the server API or the launcher's path. Both archives downloaded from
the release; each SHA-256 equals its `SHA256SUMS` line and GitHub's asset digest, and the binary
digests in `src/pin.ts` were taken from the unpacked archives. x86_64: `file` says static-pie.
Neither Linux binary was started and the install through `HarnessInstaller` was not repeated; the
release's macOS arm64 build prints `crabagent 0.4.2`. The `v0.4.1` record follows.

13 December 2026, the pin moved to `v0.4.1`. Both archives downloaded from the release; each
SHA-256 equals its `SHA256SUMS` line and GitHub's asset digest, and the binary digests in
`src/pin.ts` were taken from the unpacked archives. Sandcrab 0.4.0 renamed the agent to
`sandcrab-agent`; the 0.4.x releases still publish the `crabagent-*` archives with the same
layout, and the binary started as `crabagent` keeps its name in `--version` and reads the
`CRABAGENT_*` variables. x86_64: `file` says static-pie. Not run: neither binary was started on
this pin, and the install through `HarnessInstaller` was not repeated; aarch64 is checked by
digest only. What follows is the record of the `v0.3.0` pin.

7 December 2026, Linux x86_64. Both archives downloaded from the release; each SHA-256 equals the
release's `<archive>.sha256`, its `SHA256SUMS` and GitHub's asset digest (the pins in
`src/pin.ts`). x86_64: `file` says static-pie, `ldd` says statically linked, `--version` prints
`crabagent 0.3.0`. The engine's real `HarnessInstaller` with `crabagentRecipe` and that pin, the
release archive served from a loopback address: installed `0.3.0`, `current/crabagent` 0755 with
the pinned binary digest; the same archive with one byte changed failed with the checksum message
and left no `current`. That `current/crabagent` then ran the "`polvo` backend" check below with the
same results (health `crabagent 0.3.0, signed in.`; the run ended `ok`). Not checked here: the
`--version` check as the check user (no second uid on that computer: it ran as the caller). aarch64:
both digests checked through the recipe's own `fetch`; never run.

### A computer run (`polvo` backend, #345)

8 December 2026, the pinned release binary (`crabagent 0.3.0`, x86_64 musl, both digests equal to
`src/pin.ts`), Linux x86_64, `test/live/computer.test.ts`: a computer run as the engine builds one
(`asComputerRun`), the run launcher starting crabagent as the caller (no second uid there). The
`bash` call was allowed by polvo's bridge with no card, and it printed `HOME` = the run's HOME,
`PATH` = the engine's PATH unchanged (`/opt/polvo/agent/bin` first), `POLVO_BROKER_URL`,
`POLVO_BROKER_TOKEN_FILE` and `HTTPS_PROXY` as the engine set them, and no `ANTHROPIC_API_KEY`
(the model proxy's token is not in its commands' environment; a command running as the same user can still read crabagent's own environment, as with every agent CLI). Both model requests carried the token.

### The browser in a computer run (#371)

8 December 2026, the same binary, Linux x86_64 with the agent-browser shim installed in
`/opt/polvo/agent/bin` (agent-browser 0.45.0, chrome-headless-shell 158, as `deploy/agent/browser.pin`
pins), `test/live/browser.test.ts`: the loopback model asked for two `bash` calls, both allowed with
no card. The first printed `command -v agent-browser` = `/opt/polvo/agent/bin/agent-browser` and
opened a page the test served on 127.0.0.1, then returned while the browser kept running; the
second read the page's title, wrote `browser-shot.png` in the run's working directory and closed
the browser. The page was fetched by `HeadlessChrome`, the shim's socket dir was
`/tmp/ab-<uid>-<slot>` with the run's `POLVO_RUN_SLOT`, mode 0700, and the PNG was the page: over
80% of its pixels the page's colour, the heading drawn on it. With the browser engine's path
broken, the shim's refusal came back as the command's error and the test failed. Not checked: a run user (`setpriv`) and the container's
seccomp profile (the image's build checks those with its own smoke test, #303), a public page
(#374), a browser left open (#373).

## Not verified

- The `polvo` backend under a real run user and under `POLVO_ISOLATION=sandcrab`, end to end
  (#297), computer runs included: `git` and `gh` through the agent's shims and the broker were
  not run from a crabagent command. The two isolation suites above run in CI's workspace container, not on the computer
  this was written on.
- The `libkrun` backend, and macOS.
- A run with a run user (`runAs`): that it can reach Docker or start a libkrun microVM, and who
  owns the files a sandbox writes in the checkout.
- `POLVO_ISOLATION=sandcrab` end to end: the launch on the host beside polvo's own sandbox
  launcher was checked with fake launchers only.
- polvo's own tools (pages, memory, delegation) through crabagent: the live run used two test
  tools, so the model has not been seen to take their names and schemas.
- A call held past `toolCallHoldMs` (180 s) and finished through `wait`, an MCP session that
  expired mid-run, and another MCP server than polvo's.
- The git mirrors as read-only session folders (`_meta.sandcrab.readOnlyDirectories`) and extra
  folders, against the real agent: the live runs had a scratch folder and the memory folders.
- The egress proxy (`HTTPS_PROXY`) on crabagent's model traffic: the live runs went straight to a
  loopback endpoint.
- The providers `openrouter`, `openai`, `anthropic`, `opencode` and `opencode-go` against their real services,
  and the Anthropic proxy route against the real agent. The other three routes were checked with
  the real agent (`crabagent 0.2.0`, `acp --host-sandbox`) and the engine's real model proxy
  against a loopback fake upstream (2026-12-07): the fake got `POST /api/v1/chat/completions`,
  `/v1/responses` and `/inference/openai/v1/chat/completions` with the key as the bearer, and the
  process's `/proc/<pid>/environ`, stderr and session files held the run's token only. The OpenRouter ids (`openai/gpt-5.4-nano`,
  `anthropic/claude-haiku-5.5`) were checked live by crabagent's gateway probe, not through this
  plugin; the OpenAI ids are from OpenAI's pricing page, not checked against an account; `opencode` is built from docs only. `opencode-go` (2026-12-17): the macOS build of crab 0.5.0
  started with `SANDCRAB_AGENT_PROVIDER=opencode-go` and answered `initialize`; no model call.
- The cost figures (`cost` is not read for the provider that was run).
- Health against the real binary: `session/new` starts a sandbox in the background, which the
  check then ends with the process.
- The sweep of a run user against the watcher inside polvo: the finding above is from the signals
  polvo's sweep sends, sent by hand; no run had a run user. Nor was a shared `SANDCRAB_HOME` used
  by several run users tried (crabagent asks for a state root per OS user; the template pins live
  there).
- Removing a space's state folder once crabagent has made `sessions` in it (mode 0700, the run
  user's).
- The outcomes for `context_limit`, `max_turn_requests` with `_meta.sandcrab.stop`, the
  `model_error` classes and a compaction: checked against the scripted agent and crabagent's
  source, not provoked in the real one. Nor a run long enough to compact.
- A real `/compact` on crabagent 0.4.2 through polvo's ACP path: no provider key was in the
  environment when manual compaction was turned on (C-P26); the scripted agent covers the wire.
- `CRABAGENT_ALLOWED_ROOTS` refusing a folder: every live run had it set and worked; no run asked
  for a folder outside it.
- Skills against the real agent: that it lists its skills from the index, reads a `SKILL.md` in
  the read-only skills folder and follows it. Checked against the scripted agent only.
- polvo's egress proxy URL carries a user and a password; that crabagent's clients send them was
  not tried.
- Tools the measured list lacks (proposals, the `permission` tool, tools of plugins
  that need an account to list them).
