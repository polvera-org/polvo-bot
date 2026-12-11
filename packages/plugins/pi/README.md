# @polvo/plugin-pi

The harness plugin for the [pi coding agent](https://github.com/earendil-works/pi)
(`@earendil-works/pi-coding-agent`, MIT), for people who already use pi. The design is issue #264:
polvo drives `pi --mode rpc` as one child process per run, gives it polvo's tools through pi's
built-in MCP client, and answers pi's tool calls through a small gate extension.

Foundations came in #294; the gate extension, the RPC driver, the `Harness` and the plugin
manifest in #299. #300 registered it in apps/api: it is off until the owner switches it on, pi is
installed from its page (recipe `pi`, the pinned npm package), and `POLVO_PI_BIN` names another
entry.

| File                        | What                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `src/pin.ts`, `src/lock.ts` | the npm recipe pin (`NpmPin` shape): pi 1.8.0 exactly, its manifest and lockfile                                 |
| `src/providers.ts`          | the v1 providers (Anthropic, OpenAI, OpenRouter): upstream, routes, proxy and key headers, env key               |
| `src/models.ts`             | the model list with prices and context windows; `modelsJsonFor`, pi's `models.json`                              |
| `src/auth.ts`               | the sign-in lender type; reading `pi auth check --json`                                                          |
| `src/files.ts`              | the run's folders and files, skills, sessions, `.pi` removal, cleanup                                            |
| `src/step-kind.ts`          | the row kind of each pi tool                                                                                     |
| `src/stream.ts`             | pi's RPC events to polvo's harness events (pure)                                                                 |
| `src/gate-extension.ts`     | `gate.mjs`, polvo's extension for pi: every call of pi's own tools goes to the host; the model credential (#367) |
| `src/permissions.ts`        | the host's answer to each gate call (`decidePiPermission`), in the ACP bridge's order                            |
| `src/rpc.ts`                | the duplex driver of one `pi --mode rpc` run; image attachments                                                  |
| `src/harness.ts`            | `createPiHarness` (contract v2): command line, env, refusals, resume and fork, probe                             |
| `src/plugin.ts`             | `piPlugin`: manifest, settings (provider, API key, approvals, binary), health                                    |
| `test/fake-pi.mjs`          | a scripted pi CLI for the tests and the kernel's conformance suites; loads the real gate                         |

On the pi settings page, choose OpenRouter to add more model IDs to the picker. The field
accepts pasted IDs, and suggestions from OpenRouter fill in its published token prices.
The other providers use pi's supplied model list.

## A run's files

Never the user's `~/.pi`. pi's agent dir is per run, and so is HOME except in a computer run,
which keeps the computer's; two runs of one space never share a `models.json` or `mcp.json`.
Sessions and skills are per space.

| Path                          | Mode                  | Owner           | What                                                                             |
| ----------------------------- | --------------------- | --------------- | -------------------------------------------------------------------------------- |
| `<runDir>/pi-user`            | 2770                  | host, run group | HOME (pi writes nothing there when given `--agent-dir`); none for a computer run |
| `<runDir>/pi-agent`           | 3770 (sticky)         | host, run group | `--agent-dir`; pi adds its own `auth.json` and `models-store.json`               |
| `pi-agent/bin`                | 2750, empty           | host, run group | pi's `getBinDir()`: first on its commands' PATH, where it looks for `fd`/`rg`    |
| `pi-agent/models.json`        | 0640                  | host, run group | with `req.modelProxy` or a lent key; a placeholder key, no secret (#313, #367)   |
| `pi-agent/mcp.json`           | 0600                  | run user        | only with `req.mcp`; holds the MCP token                                         |
| `pi-agent/system.md`          | 0640                  | host, run group | `req.instructions`, for `--append-system-prompt`                                 |
| `<runDir>/pi-ext`             | 2750                  | host, run group | the gate extension's folder                                                      |
| `pi-ext/gate.mjs`             | 0640                  | host, run group | `-e <gate.mjs>`, loaded after `builtin:mcp`                                      |
| `<runDir>/pi-key`             | 2770 (not sticky)     | host, run group | the key file's folder: the gate, as the run user, removes the file from it       |
| `pi-key/key.json`             | 0600                  | run user        | the model credential's headers; the gate reads and removes it when pi loads it   |
| `<stateDir>/pi/sessions`      | 2770                  | host, run group | `--session-dir`, kept across runs                                                |
| `<stateDir>/pi/skills/<hash>` | 2750 (`skills/` 2710) | host, run group | `--skill <dir>`, placed by `@polvo/acp`'s `placeSkillFiles`                      |

The agent dir is sticky: pi writes its own files in it, but the run user cannot remove or replace
the host's (`models.json`, `system.md`, `bin`), so a run cannot point its model traffic elsewhere.
It is made closed (0700) and opened only once `bin` and the host's files are in it.

Without a `stateDir`, sessions go to `<runDir>/pi-sessions` and skills to `<runDir>/pi-skills`,
both removed with the run (so such a run cannot be resumed). A fork reads the original from
`<stateDir>/pi/sessions` but gets `<runDir>/pi-sessions` as its `--session-dir`, so pi's copy goes
with the run however it ends, even before `get_state` names it. `cleanup()` removes only the run's
own folders. A conversation id is the session file's path relative to the sessions folder;
`resolveSessionPath` refuses `..`, absolute paths and links out of the folder. `.pi` is removed
from the workdir and every extra folder (and their parents up to the checkout root) before the
run, as the run user; one that stays refuses the run.

## Checked against pi 1.8.0

All on 2026-12-07 with the pinned package installed from `PI_LOCKFILE`, Node 26, against loopback
fakes: no provider was reached and nothing was spent.

- **Install.** `npm ci --ignore-scripts --omit=dev` from `PI_MANIFEST` and `PI_LOCKFILE`: 121
  packages, 171 MB, `node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js` present
  (`bin.pi`), `pi --version` prints `1.8.0`. `engines.node` is `>=22.19.0`.
- **`models.json`.** A built-in provider id changes that provider; `baseUrl` applies to its
  built-in models. `apiKey` takes `$NAME` or `${NAME}` from the env (`$$` and `$!` are a literal
  `$` and `!`). Unset or empty, pi stops with "No API key found" and sends nothing, so models.json
  gives it a placeholder (`PI_KEY_PLACEHOLDER`) that the gate replaces (#367, below). What pi
  sent, the key in the place shown:
  - `anthropic`, `baseUrl: <proxy>`: `POST /v1/messages?beta=true`, `x-api-key: <token>`.
  - `openai`, `baseUrl: <proxy>/v1`: `POST /v1/responses`, `authorization: Bearer <token>`.
  - `openrouter`, `baseUrl: <proxy>/v1`: `POST /v1/chat/completions`, bearer, for models on
    `openai-completions`. pi's catalog puts OpenRouter's Claude models on `anthropic-messages`
    (they posted to `/v1/v1/messages`); a provider-level `api` does not change built-in models,
    a `models` entry with `api` does. So `modelsJsonFor` declares OpenRouter's models itself,
    with `compat.thinkingFormat: "openrouter"` (pi otherwise detects it from the host name, which
    the proxy hides); requests then carry `reasoning.effort`.
- **`mcp.json`.** `{ "mcpServers": { "polvo": { "url", "headers": { "Authorization": "Bearer …" },
"exposure": "direct" } } }` in the agent dir. Header values interpolate like `apiKey`, so the
  token is escaped (`mcpJsonFor`). `--no-extensions` turns MCP off; `-e builtin:mcp` turns it back
  on. With `exposure: "direct"` the model gets `mcp__polvo__<tool>`. `pi mcp list` with
  `PI_CODING_AGENT_DIR=<agent dir>` reports `polvo: connected, 1 tool (direct, global)`.
- **`--tools`.** Unlike pi's docs, an allowlist without an `mcp__…` entry dropped the MCP tools
  too (`--tools read,grep,find,ls`); `--tools read,grep,find,ls,mcp__polvo__*` kept them.
  `--no-tools` dropped them; `--no-tools --tools mcp__polvo__*` kept only them.
- **`--skill <path>`.** Takes a folder of skill folders (all loaded), one skill folder, or one
  `SKILL.md`; not a folder that holds `.agents/skills`. It loads under `--no-skills` too. Skills
  reach the system prompt by name and description.
- **`pi auth check --provider <p> --json`.** One JSON line `{status, provider, reason?,
authType?}`, exit 0 `ready`, 1 `not_ready` (`credentials_not_configured`,
  `provider_not_found`), 2 `invalid` (`invalid_state`, e.g. a broken `models.json`). A
  `models.json` key counts as ready. `--agent-dir` works before or after `auth check`.
- **RPC.** One prompt against a streaming fake: `response(prompt)`, `agent_start`, `turn_start`,
  user `message_start/end`, assistant `message_start`, `message_update`s, `message_end`,
  `tool_execution_start/end`, tool-result `message_start/end`, `turn_end`, …, `agent_end`,
  `agent_settled`. `mapPiEvent` turned it into turn, usage, tool start/end, text deltas and text,
  usage, result. `get_state` gave the session file directly under `--session-dir`.
- **Other.** `pi -p` waits on stdin when stdin is an open pipe: close it. Without `--agent-dir`
  even `pi --help` writes `~/.pi/agent/auth.json` and `models-store.json`.

## A run

`node <pi> --mode rpc --agent-dir … --offline --no-extensions --no-skills --no-prompt-templates
--no-themes --no-approve [-e builtin:mcp] -e <gate.mjs> --session-dir … [--session|--fork <file>]
[--skill …] [--append-system-prompt <system.md>] --model <provider>/<id> --tools …`, with
`--no-context-files` and `--no-tools` on a summary, `--no-session` without a state folder. Tools:
`read,grep,find,ls` for a read run, `read,bash,edit,write,grep,find,ls` for an edit run, each
followed by `mcp__polvo__*` when polvo's tools are on (a list without it drops them). Env: the
run's own, HOME = `pi-user` (a computer run keeps the computer's), `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`, `POLVO_ALLOWED_APP_TOOLS`,
`POLVO_SESSION_CWD` and `POLVO_GATE_KEY_FILE` for the gate. No secret is ever on the command line
or in pi's env (a run that would put one there is refused): the model credential goes through the
key file (below).

The gate allows `mcp__polvo__*` by the run's grant (never `permission`) and sends every other call
to the host with `ctx.ui.confirm("polvo-gate", <call as JSON>)`; anything but a strict `true`
blocks it. The host answers (`decidePiPermission`): refused when the run is not ready, a summary,
untrusted, read-only (anything but a read tool), or the call names `.pi`, `.claude/` or the run
folder (a bash command that only reads, `readOnlyCommand` from `@polvo/acp`, and grep's
`pattern` may name `.pi` or `.claude/`, never the run folder: #365); refused too when a path of pi's own tools (not a command) lands in
one of those once resolved with the ACP bridge's resolver (`landedIn` from `@polvo/acp`: links
followed, before a `..` too, `~` against pi's HOME, which outside a computer run is in the run
folder; a relative value is a path under `path`, `file_path` or `filePath`; for `read`, every
other spelling pi 1.8.0's `read` opens when the given one is missing (`piReadVariants`, from
`resolveReadPathAsync` in its `dist/core/tools/path-utils.js`: NFD, `'` as `’`, a narrow
no-break space before `AM.`/`PM.`)), or goes through a path polvo cannot follow (#450). Limit, as
in the bridge: a command is read by its words and never followed, so a `bash` write through a
link that does not name the folder (`echo x > link/settings.json`) is still allowed. The Cursor
gap (an upper-case spelling on macOS's case-insensitive file system) is tracked in #455. Past those refusals the host answers: allowed without a card for a read inside the run's folders (workdir, extra folders,
memory, shared folder, skills) and for an edit or write inside memory or the shared folder;
allowed and noted with `req.autonomy`; else the owner is asked through `RunPermissions` (absent:
refused). Any other dialog pi opens is cancelled. Untrusted runs and an unknown permission are
refused before anything starts (`retry: false`).

The driver sends `get_state` (the session file, reported as the conversation id before any text,
except for a fork, whose copy is removed with the run), then the prompt (the run's context first,
image attachments as `images`), answers gate requests while it maps events, and on
`agent_settled` asks `get_session_stats` (bounded) for a `context` event before the one result.
Cancel writes `clear_queue` then `abort` and does not wait for abort's answer. A fatal error read
at any point, even before `get_state`'s answer, ends the run there: nothing more is reported, no
prompt is sent and gate requests are refused. polvo's tools count as failed to load only on an
error notice from pi's MCP extension (starting "MCP") or naming polvo's server as a `polvo:` line,
or on the startup warning's `polvo:` line; never on a mere mention of a path under polvo's folders.

## Checked live against pi 1.8.0 (#299)

2026-12-07, the built harness driving the pinned CLI (real RPC, real `builtin:mcp`, real
`gate.mjs`) against a loopback fake of Anthropic's streaming API and polvo's MCP endpoint; zero
spend:

- A confined `read` passed the gate without a card; the image attachment and the run's context
  reached the model; `get_session_stats` gave a `context` event.
- `bash` in ask mode: the owner's no blocked it (no file made, the tool ended failed, the run went
  on); yes ran it; with `autonomy` it ran without asking and was noted on the run.
- `mcp__polvo__wait` passed the gate by the grant alone; `tools/call` reached the MCP fake with
  the bearer token. A `write` to `.pi/x.json` was refused without asking.
- A read run's model saw `read, grep, find, ls` and polvo's tools only.
- Resume by `--session <file>` reported the same conversation id; `--fork` replayed the history,
  reported none, and its copy was gone after the run.
- Unlike the spec's guess, polvo's MCP server being down (a refused port, or a 401) arrives as
  pi's startup _warning_ `MCP servers need attention:` with a `polvo: failed: …` line, not as an
  error notice. The driver reads both; the run stopped with `retry: false` before any model call.
- Cancel during a streaming reply: no result; pi closed the model request and exited 0.
- The gate's `before_agent_start` hook replaced `<cwd>` in the system prompt with
  `POLVO_SESSION_CWD`.
- The probe's `pi auth check` was ready with a key in its variable, and said what to do without
  one.

## Computer runs (#345)

On a server with the agent's computer on (`POLVO_COMPUTER=on`), the runs of an agent that works
without asking are computer runs, and pi takes them as `@polvo/acp` takes one
(`checkComputerLaunch`, called from `prepareWith`): pi's entry must lie under the harness root
(`/opt/polvo-harness`; `..` is folded first), `node` outside every folder the run can write, and
the engine's env reaches pi unchanged (HOME, PATH with `/opt/polvo/agent/bin` first, git, egress
proxy and broker variables). Anything else is refused before the spawn, `retry: false`. The gate
is the same: with `req.autonomy` a command is allowed and noted, never asked.

A computer run needs the model proxy (`req.modelProxy`). Without it (`POLVO_MODEL_PROXY=off`, the
proxy down, or no grant) the provider key would sit in pi's env, which pi's commands get, and a
command that runs without asking, with open https, could send it off the machine. `piRefusal`
refuses such a run before the spawn, `retry: false`. A standard run without the proxy still gets
the lent key.

What made this safe to allow, read in pi 1.8.0's own code:

- **pi's bin folder.** pi puts `<agent dir>/bin` first on PATH for every `bash` command
  (`dist/utils/shell.js`, `getShellEnv`) and looks there first for `fd` and `rg` (`find`, `grep`;
  `dist/utils/tools-manager.js`, `getToolPath`). On every run, computer or not, polvo makes it
  empty, the host's, 2750, before the agent dir opens to the run's group: the run user cannot write
  in it, and the sticky agent dir keeps it from being removed or renamed (the run folder itself is
  the host's, 0710). So entry 0 of PATH is always an empty folder and the agent's shims come
  next. `migrateToolsToBin` (`dist/migrations.js`) does nothing without `<agent dir>/tools`, and
  `PI_OFFLINE=1` stops downloads. Cleanup needs no change: the run user's pass leaves `bin`, the
  host's pass removes it.
- **HOME.** A computer run gets no `pi-user` (`PiRunFiles.home` null) and keeps the computer's
  HOME, never emptied or removed. With `--agent-dir`, pi reads its config, auth, models, MCP and
  global AGENTS.md from the agent dir only (`getAgentDir`, `dist/config.js`; a folder's AGENTS.md:
  see Known, below), and `--no-skills` drops `~/.agents/skills`. `test/live/computer.test.ts` plants decoys of all of them in HOME and checks
  none is loaded or run.

pi's commands get pi's whole environment, and never the run's model credential (#367, below).

Known: outside a summary, pi reads `AGENTS.md`/`CLAUDE.md` from the workdir and from every folder
above it up to `/` (`loadProjectContextFiles`, `dist/core/resource-loader.js`), not only from the
agent dir. When the workdir lies under the computer's HOME, that includes HOME itself, which a
computer run keeps and can write: a `~/AGENTS.md` one run plants reaches the prompts of later runs.
This is the same persistence as any file a run leaves in HOME, such as `~/.gitconfig`.

A computer run can use the browser: `agent-browser` is the shim in `/opt/polvo/agent/bin`, the
first entry after pi's empty bin folder on its commands' PATH
([docs/security.md](../../../docs/security.md#the-browser)). Checked live below (#371).

### Checked live against pi 1.8.0 (#345)

2026-12-08, `POLVO_PI_LIVE_BIN=<pinned pi>/dist/bundle/cli.js pnpm --filter @polvo/plugin-pi exec
vitest run test/live/computer.test.ts`: the harness drives the pinned CLI against a loopback fake
of Anthropic's streaming API (as the model proxy) and of polvo's MCP endpoint; zero spend. A
`bash` call, allowed and noted under `autonomy` with nobody asked, printed the computer's HOME,
`PATH=<runDir>/pi-agent/bin:<the engine's PATH>`, the broker and proxy variables, the agent's shim
`git` ahead of the system's, and an empty 2750 bin folder. Decoys in HOME
(`~/.pi/agent/{settings,models,auth,mcp}.json`, `AGENTS.md`, `extensions/decoy.js`,
`~/.agents/skills/decoy/SKILL.md`) were not loaded and did not run. With `--agent-dir`,
`--no-extensions` and `--no-skills` taken out of pi's command line, the same test saw the decoy
models.json take the model traffic and the decoy extension and MCP server run. The run user was
the test's own (no `setpriv`), so the bin folder's owner was that user too.

### The browser in a computer run, checked live (#371)

2026-12-08, the same pinned pi, Linux x86_64 with the agent-browser shim installed in
`/opt/polvo/agent/bin` (agent-browser 0.45.0, chrome-headless-shell 158, as
`deploy/agent/browser.pin` pins): `POLVO_PI_LIVE_BIN=<pinned pi>/dist/bundle/cli.js pnpm --filter
@polvo/plugin-pi exec vitest run test/live/browser.test.ts`. The loopback model asked for two
`bash` calls, both allowed and noted with nobody asked. The first printed `command -v
agent-browser` = `/opt/polvo/agent/bin/agent-browser` and opened a page the test served on
127.0.0.1, then returned while the browser kept running; the second read the page's title, wrote
`browser-shot.png` in the run's working directory and closed the browser. The page was fetched by
`HeadlessChrome`, the shim's socket dir was `/tmp/ab-<uid>-<slot>` with the run's
`POLVO_RUN_SLOT`, mode 0700, and the PNG was the page: over 80% of its pixels the page's colour,
the heading drawn on it. With `/opt/polvo/agent/bin` taken out of the run's PATH the command found
another `agent-browser` and the test failed. Not checked: a run user (`setpriv`) and the
container's seccomp profile (the image's build checks those with its own smoke test, #303), a
public page (#374), a browser left open (#373).

## The model credential (#367)

An agent may use a key, never read it. pi's `bash` hands every command pi's `process.env`
(`getShellEnv`, `dist/utils/shell.js`), and a command running as pi's user can also read the env pi
was started with from `/proc/<pi's pid>/environ`, which `delete process.env.X` does not change
(checked). So the credential (the model proxy's per-run token, else the lent key) never enters pi's
env:

- the host writes the headers that carry it (`keyHeadersOf`: `x-api-key` for Anthropic, a bearer
  for OpenAI, both for OpenRouter, whose Claude models pi's catalog puts on `anthropic-messages`)
  to `<runDir>/pi-key/key.json`, the run user's, 0600, and names the file in `POLVO_GATE_KEY_FILE`;
- `gate.mjs`, when pi loads it (before any command can run), reads the file, removes it, drops
  `POLVO_GATE_KEY_FILE` and every model credential variable (`GATE_DROPPED_ENV`:
  `POLVO_MODEL_PROXY_TOKEN`, `ANTHROPIC_API_KEY`; `GATE_PROXIED_ENV`: `OPENAI_API_KEY`,
  `OPENROUTER_API_KEY` unless they hold a credential proxy token, below) from pi's env, and sets
  the headers on every model request (`before_provider_headers`, which pi 1.8.0 runs for each
  request of the session's stream function, compaction's included) over models.json's placeholder
  key;
- anything wrong (no file, not JSON, a file that cannot be removed) fails closed: the request goes
  out with the placeholder and the proxy or the provider refuses it.

`process.getBuiltinModule("node:fs")` (Node 22.3+, pi needs 22.19) keeps the gate free of imports.
Checked on pi 1.8.0 against loopback fakes (2026-12-08): a header the gate sets replaces the one
the provider's client derives from the placeholder for `anthropic-messages` (`x-api-key`),
`openai-responses` and `openai-completions` (`authorization`).

Left: the window between the host writing the key file and pi loading the gate, when another
process of the same run user could read it; pi's own memory, which a process of the same user can
read only if the kernel lets it attach to pi (`ptrace`; Yama's default stops a command attaching to
its ancestor); a variable the engine's env itself carries, which stays in `/proc/<pid>/environ`
(the gate drops it from the commands' env). The health check's `pi auth check` still takes the key
in its variable: it runs no command.

### Checked live (#367)

2026-12-08, `POLVO_PI_LIVE_BIN=<pinned pi>/dist/bundle/cli.js pnpm --filter @polvo/plugin-pi exec
vitest run test/live/credential.test.ts`: a computer run through a loopback stand-in of the model
proxy (Anthropic's streaming API); zero spend. One `bash` call printed every credential variable and
`POLVO_GATE_KEY_FILE` unset, and counted the token's prefix in its own env, in pi's
`/proc/<pid>/environ` (its parent, named `pi`) and in every readable `/proc/*/environ`: 0, 0 and 0.
Both model requests carried the token as `x-api-key`, and the key file was gone before the first.
The same test on the code before #367: the command printed the token, and found it in its env, in
pi's environ and in five processes' environ.

## Keys granted to the agent (#417)

A key granted to the agent reaches a pi run like any harness's (docs/security.md, "The credential
proxy"): the engine sets `OPENROUTER_BASE_URL`, `OPENROUTER_API_BASE` and `OPENROUTER_API_KEY` (or
the `OPENAI_` three) to a base URL on its loopback proxy and a per-run `polvo-cred-<64 hex>` token,
and the prompt gets one line per key. The gate keeps `OPENROUTER_API_KEY` and `OPENAI_API_KEY` only
when the value is exactly such a token (`isCredentialProxyToken` in `@polvo/base`), and drops any
other value; the base URLs are no secret and stay. So pi's `reservedEnv` is `GATE_DROPPED_ENV` only.

pi's own credential is never in those variables: it is the model proxy's `polvo-run-` token or a
provider key, and comes through the key file. Nor does pi send a token it finds there on its own
requests: models.json names pi's key (the placeholder the gate replaces), and, read from pi 1.8.0's
source, pi passes the model's `baseUrl` to its OpenAI client itself, so `OPENAI_BASE_URL` should not
move pi's own calls. The third test of `test/live/credential.test.ts` checks that on pi's OpenAI
provider through the model proxy: `OPENAI_BASE_URL` and `OPENAI_API_BASE` point at a loopback port
nothing listens on and `OPENAI_API_KEY` holds a `polvo-cred-` token; both of pi's requests must
reach a stand-in of OpenAI's streaming Responses API at `/v1/responses` with pi's own token as the
bearer, and the command must print the three `OPENAI_*` values. That test has not run yet (below).

Checked live, 2026-12-09, the second test of `test/live/credential.test.ts` (same command and stand-in
as #367, zero spend): with the three `OPENROUTER_*` variables and an `OPENAI_API_KEY` that is no
token in the engine's env, the command printed the three as set and `OPENAI_API_KEY` unset, and
found pi's token nowhere (0, 0, 0). With the gate dropping both key variables as before #417, that
test fails. `apps/api/test/pi-granted-keys.test.ts` runs the engine with this harness on the
scripted pi: both providers' variables reach the commands and the prompt names both keys.

## Not checked yet

A real provider (owner-gated paid run, #301), pi's real idle timeout for a held MCP call, OAuth
sign-ins (off in v1), Sandcrab mounts, and a run as its own run user (the live checks above ran
as the host's user, without isolation; the modes are unit-tested).

The OpenAI-provider case of `test/live/credential.test.ts` (#417): written, not yet run against the
pinned pi, so whether `OPENAI_BASE_URL` leaves pi's own calls alone is still only read from pi's
source. A run without the model proxy is not covered by it either: there models.json gives the
OpenAI provider no `baseUrl` (`directModelsJsonFor`), so pi's built-in catalog URL decides where
its requests go; the source reading says that URL is passed to the client the same way, but no test
sends pi's requests anywhere but a stand-in.
