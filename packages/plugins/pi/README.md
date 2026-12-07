# @polvo/plugin-pi

The harness plugin for the [pi coding agent](https://github.com/earendil-works/pi)
(`@earendil-works/pi-coding-agent`, MIT), for people who already use pi. The design is issue #264:
polvo drives `pi --mode rpc` as one child process per run, gives it polvo's tools through pi's
built-in MCP client, and answers pi's tool calls through a small gate extension.

This package holds the foundations (#294). The gate extension, the RPC driver, the `Harness` and
the plugin manifest come next (#299); registering the plugin in the app comes after (#300). It is
not registered anywhere yet.

| File                        | What                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `src/pin.ts`, `src/lock.ts` | the npm recipe pin (`NpmPin` shape): pi 1.8.0 exactly, its manifest and lockfile           |
| `src/providers.ts`          | the v1 providers (Anthropic, OpenAI, OpenRouter): upstream, routes, proxy headers, env key |
| `src/models.ts`             | the model list with prices and context windows; `modelsJsonFor`, pi's `models.json`        |
| `src/auth.ts`               | the sign-in lender type; reading `pi auth check --json`                                    |
| `src/files.ts`              | the run's folders and files, skills, sessions, `.pi` removal, cleanup                      |
| `src/step-kind.ts`          | the row kind of each pi tool                                                               |
| `src/stream.ts`             | pi's RPC events to polvo's harness events (pure)                                           |

## A run's files

Never the user's `~/.pi`. HOME and pi's agent dir are per run, so two runs of one space never
share a `models.json` or `mcp.json`; sessions and skills are per space.

| Path                          | Mode                  | Owner           | What                                                               |
| ----------------------------- | --------------------- | --------------- | ------------------------------------------------------------------ |
| `<runDir>/pi-user`            | 2770                  | host, run group | HOME (pi writes nothing there when given `--agent-dir`)            |
| `<runDir>/pi-agent`           | 2770                  | host, run group | `--agent-dir`; pi adds its own `auth.json` and `models-store.json` |
| `pi-agent/models.json`        | 0600                  | run user        | only with `req.modelProxy`                                         |
| `pi-agent/mcp.json`           | 0600                  | run user        | only with `req.mcp`; holds the MCP token                           |
| `pi-agent/system.md`          | 0640                  | host, run group | `req.instructions`, for `--append-system-prompt`                   |
| `<runDir>/pi-ext`             | 2750                  | host, run group | the gate extension's folder (#299 writes `gate.mjs` there)         |
| `<stateDir>/pi/sessions`      | 2770                  | host, run group | `--session-dir`, kept across runs                                  |
| `<stateDir>/pi/skills/<hash>` | 2750 (`skills/` 2710) | host, run group | `--skill <dir>`, placed by `@polvo/acp`'s `placeSkillFiles`        |

Without a `stateDir`, sessions go to `<runDir>/pi-sessions` and skills to `<runDir>/pi-skills`,
both removed with the run (so such a run cannot be resumed). `cleanup()` removes only the run's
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
  `$` and `!`). Unset or empty, pi stops with "No API key found" and sends nothing, so the
  proxy token must be in the child env. What pi sent:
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

## Not checked yet

A real provider (owner-gated paid run, #301), pi's real idle timeout for a held MCP call, OAuth
sign-ins (off in v1), Sandcrab mounts.
