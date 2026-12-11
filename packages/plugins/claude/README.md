# @polvo/plugin-claude

The Claude Code harness: `claude -p --output-format stream-json` behind harness contract v2 (`@polvo/kernel`), or, with the `transport` setting on `acp`, the pinned Claude Code ACP adapter on `@polvo/acp` (see "ACP transport" below). Imports `@polvo/kernel`, `@polvo/acp`, `@polvo/base` and node builtins.

```ts
import { claudePlugin } from "@polvo/plugin-claude";
await kernel.load([claudePlugin, ...]);
```

Checked against `claude` 2.1.322 on macOS on 2026-11-10, with 22 short real prompts (15 for the harness, 7 for the development boundary). Recorded output is in `test/fixtures/` (scrubbed: paths, user name, credential expiry); every parser test runs on it.

Pinned to `claude` 2.1.332 (`CLAUDE_CLI_PIN`), for both transports. Re-checked on 2.1.332 on Linux on 2026-11-26 (O-1), with the exact argv `buildClaudeArgs` builds and seven short Haiku runs: every flag above is still accepted (`--permission-prompt-tool`, `--max-turns` and `--append-system-prompt-file` are hidden from `--help` and work); every stream field `src/stream.ts` reads is still there, with only new fields added (`test/fixtures/cli-2.1.332.jsonl`); the skills plugin, the HTTP MCP config with `--strict-mcp-config`, a Write in the checkout, a `Read(**/.env*)` and a `Bash(curl:*)` deny, a `Read(//etc/**)` deny on a `dontAsk` read run, and `mcp__polvo__permission` (called with `{ tool_name, input, tool_use_id }`, its deny honoured, the command never ran) all behaved as on 2.1.322; `--resume` kept the session id and the conversation, `--fork-session` got a new id, a manual `/compact` gave `compact_boundary`, `--max-turns 1` gave `error_max_turns`, `total_cost_usd` stayed cumulative across `--resume` with `model_usage_since_last_result` per process, `auth status --json` gave `loggedIn` both ways, and with no login the result was `is_error` with subtype `success`. Not re-run on 2.1.332: the macOS development sandbox (Seatbelt), `--dangerously-skip-permissions` (never run in a check), `setup-token`, `--add-dir` (listed in `--help`), and the `MCP_TOOL_TIMEOUT` hold.

## What the host passes

`HostContext.env` (the composition root fills it):

| Variable                            | Use                                                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POLVO_ISOLATION=none`              | Development: runs are the current user, with their own Claude Code login and real HOME; every shell command runs in the CLI's sandbox, and prompts go to the permission tool   |
| `HOME`, `USER`                      | That user. Read only with `POLVO_ISOLATION=none`                                                                                                                               |
| `POLVO_PERMISSION_TOOL=unavailable` | The host cannot serve `mcp__polvo__permission`: prompts are refused, also in development                                                                                       |
| `POLVO_BUILD_PATH`                  | Directories of node, npm/pnpm and git (PATH syntax). Put first on every run's PATH, deduplicated, and readable inside the sandbox. Nothing else of the host PATH reaches a run |
| `POLVO_SANDBOX_DOMAINS`             | Comma-separated hosts shell commands may reach in development when the run has network (default: the npm and GitHub registries)                                                |
| `PATH`                              | Where a bare binary name is looked up. Never given to runs                                                                                                                     |
| `POLVO_CLAUDE_BIN`                  | Default binary, overridden by the `binaryPath` setting                                                                                                                         |
| `POLVO_CLAUDE_ACP_BIN`              | The ACP adapter's entry (`…/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js`), for the `acp` transport. Unset: an `acp` run is refused                        |

Settings: `binaryPath`, `token` (secret: a `claude setup-token` token, or an `sk-ant-api…` key), `extraAllowedTools` (comma separated rules such as `Bash(make:*)`), `permissionTool` (toggle; turns the tool on outside development too), `transport` (`cli`, the default, or `acp`), `approvals` (`ask`, the default, or `auto`; used by the `acp` transport).

### Defaults by isolation mode

|                    | Development (`POLVO_ISOLATION=none`)                                    | Homelab (anything else)                            |
| ------------------ | ----------------------------------------------------------------------- | -------------------------------------------------- |
| Sign-in            | token secret, else the developer's login                                | token secret only                                  |
| HOME               | the developer's real HOME (token: the space's)                          | the space's harness HOME                           |
| Permission prompts | `mcp__polvo__permission` (off with `POLVO_PERMISSION_TOOL=unavailable`) | refused, unless the setting is on                  |
| Shell commands     | CLI sandbox (`sandbox.enabled`, `failIfUnavailable`)                    | no CLI sandbox; the host's OS user is the boundary |
| Settings file      | auto-memory off, bypass mode disabled, sandbox                          | auto-memory off, bypass mode disabled              | Action `testPrompt` sends one prompt to Haiku with no tools and no saved session. |

## Sign-in

Chosen per run, in order:

1. `req.env` already has `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`: used as is.
2. The `token` secret: added as `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY` for an API key). HOME stays the space's harness HOME.
3. `POLVO_ISOLATION=none`: `HOME`, `USER` and `LOGNAME` of the developer replace the child's. Nothing else of the host env is added. Verified: without `USER`, or with another HOME, the macOS keychain login is not found.
4. Otherwise nothing, and the CLI reports "not logged in" as a failed result.

In development the conversation store is therefore the developer's own `~/.claude/projects`.

### Signing in from the page

In the workspace container, **Log in with your Claude account** on the plugin's page fills the
`token` secret without a terminal. The API runs the pinned CLI's `claude setup-token`, shows the
link it prints, and types the code the owner pastes back; the token the CLI then prints is saved in
the `token` slot exactly like a pasted one. `src/setup-token.ts` has the parts the API uses:

- `setupTokenCommand`: `script --command 'stty cols 1000 rows 200; exec "$POLVO_SETUP_BIN" setup-token'`
  (`setup-token` is an Ink screen and needs a terminal). The env is built from nothing: a fresh
  `HOME` and `TMPDIR`, `TERM`, `DISABLE_AUTOUPDATER=1`, `DISABLE_UPDATES=1`,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, and the egress proxy as `HTTPS_PROXY`. No
  `DISPLAY` and no `BROWSER`: on Linux with no display the CLI does not try to open a browser and
  asks for the code at once.
- `createScreen` and `readSetupToken`: a small terminal screen (the CLI places words with cursor
  moves, draws later frames as diffs, and wraps the link). The link comes from the OSC 8 targets of
  the link text, and must be Claude's authorize page with a code callback on `platform.claude.com`
  or `console.anthropic.com`. The token must match `sk-ant-oat01-…` and appear once. Anything else
  fails closed with a fixed message (`SETUP_TOKEN_FAILURES`); the screen text is never logged.
- `checkSignInCode`: the pasted code must be `<code>#<state>`, base64url, with the state of the
  link this sign-in showed. Refusals never repeat what was pasted.

Fixtures (`test/fixtures/setup-token-*.ansi`) are real 2.1.325 screens up to the link, with the
PKCE challenge and state replaced by fake values, plus made-up screens for the success and refusal
parts with a fake token. Everything after the code is written from the CLI's code, not from a real
sign-in.

## Command line

```
claude -p --output-format stream-json --verbose --include-partial-messages
  (--session-id <uuid> | --resume <id>)
  --setting-sources "" --settings <runDir>/claude-settings.json --strict-mcp-config [--mcp-config <runDir>/claude-mcp.json]
  --permission-mode (acceptEdits | dontAsk)
  (--permission-prompts none | --permission-prompts host --permission-prompt-tool mcp__polvo__permission)
  --tools <built-ins> --allowedTools <rules> --disallowedTools <rules>
  --max-turns <n> [--max-budget-usd <usd>] [--model <id>]
  [--append-system-prompt-file <runDir>/claude-instructions.md] [--plugin-dir <stateDir>/claude/skills/<hash>]
```

Prompt and attachment paths go on stdin, behind the run's context (`req.context`: the time, the agent's `MEMORY.md` and the space's `INDEX.md` on a fresh conversation, a carried summary, the record) in a nonce-tagged `<polvo-context-N>` block and the message in `<owner-message-N>`; the instructions file holds `req.instructions` alone, the same bytes every run of a session. Env adds `MCP_TOOL_TIMEOUT=300000`, `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=300000`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `DISABLE_AUTOUPDATER=1`, `DISABLE_UPDATES=1`, `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, `BASH_DEFAULT_TIMEOUT_MS=600000` (`req.env` wins over these; the CLI aborts an MCP call that sends no response and no progress for the idle timeout, and a held call is silent, so `capabilities.toolCallHoldMs` is 240 000: a held call answers with its pending handle a minute before the CLI would give up on it; the background switch keeps every shell command in the foreground, since a run's processes are stopped when it ends, and the timeout gives a foreground command ten minutes, the CLI's maximum, instead of two), and `POLVO_BUILD_PATH` in front of the run's PATH.

`--settings` applies even with `--setting-sources ""`; it is the only settings layer a run sees. It always holds `autoMemoryEnabled: false`, and `permissions.disableBypassPermissionsMode: "disable"` on every run except one the engine's gate let work without asking (`RunRequest.autonomy`, see below). Verified: with both off switches, `system/init` lists no memory paths; through a logging CONNECT proxy only `api.anthropic.com` was reached (nonessential traffic on, a telemetry host was reached too).

- Work without asking (`RunRequest.autonomy`, set only by the engine's gate, workspace container design 9.3): `--dangerously-skip-permissions` replaces `--permission-mode`, `--permission-prompts`, `--permission-prompt-tool` and `--allowedTools`; `--setting-sources ""`, `--strict-mcp-config`, `--tools`, `--disallowedTools`, the limits and the model proxy stay. `autonomousRun` checks again: never for an untrusted, read or summary run, never without a run user or as uid/gid 0. `IS_SANDBOX` is removed from every run's env (it lifts the CLI's root refusal), `--restricted` is never passed with the flag, and `buildClaudeArgs` refuses a `Write(...)` deny without its `Edit(...)` twin (on 2.1.322 only `Edit` rules stop file writes). Spike: `docs/research/workspace-container-spike-s7-s8.md`.
- A computer run (`RunRequest.computer?.box`, set only by the engine's gate; agent's computer design 3, 7): the git, curl and wget denies (`DENIED_SHELL`) are dropped, `WebFetch WebSearch` are offered and allowed, and every other deny (secret files, `.claude/` writes, credentials in HOME, outside roots, `runDir`) stays. `req.env` (the engine's computer env) is passed through with its PATH unchanged: `buildPath` is not put in front, so `/opt/polvo/agent/bin` stays first. The binary is never looked up on the run's PATH (it reaches tool homes in HOME, design G4): only the host's PATH is searched, and anything not under `/opt/polvo-harness` is refused (`computerBin`). Never for an untrusted or summary run (`computerRun`). Not run against the real CLI.
- `edit`: `acceptEdits`, tools `Read Write Edit Glob Grep Bash` (+ `Skill` with skills, + `WebFetch WebSearch` with network). Allowed without asking: `Read(/<workdir>/**)` and `Edit(/<workdir>/**)` (they cover Glob, Grep and Write; never allowed bare), `Bash(npm|npx|pnpm|node|polvo-site:*)`, `Bash(git status|diff|log:*)`, every granted `mcp__polvo__*`, the `extraAllowedTools` setting. Denied: git commit/push/reset and friends, curl, wget, secret files, `.claude/` writes, credentials in HOME (`~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, `~/.docker`, `~/.kube`, `~/.claude`, `~/.claude.json`, `~/.netrc`, `~/.npmrc`, `~/Library/Keychains`) for Read, Edit and Write, reads and edits under the system roots that do not hold the workdir (`/etc`, `/var`, `/tmp`, `/private`, ...; the macOS `/private` links count as one root), everything in `runDir`.
- `read` and the summary run: `dontAsk`, tools `Read Glob Grep`, allowed `Read(/<workdir>/**)` only. A summary run gets no MCP config and no skills.
- Anything that would prompt is refused (`--permission-prompts none`), unless the `permissionTool` setting is on and the run has the proxy: then the CLI asks `mcp__polvo__permission`.

## ACP transport

`transport: acp` (design `docs/plans/acp.design.md` §9). The harness id stays `claude`; the
default stays `cli`, whose code is unchanged.

- **Which runs.** Untrusted and fork runs always go to the `cli` harness (`staysOnCli`): the
  untrusted guarantees are proven there, and `session/fork` is not used. Everything else goes to
  the adapter, computer runs included. Billing, models, the credential record and the model-proxy
  grant are the `cli` harness's.
- **Computer runs** (`computer.box`, set only by the engine's gate). The base
  checks them as `cli` does (`@polvo/acp` computer.ts, `profile.computer = { hostBins: [node] }`):
  the adapter and the CLI it drives must lie under `/opt/polvo-harness` (`computerBin`'s rule),
  node outside every folder the run can write, and the engine's env reaches the adapter unchanged
  (no `buildPath` in front of PATH, so `/opt/polvo/agent/bin` stays first; HOME, git, proxy and
  broker variables as built), else the run is refused (`retry: false`). The rules are
  `claudeRules`'s for the run, as on `cli`: no git/curl/wget denies, the web tools offered, every
  other deny kept. A gate-approved computer run (`req.autonomy`) is where `cli` passes
  `--dangerously-skip-permissions` and drops `--allowedTools`; here the mode stays `acceptEdits`,
  the allow list stays, bypass stays disabled, and the host answers every request the rules do
  not cover with `allow_once`, noted on the run. Same reach, the deny list holds on both.
- **Which transport served a run.** Each run start logs `harness run start` with `harness`,
  `transport` (`cli` or `acp`), `computer` and `autonomy`.
- **Launch.** `node <claude-agent-acp>/dist/index.js` (node: the first on `POLVO_BUILD_PATH`, then
  the host's PATH; the adapter: `POLVO_CLAUDE_ACP_BIN`). Env: the run's, then the sign-in
  (`CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_API_KEY`, or the proxy's `ANTHROPIC_BASE_URL` and run
  token), then the adapter variables the run's env does not set (`MCP_TOOL_TIMEOUT`,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`,
  `DISABLE_AUTOUPDATER`, `DISABLE_UPDATES`, `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`,
  `BASH_DEFAULT_TIMEOUT_MS`),
  `CLAUDE_CODE_EXECUTABLE=<polvo's pinned CLI>` (never the CLI the adapter bundles),
  `CLAUDE_CODE_THINKING_DISPLAY=summarized` and
  `ENABLE_CLAUDEAI_MCP_SERVERS=false` (no claude.ai account connectors, no
  `mcp-proxy.anthropic.com` egress; spike 3). `IS_SANDBOX` is
  removed. A missing adapter, CLI or node refuses the run (`retry: false`).
- **Session.** On every `session/new`, `session/resume` and `session/load`: polvo's MCP server
  (`http`, bearer header; the token is only in that JSON-RPC message), the instructions as
  `systemPrompt` append, byte-identical on resume and load (`req.instructions` is the same every
  run of a session, so the prompt cache holds; per-run `req.context` opens the prompt in a
  nonce-tagged frame instead), and
  `_meta.claudeCode.options` (`claudeAcpOptions`): `settingSources: []`,
  `allowDangerouslySkipPermissions: false`, `mcpServersDelivery: "initialize"` (else the CLI gets
  the MCP headers on argv), `strictMcpConfig: true`, `tools`/`allowedTools`/`disallowedTools` from
  `claudeRules` (exactly what `buildClaudeArgs` puts on the CLI's argv), `settings` from
  `claudeSettings` inline (bypass always disabled), `maxTurns`, `maxBudgetUsd` (the cap alone:
  the SDK counts this process only), and `plugins` with the skills folder
  (`<stateDir>/claude/skills/<hash>`, or `<runDir>/claude-plugin` when there is no state
  folder; placed before the run and kept for the next run with the same skills, see
  [Skills](#skills)). No `model`: started with
  `model: "claude-fable-5-2"`, adapter 0.112.0 listed Fable under that id only and would not take
  it back through `set_config_option` (probed 2026-11-30, no network).
- **Hardening** (by `@polvo/acp`): mode `acceptEdits` for an edit run, `default` otherwise;
  `auto` and `bypassPermissions` are fatal. The model is set once, through `set_config_option`,
  by the adapter's alias (`claude-haiku-5-5` → `haiku`: the adapter lists the current models
  under their aliases and echoes the alias), every time, so a loaded session does not keep its
  transcript's model. An echo of the alias or the full id of the model asked passes
  (`claudeSameModel`); any other model is fatal.
- **Events.** polvo's tools by `_meta.claudeCode.toolName` (`mcp__polvo__<tool>` → `origin:
  "app"`); card tool names are the CLI's (`Bash`, `Edit`), so rules made on `cli` keep matching;
  cost from `usage_update.cost` (exact; cumulative per process and from zero after a resume in a
  new one, spike 3, so with one process per run it is the run's own cost and the engine adds it
  to the prior), attachments under "Open them with the Read tool". Compaction is reported: `@polvo/acp`
  declares `session.compaction`, so the adapter sends `compaction_update`, and the `usage_update`
  right after it is the size after (`compacted.postTokens`). A compact run sends a bare `/compact`.
- **Health.** The adapter must start and speak polvo's ACP version; the sign-in is the `cli`
  check's (a token polvo holds, or the CLI's own login), run on polvo's pinned CLI. The adapter's
  `session/new` passes with no login at all (only the first prompt fails, spike 3), so it never
  decides "signed in".
- **Approvals.** `ask`: every request the allow rules do not cover is a card. `auto`: feeds the
  engine's work-without-asking gate (`Harness.approvals`); only a run the gate approved
  (`req.autonomy`) is allowed by the host, each approval noted on the run. Never a bypass flag;
  the deny rules hold in both.
- **Pins.** One CLI for both transports: `CLAUDE_CLI_PIN` 2.1.332, recipe `claude`,
  `POLVO_CLAUDE_BIN` (the `cli` transport runs it; the adapter drives it). The adapter needs
  ≥ 2.1.323 for `mcpServersDelivery`; 2.1.332 is the newest release on 2026-11-26 (`latest` on
  Anthropic's release channel and on npm) and the one spikes 2 and 3 ran the adapter on. The
  adapter is `CLAUDE_ACP_PIN`, an `NpmPin` for recipe `claude-acp`:
  `@agentclientprotocol/claude-agent-acp` 0.112.0, with its package.json and npm lockfile inline
  (`src/acp-lock.ts`), installed with `--omit=optional` (`omitOptional`: no bundled CLI, about
  80 MB). The plugin page installs both parts with one button. A server that installed the CLI
  before the move to 2.1.332 shows "Claude Code 2.1.322 is installed. This version of polvo is
  checked with 2.1.332." with **Update to 2.1.332**; until then both transports run 2.1.322.
  `CLAUDE_ACP_MIN_CLI` (2.1.323: the adapter's MCP delivery fails on older CLIs) guards `acp`: its
  check fails with "Claude Code 2.1.322 is too old for ACP. Update it on this page to 2.1.332.",
  and once a check has seen that, `acp` runs on the same CLI file are refused with the same message
  (an update swaps the file, so the next run goes through). A version the check cannot read never
  blocks; the `cli` check is unchanged. The `claude-acp-cli` folder an earlier build
  installed under `/opt/polvo-harness` has no recipe any more: nothing reads it, and it can be
  deleted by hand.

Spike 3 settled O-2 (cost per process), O-9 (`--omit=optional` runs), O-12 (connectors off) and
O-13 (`plugins` is an accepted key; the plugin folder itself is not yet run). O-1 (the `cli`
transport on 2.1.332) was closed on 2026-11-26, see "Checked against" at the top. Untrusted runs still stay on `cli` in this PR. In development the owner's keychain login is refused on `acp` (the base
lets HOME change only to a folder inside the run's folder); a token works.

Not run against the real adapter here: every test uses the kernel's scripted ACP agent
(`fake-acp.mjs`). Spike 2 ran adapter 0.112.0 with CLI 2.1.332 by hand
(`docs/research/acp-spike-2.md`).

## What a run can read on a development machine

Honestly: the boundary is two layers, and neither is a VM. The file tools (Read, Glob, Grep, Edit, Write) are allowed inside the checkout only; anywhere else under the root that holds it (in development, the rest of `/Users`) the CLI asks the permission tool, so a person sees and decides, and the credential paths above are refused outright. Every Bash command runs in the CLI's sandbox (Seatbelt on macOS): it cannot read or write the developer's HOME except the checkout, the build tools on `POLVO_BUILD_PATH` (read only), the space's own package caches (`<space harness HOME>/tool-cache`, read and write) and `~/.gitconfig`/`~/.config/git` (read only); it cannot read or write `runDir`; it can read, never write, the run's skills folder; it reaches no host unless the run has network, and then only `POLVO_SANDBOX_DOMAINS`. What a shell command **can** still read: everything outside HOME that the user can read (`/etc`, `/usr`, `/opt`, other volumes, other people's world-readable files) and everything in the temp directories, which it can also write. Inside the checkout it can read everything, `.env` files included (the Read tool cannot, the shell can). With the sandbox on, Bash calls are not routed to the permission tool (`autoAllowBashIfSandboxed`), so the sandbox costs no approvals; prompts come only from file tools outside the checkout and from other tools outside the allow list. Nothing in the owner's HOME is writable: the run's env points npm (`npm_config_cache`), pnpm (`npm_config_store_dir`, `npm_config_cache_dir`, `npm_config_state_dir`) and XDG tools (`XDG_CACHE_HOME`, `XDG_STATE_HOME`) at the space's `tool-cache`, one per space and shared by its runs. Node 26 has no corepack: `pnpm` is the one on `POLVO_BUILD_PATH` (for a standalone pnpm on macOS, `~/Library/pnpm`), readable and never writable; a repository that pins another pnpm version would make pnpm try to install it there, and the sandbox refuses the write. Verified on 2026-11-10 with the real CLI, before the move to Node 26: `polvo-site new` + `polvo-site build`, `pnpm --version` and `npx --version` worked offline; `touch ~/Library/pnpm/should-not-exist` was refused. `pnpm --version` from an agent's Bash on Node 26 is not yet verified. If the sandbox cannot start, the run fails (`failIfUnavailable`) rather than run open.

Verified on 2.1.322 with the settings this package writes: `npm run`, `pnpm --version`, `git status`, `node`, Glob, Grep, Edit and Write in the checkout worked; `cat ~/.zshrc`, `ls ~`, `cat ~/.ssh/known_hosts`, `echo > ~/file`, `cat <runDir>/file`, `echo > <runDir>/file` and `curl https://example.com` were refused by the sandbox; Read and Write of files outside the checkout went to the permission tool and followed its answer. Also found: `permissions.blockReadsOutsideWorkingDirectories` does not stop `cat` through Bash and broke `npm` inside the sandbox, so it is not used; a `Read(...)` deny rule does stop `cat` of the same path when the sandbox is on; `git init` cannot create `.git` inside the sandbox (an existing repository works).

## Memory folder

`RunRequest.memoryDir` is the agent's own memory folder (`$POLVO_DATA_DIR/memory/<space hex>/<agent>`), linked into the workdir at `.polvo/memory/<agent-slug>`. Seatbelt and the CLI's permission rules check the link's target, so when it lies outside the workdir (`memoryDirOf`) the adapter gives it the workdir's rules: `Read(/<memoryDir>/**)` and, for `edit`, `Edit(/<memoryDir>/**)` in the allow list; the folder in the sandbox's `allowRead` and `allowWrite`; its root kept out of the outside-root denies. Writes to `<memoryDir>/.git` and `<memoryDir>/.claude` are denied: the memory root's git history is the host's record. `RunRequest.knowledgeDir`, the space's shared folder (`<memory root>/_shared`, linked at `.polvo/memory/_shared`), gets exactly the same rules (`memoryDirsOf`). Only these two folders are opened, never the memory root. The CLI's own auto-memory stays off. See [docs/memory-and-sandbox.md](../../docs/memory-and-sandbox.md).

`RunRequest.extraDirs` (capability `extraDirs: true`) are the session's checkouts of the agent's extra folders, siblings of the workdir under the space's checkouts root. Each gets `--add-dir <path>` (checked on CLI 2.1.322 `--help`; the flag takes several values, so a flag always follows the last one), the workdir's rules (`Read(/<dir>/**)`, `Edit(/<dir>/**)` for `edit`), its root kept out of the outside-root denies, and in development the sandbox's `allowRead`/`allowWrite` with `<dir>/.claude` denied for writing. Never for an untrusted run (`extraDirsOf`). A real run with `--add-dir` has not been checked end to end.

## Permission prompt tool

Verified on 2.1.322 (`--permission-prompt-tool` is hidden from `--help` but works). The CLI calls the MCP tool `permission` with `{ tool_name, input, tool_use_id }` and reads the first text block of the result as JSON: `{ "behavior": "allow", "updatedInput": {...} }` or `{ "behavior": "deny", "message": "..." }`. A denied call reaches the model as a failed tool result with the message, and is listed in the result's `permission_denials`. It is asked only for calls `acceptEdits` and the allow list do not already permit: in that mode the CLI itself allows read-only commands (`ls`, `cat`, `uname`, `whoami`) and file commands in the workdir (`echo > f`, `rm f`). The tool also appears in the model's tool list.

What the engine's MCP proxy must implement for it:

- Register a tool named `permission` on the run's MCP server, so the model-facing name is `mcp__polvo__permission`. Input: `{ tool_name: string, input: object, tool_use_id: string }`; the request's `_meta["claudecode/toolUseId"]` carries the same id.
- Reply with one text content block holding JSON: `{"behavior":"allow","updatedInput":<input, possibly changed>}` or `{"behavior":"deny","message":"<shown to the model>"}`. `updatedInput` is required on allow; echo `input` when unchanged.
- Hold the call while a person decides. The CLI waits `MCP_TOOL_TIMEOUT` and, for a call that sends nothing, `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` (both 300 000 ms, set by this package; the idle check is documented for HTTP servers, not yet re-run here), and `capabilities.toolCallHoldMs` is 240 000. There is no "pending" answer: a held approval returns nothing until decided. At 240 s without a decision the proxy must answer `deny` with a message such as "No one approved this in time; ask again or try another way", so the CLI never times out first (a timeout reaches the model as a tool error and the run goes on).
- If the run ends or is stopped while a call is held, drop the pending approval; nothing is owed to the dead process.

## Stream to events

| CLI                                           | Event                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `--session-id` / `--resume` value             | `conversation`, before the first byte                                                    |
| `stream_event` `text_delta`                   | `text`, `delta: true`, `messageId` = `<api message id>:<block index>`                    |
| `assistant` text block                        | `text`, `delta: false` (closes it)                                                       |
| first `assistant` of a message id             | `turn`, and `context` = input + cache read + cache creation + output tokens of that call |
| `assistant` `tool_use` / `user` `tool_result` | `tool` start / end; `origin: app` for `mcp__polvo__*`; `ok = !is_error`; start carries `stepKind` (`src/step-kind.ts`) and a `diff` from an Edit, MultiEdit or Write input; end carries `output` from the result's text, no exit code. No `update`: the input is whole at the start |
| `system` `compact_boundary`                   | `compacted` (`trigger`, `preTokens`), then `context` with `post_tokens`                  |
| `system` `status` `compact_result: failed`    | non-fatal `error`                                                                        |
| `result`                                      | `usage` (total for this process), `cost` (exact, this process), `result`                 |

Cost: `total_cost_usd` is cumulative for the conversation across `--resume` (verified). The run's cost is the sum of `model_usage_since_last_result[*].costUSD`, which counts this process only, including a compaction's own call; without it, total minus `priorCostMicrousd`. Context limit: the model table, then `modelUsage[*].contextWindow` from the result. Messages of a subagent (`parent_tool_use_id` set) and the user-text the CLI replays (skill bodies, compaction summaries) are ignored. Tool calls left open by a crash end with `ok: false`.

## Skills

Written as a plugin in `<stateDir>/claude/skills/<hash>` (`.claude-plugin/plugin.json` named `polvo`, `skills/<slug>/SKILL.md` plus files). The model sees them as `polvo:<slug>` and loads them with the `Skill` tool. The sentinel test passed with `--setting-sources ""`: the model called `Skill` and answered with the word only the skill held. The fallback in architecture table 4.1 is not needed. The CLI's bundled skills stay listed too; the user's own `~/.claude/skills` do not.

**A skill the owner names.** On the `cli` transport, owner text that starts with one of the run's skills (`/review-pr look at #12`, as the composer offers them) is sent as `/polvo:review-pr look at #12` (`withSkillNamespace`): the name the plugin lists it under. It is a hint for the model's `Skill` tool, not a CLI slash command. The CLI runs a command only at the very start of its input, and the prompt opens with the run's context frame, with the owner's text inside the owner-message frame; the frame stays first, because it is what keeps owner text apart from context (`@polvo/kernel`, `harness/context.ts`). The name is matched at the start of the owner's typed text, after any voice calls the engine carries in front of it. Only a skill the run has, and only when the plugin is written (never untrusted or summary runs); anything else starting with `/` is sent as typed. Not yet checked on a live run: whether the model then calls `Skill` for the named skill needs a sentinel check like the one above, on 2.1.322 or 2.1.332.

Both transports place it (`placeSkillsPlugin`, files from `claudeSkillFiles`). Every folder of the plugin, not just the top one, is the host's, in the run's group (2750 in the state folder, 0750 in the runDir fallback): with users isolation the run user is only in the run's group, and a folder left with the host's group shut it out, so Claude Code dropped the whole plugin without a word (fixed 2026-11-26).

**Where it lives.** The plugin is placed in the space's state folder (`RunRequest.stateDir`), never the runDir, which stays read-denied whole because it holds the MCP token (`runDirDenies`). A skill's bundled files (`references/`, scripts) are read with the Read tool, and a deny beats any allow, so in the runDir they were unreadable (found on 0.2.1: the Work loop could not read `board.md`). The folder is `<stateDir>/claude/skills/<hash>`, the hash of every file of the plugin (`readableSkillsDirOf`, through `@polvo/acp`'s `skillsRootOf`; both transports, never for a summary or untrusted run): a run with the same skills gets the same path, a changed skill another. It gets the memory folder's rules, read only: `Read(/<dir>/**)` in the allow list, `Edit(/<dir>/**)` and `Write(/<dir>/**)` denied, its root kept out of the outside-root denies, and in development the folder in the sandbox's `allowRead` and `denyWrite`.

**Who may change it.** The ACP base's `placeSkillFiles` writes it, as it writes the skills of Codex and Antigravity: everything is the host's, in the run's group. `claude/` is 2750 when polvo makes it; on a space that used the earlier `run-skills` layout it keeps the 0750 it was given then (polvo only sets the mode of a folder it makes, and of `skills/`), and both let the run's group pass through. `skills/` is 2710, so a run passes through to the folder it was told about but cannot list the others (other agents' skills; every run of a space has the same uid). The hashed folder and every folder in it are 2750, files 0640, each made new without following a link, so no run of the space can change a skill. A new folder is written under `.new-<uuid>` and renamed into place whole. In the runDir fallback (no state folder) the plugin is the run's own copy: files the run user's, 0600, removed with the run's other files.

**Kept, then swept.** The folder is not removed when the run ends (success, crash or refused arguments): the next run with the same skills marks it used (mtime) and writes nothing. A run with skills removes the folders beside it unused for `SKILLS_KEEP_MS` (7 days), leftovers of an unfinished write included. The `claude/run-skills` folder an earlier version wrote, one folder per run, is removed by the first run with skills. Covered by unit tests only: not yet checked on a real Claude run.

How it reaches the run: the state folder is a launch folder of every run that has one (`launchSpecOf`, role `state`), so `sandcrab` mounts it (its mount root `/var/lib/polvo/harness-state`), `users` reaches it through the run's group (the root is `2750`, the host's), and `none` is the owner's own folder, opened to the shell by `allowRead`. An engine that gives no state folder (one that predates it, or one that could not make it) gets the plugin in `<runDir>/claude-plugin` as before: SKILL.md loads, bundled files stay unreadable. Not yet seen on a live Claude run: covered by unit tests only.

## Compaction

`compaction: "self"`. Manual `/compact` on a resumed session emits `status: compacting`, `status: null` with `compact_result: success`, `compact_boundary` with `trigger: manual`, `pre_tokens`, `post_tokens`, then a result with `num_turns: 0`. Automatic compaction (forced with `--autocompact 100000` on a 300k-token conversation) ran before the next request and reported `compact_result: failed`, `compact_error: too_few_groups`, because that conversation had one turn; a successful automatic compaction was not observed. It is mapped from the same `compact_boundary` with `trigger: auto`.
