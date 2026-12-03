# @polvo/plugin-crabagent

The crabagent harness: Sandcrab's own coding agent, one native binary started as
`crabagent --template <template> acp` and driven over ACP v1 by the base (`@polvo/acp`). The
plugin is a profile (`src/profile.ts`), its settings (`src/plugin.ts`) and model lists
(`src/models.ts`). Off until the owner switches it on.

The unit tests run the kernel's scripted agent (`fake-acp.mjs`) in the binary's place. One live
test drives the real binary ("Checked against", below). The contract was read from crabagent's own
documentation and source (`docs/crabagent.md`, "ACP mode", and `crates/sandcrab-agent/src/acp/` of
the Sandcrab repository); "Not verified" at the end lists what is still open.

## What is different about it

Every other harness runs the run's work in its own process, so polvo isolates that process.
crabagent's process runs none of it: for each session it creates a Sandcrab sandbox, mounts the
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

`SANDCRAB_BACKEND` comes from the plugin's `backend` setting and has no default. Unset, every run
is refused before anything starts and health says to choose one; polvo never picks.

| Backend | What the run user needs | When |
| --- | --- | --- |
| `libkrun` | nothing but the libkrun install: each sandbox is a microVM that user starts itself, no daemon | preferred |
| `docker` | the Docker socket, which is as good as root on the host | only on a computer one person owns |

crabagent embeds the Sandcrab SDK; it does not go through `sandcrab server`. Going through the
server's socket (so the run user needs only that socket) needs work in Sandcrab first: an ACP host
that opens sandboxes through the server API, the run uid allowed on the socket and in
`allow_sandbox_uids`, and the session's folders inside the server's mount roots.

The template (`template`, default `ts-dev`) needs two things on the host:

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

| Key | What |
| --- | --- |
| `provider` | `opencode` (default), `openrouter`, `openai-compatible`, `openai` (OpenAI's API over Responses, an API key), `anthropic`. Never `codex`: crabagent refuses it in ACP mode |
| `apiKey` | secret: the provider's key |
| `models` | model ids, comma-separated, the default first. Empty: a short list per provider (`src/models.ts`) |
| `baseUrl` | required for `openai-compatible`; another address for the presets; ignored for `anthropic` |
| `backend` | `libkrun` or `docker`. No default |
| `template` | Sandcrab template, default `ts-dev` |
| `templatesDir` | `--templates-dir`, absolute |
| `sandcrabHome` | `SANDCRAB_HOME`, absolute |
| `crabdPath` | `SANDCRAB_CRABD`, absolute |
| `binaryPath` | the binary, absolute. Empty: `POLVO_CRABAGENT_BIN` |
| `approvals`, `billing` | as every ACP harness |

There is no install recipe yet: put the binary on the host and name it with `POLVO_CRABAGENT_BIN`
or `binaryPath`.

## The launch

argv is `<binary> --template <template> [--templates-dir <dir>] acp`. Everything else is environment, on top of the run's
own (`req.env`); the base refuses a run with a secret on argv.

| Variable | Value |
| --- | --- |
| `CRABAGENT_PROVIDER` | the provider |
| `CRABAGENT_BASE_URL` | the base URL, when set and the provider is not `anthropic` |
| `CRABAGENT_MODEL` | the run's model, else the first of the list. Absent for `anthropic` with neither (crabagent's own default); any other provider with neither is refused |
| the key | `OPENCODE_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY` (`openai-compatible` and `openai`) or `ANTHROPIC_API_KEY`, by provider (crabagent's defaults; `CRABAGENT_API_KEY_ENV` is not set) |
| `SANDCRAB_BACKEND` | the backend |
| `SANDCRAB_HOME`, `SANDCRAB_CRABD` | from the settings, when set |
| `CRABAGENT_SESSIONS_DIR` | `<stateDir>/crabagent/sessions`, kept so a later run can resume; without a state folder, a folder in the run's folder |
| `CRABAGENT_ACP_MODE` | `ask` |
| `CRABAGENT_PERMISSION_TIMEOUT_SECS` | 86400: an owner may answer hours later; polvo's run limits end the run first |
| `CRABAGENT_MCP_CALL_TIMEOUT_SECS` | 240: longer than polvo holds one tool call (below) |

A setting crabagent cannot work with (no base URL, no model) is refused by the profile before
the spawn; crabagent itself would exit with code 1. A missing key is its `-32000` on the session,
which reads as "no API key" here.

After the result the base ends stdin and gives the process `CRABAGENT_SETTLE_MS` (5 s) to destroy
its sandbox and leave before its group is killed. A cancel sends `session/cancel` and SIGTERM, then
SIGKILL after the run's kill grace (the engine's default is 10 s).

HOME stays the engine's. Nothing is stripped from the checkout: crabagent reads `AGENTS.md` and
`CLAUDE.md` as instructions and nothing that starts a program.

## The session

- `cwd` is the workdir. `additionalDirectories`: the extra folders, then the agent's memory folder
  and the shared folder, then the git mirrors (`sessionDirs`). The sandbox sees only these, so
  without them the links in the checkout (`.polvo/memory/...`) and `git` point nowhere.
- The mirrors are read-only: `_meta.sandcrab.readOnlyDirectories`.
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
- `CRABAGENT_MCP_CALL_TIMEOUT_SECS` is 240, a minute more than polvo holds a tool call
  (`toolCallHoldMs`, 180 s): polvo always answers first ("pending", then `wait`), so crabagent
  never times out on a call polvo is holding for the owner. polvo's MCP server listens before any
  run starts, which `session/new` needs (it connects there, within 20 s).
- A computer run is refused: its tools would run in crabagent's sandbox, not in the agent's
  computer.
- The agent's skills are not delivered: crabagent has no skill loader.

## The key

| Provider | Where the key is |
| --- | --- |
| `anthropic` | host-side. The profile has `proxyEnv` and `upstreamAuth`: the run gets the model proxy's URL as `ANTHROPIC_BASE_URL` and the per-run token as `ANTHROPIC_API_KEY`, and the proxy adds `x-api-key` for `POST /v1/messages` |
| any other | in the process's environment, under the provider's variable. The process is the run user's, so code that runs as that user outside the sandbox could read it; crabagent runs none. Never in the sandbox |

The model proxy routes Anthropic's `/v1/messages` only. A proxy route for the OpenAI-compatible
providers would need: an upstream with `Authorization: Bearer <key>` and the route
`POST /v1/chat/completions` under the provider's base path (`/inference/openai/v1` for OpenCode,
`/api/v1` for OpenRouter), streaming (SSE) passed through, and the run's token accepted as a
bearer; the profile would then point `CRABAGENT_BASE_URL` at the proxy and put the token in the
provider's variable.

Without a proxy route a run's "Work without asking" follows the rule for Codex
(`ownLoginAutonomy`); with `anthropic` it follows Claude's (the model proxy).

## Egress

crabagent's HTTP clients (reqwest, no `no_proxy()`) honour `HTTPS_PROXY`, which the run's env
carries, with loopback in `NO_PROXY`. The egress proxy allows the harness's `modelHosts`:
`opencode.ai`, `openrouter.ai`, `api.openai.com` or `api.anthropic.com` by provider, or the host of
`baseUrl` when one is set. The manifest's `uses.hosts` lists the four fixed ones; an `openai-compatible` host is
the owner's own and is only in `modelHosts`.

The sandbox's own network is the template's default policy; polvo's egress proxy is not wired into
it.

## Cost

With `anthropic` crabagent prices the model from its own table: the profile reads the run's cost
from `usage_update._meta.sandcrab.runCostUsd` (`cost.amount` is the whole session's, which the
engine must not add twice) and declares `cost: "exact"`, the only kind the base's events can carry;
it is crabagent's list-price figure, not a bill. For any other provider the profile declares
`cost: "none"` and the engine estimates. crabagent does price some of their models
(`openai/gpt-5.4-nano` came with a cost in a live run) and not others, and a harness that declares
a cost and then reports none for an unpriced model would count as free; so the figure is not read
for them yet.

## Tests

`pnpm --filter @polvo/plugin-crabagent test`: the harness conformance suite for the default
provider and for Anthropic, the plugin conformance suite, the launch's exact argv and environment,
the refusals, the session's folders, hardening, permissions, cost, the model-proxy route, and that
a launcher bound for harness runs never sees the process.

`packages/engine/test/live/crabagent-mcp.test.ts` (in the engine's tests, where the real tool
proxy is) and `test/live/real.test.ts` are skipped unless `CRABAGENT_LIVE_BIN`, `CRABAGENT_LIVE_BASE_URL` and
`CRABAGENT_LIVE_MODEL` are set (the plugin file's head lists every variable). They start real
sandboxes and spend about ten model requests each.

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
| From the result to the process's end (stdin ended) | 1.1 to 1.9 s in the second and third pass (eight runs). In the first pass, with a settle time of 3 s, two of four runs were still there at 3 s and were killed; hence 5 s |
| Cancel, kill grace 15 s | left by itself after 1.9 and 1.8 s with code 143 (SIGTERM); no container left |
| Cancel, kill grace 3 s | once not gone at 3 s, killed |
| Cancel, kill grace 300 ms | killed each time; the container was still running right after (two passes) and gone within 3 s |

### polvo's tools

`packages/engine/test/live/crabagent-mcp.test.ts`, 3 December 2026, crabagent of Sandcrab
`35e5bf7`, same host, backend and model. Real: the engine (threads, runs, the tool pipeline, the
MCP proxy with its per-run bearer token, approvals, Stop), the ACP base, the profile built from
the plugin's settings, the binary, its sandbox, the model. Not real: the two tools are test tools
(one read, one that asks the owner), the harness is registered by the engine's test kit and not
by the plugin's `enable`, the database is SQLite, and there is no run user. One pass, four tests,
all passing:

| Run | What was seen |
| --- | --- |
| A read tool | the model called `test_read` (to it, `mcp__polvo__test_read`) with the text asked for; the bridge let the request through; the pipeline ran the tool; the run succeeded with the tool's answer in its events. The session had the memory folders as session folders |
| A tool that asks the owner | `tool.started`, `approval.requested`; nothing posted until the approval; after it `approval.resolved`, `tool.finished`, and the run succeeded |
| Stop while polvo holds the call | the run ended `cancelled` / `user` 0.4 s after Stop (kill grace 300 ms in the test engine), nothing posted, no approval left pending, no container left |
| The bearer token | three runs' tokens: in no log line of the engine or of the ACP base, in no stored run event, and in none of the files left in the data folder (the session journals among them) |

## Not verified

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
- The providers `opencode`, `openrouter`, `openai` and `anthropic`, and the model proxy route for
  Anthropic, against the real agent. The model ids listed for OpenCode and OpenRouter are examples
  from crabagent's documentation.
- The cost figures (`cost` is not read for the provider that was run).
- Health against the real binary: `session/new` starts a sandbox in the background, which the
  check then ends with the process.
- What a SIGKILL leaves on Docker beyond the two cancels above: crabagent's next start sweeps the
  containers of dead owners with the same uid and `SANDCRAB_HOME`.
