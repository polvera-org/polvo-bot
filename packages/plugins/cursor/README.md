# @polvo/plugin-cursor

The Cursor harness: `cursor-agent -p --output-format stream-json` behind harness contract v2 (`@polvo/kernel`). Imports `@polvo/kernel`, `@polvo/base` and node builtins only.

```ts
import { cursorPlugin } from "@polvo/plugin-cursor";
await kernel.load([claudePlugin, cursorPlugin, ...]);
```

## Verified against cursor-agent 2025.09.12-4852336

**No prompt has been run.** The CLI on the development Mac (macOS, 2026-11-10) is not signed in, and its updater fails. Per the direction file, real-CLI work stopped there: no login was attempted and no credential file was read. Every capability that only a run could prove is therefore **off**. The plugin is built from three sources, kept apart below.

### 1. Run on this machine

All in a temporary directory outside any repository.

| Command                                                                                                              | Result                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cursor-agent --version`                                                                                             | `2025.09.12-4852336`                                                                                                                                                                                                                                                                                                                |
| `cursor-agent update` (twice: inside the tool sandbox, then outside it, five-minute limit each)                      | Prints `Checking for updates...`, exits 0 (sandboxed) and 1 (unsandboxed). Version unchanged. Nothing else printed                                                                                                                                                                                                                  |
| `cursor-agent status`                                                                                                | `Starting login process...` then `Not logged in`, exit 0. No browser opened. Same outside the sandbox                                                                                                                                                                                                                               |
| `cursor-agent --help`, `mcp --help`, `mcp list/login --help`, `create-chat`, `ls`, `resume`, `agent`, `login --help` | Flags: `-p`, `--output-format text\|json\|stream-json` (default stream-json), `--resume [chatId]`, `--model`, `-f/--force`, `--api-key`. Commands: `create-chat`, `mcp login\|list\|list-tools\|disable`, `status`, `update`. **No** `--stream-partial-output`, `--approve-mcps`, `--list-models`, `--mode`, `--trust`, `--sandbox` |

The recorded status text is `test/fixtures/probe-signed-out.txt`.

### 2. Read from the installed bundle (code, not behaviour)

`~/.local/share/cursor-agent/versions/2025.09.12-4852336/*.js` is plain JavaScript. Reading program code is not reading credentials; no file under `~/.cursor` or any auth file was opened. Each fact below is from the code and has not been seen in a run.

- **Prompt on stdin.** In print mode a non-TTY stdin is read to the end and, when not empty, replaces the prompt arguments (`runChat`). Without a prompt: `No prompt provided for print mode`, exit 1.
- **Stream writer** (`hU`, chat-\*.js): `system/init` (`session_id`, `model` display name, `apiKeySource` env\|flag\|login, `permissionMode: default`), `user` echoing the prompt, **one `assistant` line per text delta** (no `timestamp_ms`), `tool_call` `started`/`completed` with the tool call's protobuf JSON, and on success one `result` (`subtype: success`, `is_error: false`, `result` = all text joined, `duration_ms`, `duration_api_ms`, `session_id`, optional `request_id`). Thinking deltas are dropped. **No usage, no cost.** On an error: message on stderr, exit 1, no result line. SIGINT: `Operation cancelled`, exit 130; SIGTERM: exit 143.
- **Tool results** are a oneof: `success`, `failure` (shell: non-zero exit), `timeout`, `spawnError`, `rejected` (refused by permissions).
- **Session id.** A new chat gets a random UUID; `--resume <id>` loads `<config dir>/chats/<md5 of cwd>/<id>/store.db` and reports that id. The print-mode path supports it.
- **Config dir.** `CURSOR_CONFIG_DIR`, else `$XDG_CONFIG_HOME/cursor`, else `~/.cursor`. It holds `cli-config.json`, the global `mcp.json` and the chats. `CURSOR_DATA_DIR` (default `~/.cursor`) holds per-project state (`projects/<slug>`, MCP approvals). The CLI creates or repairs `cli-config.json` on start. Schema: `version`, `editor.vimMode`, `permissions {allow, deny}`, optional `channel` (`static|prod|lab`; `static` skips the background update check), `model`, `hasChangedDefaultModel`.
- **Sign-in** lives under HOME, not the config dir: `~/.<name>/auth.json` or the login keychain. `status` reads the stored tokens and prints `Logged in`, `Not logged in` or `Partially authenticated`; it prints no account details. **An API key is exchanged for tokens that are written to that same store**, replacing a browser login. A signed-out print run first tries the interactive browser login (an Ink screen waiting on a key press) and otherwise exits with `Authentication required to use Cursor Agent. Please run 'cursor-agent login' to authenticate.`
- **Permissions in print mode.** Without `--force` every "needs approval" is answered no; nothing can prompt. Rules are merged from the config dir's `cli-config.json`, every `.cursor/cli.json` from the repository root down to the cwd, `<repo>/.claude/settings.json` and `~/.claude/settings.json` (`Bash(...)` counts as `Shell(...)`); deny wins. Reads are never blocked unless a `Read(...)` deny matches. A write inside the cwd is allowed unless it touches a dot path (other than `.cursor`, `.vscode`) or `cli.json`, `cli-config.json`, `mcp-approvals.json`; outside the cwd it needs approval (refused); an explicit `Write(...)` allow overrides all of that. Shell: every simple command of a line must match a `Shell(...)` allow; redirects or an unparseable line need approval (refused). `Shell(cmd)` matches the first word, `Shell(cmd:args)` globs the arguments, `*` is the only wildcard.
- **MCP.** Servers come from `<cwd>/.cursor/mcp.json` and `<config dir>/mcp.json`. Every MCP call needs approval unless `--force`: no allow rule applies to MCP in this version. **So without `--force`, MCP tools cannot run at all.**
- **Rules** load from `.cursor/rules` and `CLAUDE.md` in the cwd and every parent directory.
- **Hosts:** `api2.cursor.sh` (agent) and `repo42.cursor.sh` (repository indexing).

### 3. Cursor's public docs (newer CLIs, binary named `agent`)

`--stream-partial-output` (delta lines with `timestamp_ms`; flushes with `model_call_id` before a tool call, and without either at the end, both repeating text), one `assistant` line per complete message otherwise, `--approve-mcps`, `--list-models`/`models`, `--mode plan|ask`, `--trust`, `--sandbox`, `Mcp(server:tool)` and `WebFetch(...)` permission rules, `approvalMode`, `sandbox.readBoundary`, `status --format json`. None of this exists in the local binary. The mapper accepts both stream shapes; the partial-output path is behind a feature switch.

## Capabilities

| Flag             | Value     | Why                                                                                                                                                                                                                    |
| ---------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resume`         | **false** by default; per space | `--resume <id>` exists and the code supports it in print mode. Resume was seen working on the homelab with 2026.11.10 in users mode; none has been seen in development. On only when the owner's "Continue chats" setting is on **and** the last "Check continue" passed **on the CLI version installed now** (`effectiveResume`, `src/resume-check.ts`). Read live, so a passing check turns it on and a health check that reads another version turns it off, without re-enabling. Off: `resume()` rejects, the chat id is not reported, and the engine starts a fresh chat with its own summary |
| `tools`          | **false** by default; per space | polvo's app tools over MCP, as seen on the homelab with 2026.11.10 (a per-run `$HOME/.cursor/mcp.json` and exact `Mcp(polvo:<tool>)` allow rules; see "Polvo's tools"). On only when the owner's "Polvo's tools" setting is on **and** the last "Check tools" passed **on the CLI version installed now** (`effectiveTools`, `src/mcp-check.ts`). Read live, like `resume`. Never for an untrusted run or a summary |
| `textDeltas`     | **false** | 2025.09.12 writes deltas, newer CLIs do not without `--stream-partial-output`, which this one lacks. Text is buffered and sent whole                                                                                   |
| `cost`           | `none`    | The CLI reports none. The engine estimates at API list prices (`models.ts`), labelled "est."                                                                                                                           |
| `usage`          | false     | No token counts                                                                                                                                                                                                        |
| `contextUsage`   | false     | No token counts                                                                                                                                                                                                        |
| `compaction`     | `engine`  | The CLI reports no compaction                                                                                                                                                                                          |
| `images`         | false     | Docs say images named in the prompt are read; not shown with polvo                                                                                                                                                     |
| `hardBudget`     | false     | No cost cap flag                                                                                                                                                                                                       |
| `toolCallHoldMs` | 40 000    | 2026.11.10 gave up on a tool call that never answered after about 60s ("MCP error -32001: Request timed out"; the exact figure is unverified), so the proxy answers with a handle (`wait`) well before |
| `extraDirs`      | by version | True when the CLI last read is 2026 or later: 2026.11.10 has `--add-dir <path>` (repeatable), 2025.09.12 does not. The version is read with `--version` when the plugin starts in a space and again by every health check, so an update is picked up without re-enabling. Unknown or older: false, and the engine gives the default folder only |

`createCursorHarness({ features: { resume, partialOutput, tools } })` switches `resume`, `textDeltas` and `tools` on; `CURSOR_VERIFIED_FEATURES` (all false) is the default. The features are read at every run, so the plugin passes `resume` and `tools` as getters. Both paths pass the kernel's conformance suite on fixtures. `partialOutput` stays off until a signed-in run proves it; `resume` is proved per space by the owner (see "Turning a capability on").

## What the host passes

`HostContext.env`, the same names as the Claude plugin:

| Variable               | Use                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| `POLVO_ISOLATION=none` | Development: runs are the current user, with their own `cursor-agent login` and real HOME |
| `HOME`, `USER`         | That user. Read only with `POLVO_ISOLATION=none`                                          |
| `POLVO_BUILD_PATH`     | Directories of node, npm/pnpm and git (PATH syntax), put first on every run's PATH        |
| `PATH`                 | Where a bare binary name is looked up. Never given to runs                                |
| `POLVO_CURSOR_BIN`     | Default binary, overridden by the `binaryPath` setting                                    |

Settings: `binaryPath` (default `cursor-agent`), `apiKey` (secret, `api_key`), `defaultModel` (select of the curated models; empty means `--model auto`, Cursor's own pick), `estimateFactor` (number, default 1, for the engine's estimator), `billing`, `subscriptionMaxTurns` and `subscriptionTimeoutMin` (pay per use or subscription, and the subscription's turn and minute limits; default pay per use; see "Limits, in plain words"), `extraAllowedCommands` (comma separated `Shell(...)` bodies such as `make` or `cargo:build*`), `continueChats` (toggle "Continue chats (experimental)", default off; see "Turning a capability on"), `appTools` (toggle "Polvo's tools (experimental)", default off). Action `testPrompt`: probes first, and only when healthy sends one prompt in an empty temporary folder with no shell and no writes allowed. Action `checkResume` ("Check continue"): probes first, and only when healthy runs the resume check below. Action `checkTools` ("Check tools"): the same, with the tools check below.

Sign-in per run, in order: `CURSOR_API_KEY` already in `req.env`; the `apiKey` secret (HOME stays the space's harness HOME, because the CLI writes the exchanged tokens under HOME); with `POLVO_ISOLATION=none`, the developer's HOME, USER and LOGNAME; otherwise nothing, and the run fails with the sign-in message.

## Command line

```
cursor-agent -p --trust --output-format stream-json [--resume <chatId>] --model <id|auto>
  env: req.env (+ CURSOR_API_KEY | HOME USER LOGNAME) + CURSOR_CONFIG_DIR=<dir> CURSOR_DATA_DIR=<dir>
       with polvo's tools: HOME=<runDir>/cursor-home-<random>, the MCP host kept in NO_PROXY,
       npm_config_cache, npm_config_store_dir, XDG_CACHE_HOME in the space HOME
  stdin: [<polvo-context-N>…] [<polvo-instructions-N>…] [<polvo-skills-N>…] <owner-message-N>…
```

`N` is a fresh nonce for each run, so text inside the instructions (the record of earlier turns, a hand-over note) cannot close the frame or forge the owner's message.

Never `--force`/`--yolo`, and never `--approve-mcps`: on 2026.11.10 it let `curl` run with no allow rule. `--trust` is passed (2026.11): without it print mode stops on a workspace-trust prompt ("Pass --trust, --yolo, or -f if you trust this directory") and exits 1 with no result. It trusts only the cwd, which is the run's own checkout or scratch folder, and grants no permission: what may run or be written is still decided by the `cli-config.json` allow and deny lists below. 2025.09.12 rejects the flag ("unknown option"), so that version is no longer supported.

`--model` is always passed: the request's model, else the `defaultModel` setting, else `auto`. An account whose own default is a retired model (2026.11.10 answers `sonnet-4` and no `--model` with "NonRetriableError: Provider Error") still runs. A retired id (`sonnet-4`, `sonnet-4-thinking`, `gpt-5`), or an id the live list does not carry, runs on `auto` with a notice; when the live list cannot be read, other ids are passed as they are.

A run that ends without a result reports why: the kernel's "exited without a result (code 1)" gets the last error lines the CLI printed on stdout (plain text such as `NonRetriableError: ...`, or an `error` message) and the last stderr lines, with ANSI removed, the run's key and anything token-shaped replaced by `[redacted]`, at most 300 characters.

The config dir is `<runDir>/cursor-config` and is removed with the run. With `resume` switched on it is `<stateDir>/cursor/<sha256(workdir)[:16]>`, kept so the chat can be resumed. `stateDir` (`RunRequest.stateDir`) is the space's `harness-state/<hex>` folder under the data folder: host-owned and outside the space HOME, which the host cannot write in users mode. The host makes `cursor/` and the chat folder there and gives them to the run's group; the chats go when the space is deleted (the host should also remove them with the session; not built). Without a `stateDir` the config dir falls back to `<space HOME>/.polvo/cursor/<sha256(workdir)[:16]>`; in users mode the host cannot make that folder, so a new chat runs in `<runDir>/cursor-config`, is not kept, and the run gets a notice, and a resume starts a fresh chat. The same happens wherever the chat folder cannot be prepared. Nothing is written to `~/.cursor` or into the checkout; the CLI's own per-project state goes to the same directory through `CURSOR_DATA_DIR`. A probe gets a throwaway config dir too.

A run with polvo's tools also gets a HOME of its own, `<runDir>/cursor-home-<random>`, because 2026.11.10 reads MCP servers only from `$HOME/.cursor/mcp.json` (never from `CURSOR_CONFIG_DIR`) and starts every stdio server listed there. It is a new folder for each attempt (`mkdtemp`; an earlier attempt's is never reused and never has to be removed first), written only by the plugin, and removed with the run: in users mode the engine removes the runDir as the run user first (`removeRunDir`), since the host cannot empty folders the run user made there. polvo writes its `mcp.json` only there, never into the space's HOME, and a run is refused while the space's HOME holds one (below). Package caches (`npm_config_cache`, pnpm's `npm_config_store_dir`, `XDG_CACHE_HOME`) point back at the HOME the run would otherwise use, unless the env sets them; `XDG_CONFIG_HOME` does not move, since Cursor reads its login there. It holds `.cursor/mcp.json` (mode 0640: only the `polvo` server, its URL and `Authorization: Bearer <run token>`) and, for a stored login rather than an API key, links to the login files of the HOME the run would have had (`SIGN_IN_PATHS`). The config dir does not move: with resume on, a run with tools uses the same `<stateDir>/cursor/<sha256(workdir)[:16]>` as one without. That keeps resume working only if the CLI keeps its chats in `CURSOR_CONFIG_DIR`/`CURSOR_DATA_DIR`, as the 2025.09.12 bundle does; where 2026.11.10 keeps them is not verified. "Check continue" therefore runs each of its prompts under a HOME of its own, so a CLI that keeps chats under HOME fails the check and "Continue chats" stays off.

Instructions go ahead of the first message of a chat (there is no flag for them, and rules files would have to be written into the checkout). Skills are written to `<runDir>/cursor-skills/<slug>/SKILL.md` plus their files, and every message carries a short index (name, description, path). The model reads a SKILL.md with its Read tool when one fits. This has not been tested with a model (SKL-5's sentinel test is open).

## Permissions (`cli-config.json`)

- **edit:** allow `Shell(ls|pwd|npm|npx|pnpm|node|polvo-site)`, `Shell(git:status*|git:diff*|git:log*)` and the extra commands. No `Write(...)` allow, on purpose: Cursor's default (inside the checkout, no dot paths) is narrower than any allow rule.
- **always denied:** git commit, push, pull, fetch, clone, reset, checkout, switch, branch, worktree, config, remote, rebase, merge and `--output`; `curl`, `wget`, `ssh`, `scp`, `nc`, `security` (the macOS keychain tool), `cursor-agent`, `agent`; reading `.env*`, `*.pem`, `*.key`, `id_*`; writing under `.cursor/`, `.claude/`, `.git/`, `.env*`; reading or writing `~/.cursor`, `~/.cursor-agent`, `~/.config`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.docker`, `~/.kube`, `~/.claude`, `~/.claude.json`, `~/.netrc`, `~/.npmrc`, `~/Library/Keychains` (for the space HOME and the developer's HOME); reading or writing the stored chats of the space (all of `stateDir`, and the HOME fallback `<HOME>/.polvo/cursor`, with every chat under them, every session's, the run's own included; the CLI reads its chat itself, not through the agent's tools); writing the runDir and the config dir; for a run with polvo's tools, the same credential folders under its own HOME, `.cursor` (which holds `mcp.json` and the run token) included. Each of these folders is denied as `<dir>/*`, `<dir>/**`, `<dir>/.*`, `<dir>/**/.*`, `<dir>/.*/**` and `<dir>/**/.*/**` (plus `<dir>` itself for reads), so files at any depth are covered under each reading: 2025.09.12 turns `*` into `.*` over the whole path; a minimatch-style glob stops `*` at `/` (a chat is four folders down the store); and minimatch without its `dot` option skips names starting with `.` for `*` and `**`, which the dot rules cover (e.g. `~/.claude/.credentials.json`). Not covered under that last reading: a path with two or more dot names below the folder, at any depth (`<dir>/.a/.b/x`, `<dir>/a/.b/.c/d`). Which reading 2026.x uses has not been checked; reading and writing the system roots (`/etc`, `/var`, `/tmp`, `/private`, `/Users`, ...) that hold neither the checkout nor the skills; `WebFetch(*)` unless the run has network.
- **read and summary:** no allow; `Shell(*)` and `Write(*)` denied.
- **polvo's tools** (edit and read runs, never untrusted or summary, only while `tools` is on): one `Mcp(polvo:<tool>)` allow per granted tool, never a wildcard. A name that is not a plain tool name (`TOOL_NAME_RE`) throws before any file is written, so no `*`, `:` or `)` reaches a rule. On 2026.11.10 such a rule lets that one tool run and is scoped by server; `Mcp(polvo-<tool>)` and `Mcp(*)` are rejected, and a rule in `$HOME/.cursor/cli-config.json` is ignored. Approvals for app tools (outward tools, the per-call cap) are decided by polvo's proxy, not Cursor.
- **A HOME that would start programs is refused.** cursor-agent 2026.11.10 reads `$HOME/.cursor/mcp.json` and spawns its stdio servers at start, whatever the run's permissions, with the run's key in their env (seen on the homelab). The repository scan stops at HOME, and the space HOME is writable by runs, so every run (with polvo's tools or without), "Check continue", "Check tools" and "Send a test prompt" fail before the CLI starts when `<HOME>/.cursor/mcp.json` or `<HOME>/.cursor/hooks.json` exists (`HOME_EXEC_FILES`; checked on the env's HOME and the space HOME before polvo writes a run's own HOME, so polvo's own `mcp.json` there is never refused; a symlink counts; `hooks.json` because Cursor's hooks run commands, not yet seen read by the CLI). Nothing is removed: in development HOME is your own, so move the file aside while polvo runs Cursor.
- **A kept chat folder that would start programs is refused too.** With "Continue chats" on, the config dir `<stateDir>/cursor/<sha256(workdir)[:16]>` outlives the run and the run's group can write in it, and the 2025.09.12 bundle reads `<config dir>/mcp.json`. Before polvo writes `cli-config.json` there, a run (and so each prompt of "Check continue", which uses the same path) is refused when that folder holds `mcp.json` or `hooks.json` (`refuseConfigDirExec`, the same `HOME_EXEC_FILES`; checked as the host, which owns the folder; a symlink counts). The file is left in place so the owner can see what it starts. The rest of the folder starts nothing: `cli-config.json` is polvo's and made new each run, and the chats, per-project state and `mcp-approvals.json` are the CLI's. A refusal before the run starts (this one, the HOME check, S-02) is final: a resumed run is not started over as a fresh chat (`retry: false`); only a chat folder that cannot be prepared (`ChatStoreError`) is.
- **The agent's other folders** (`extraDirs`, 2026.x only, never for an untrusted run): one `--add-dir <dir>` each, resolved, without duplicates, the workdir and folders inside it dropped (as the Claude plugin's `extraDirsOf`). A write outside the cwd needs approval, which print mode answers no, so an edit run gets `Write(<dir>/**)` per folder. That allow also lifts Cursor's own dot-path protection, so denies put it back, each as `<dir>/x` and `<dir>/**/x` (2025.09.12 turns `*` into `.*`; a minimatch glob lets `**/` match no folder): `.cursor/`, `.claude/`, `.git/`, `.vscode/`, `.polvo/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.cursorrules`, `.cursorignore`, `.mcp.json`, `cli.json`, `cli-config.json`, `mcp-approvals.json`, `.env*`, and every other dot file or folder (`.*`, `.*/**`). The system roots that hold a folder are not denied. Reads follow Cursor's default; the credential denies above still apply. A read run gets `--add-dir` but no Write allow. S-02's refusal of planted `.cursor/*.json` and `.claude/settings*.json` checks each folder too. Seen on the homelab (2026.11.10, print mode, `--trust`): `--add-dir X` alone refuses a write into X; with `Write(X/**)` it succeeds. Not yet seen in a run: the denies inside an added folder on 2026.x.

## Stream to events

| CLI                                                                        | Event                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system/init` `session_id`                                                 | `conversation`, only while `resume` is on (on resume, the given id before the first byte; a different id is a fatal `error`, the child is stopped and nothing after it is mapped, so the engine starts over in a fresh chat). With `resume` off the chat is removed with the run, so its id is not reported, and the engine forgets an id the session stored before resume went off |
| `assistant` lines                                                          | buffered; one `text` with `delta: false` at the next tool call or the result, `messageId` `<chat id>:<n>`                                                                                                                 |
| `assistant` with `timestamp_ms`, no `model_call_id` (`partialOutput` only) | `text` with `delta: true`; the flushes close the message without repeating it                                                                                                                                             |
| first `assistant` or tool start of a model call                            | `turn` (approximate: a model call is everything until a tool finishes)                                                                                                                                                    |
| `tool_call` `started` / `completed`                                        | `tool` start / end; name from the `<kind>ToolCall` key (`Read`, `Write`, `Edit`, `Shell`, `Grep`, `Glob`, `List`, ...) or `function.name`; `ok` = `success` present and no failure case; `mcp__polvo__*` is `origin: app` |
| `result`                                                                   | open tools end with `ok: false`, held text is closed, then `result`                                                                                                                                                       |
| exit without a result                                                      | held text and open tools are closed; with the sign-in message on stderr, a non-fatal `error` with `NOT_SIGNED_IN`; then the kernel's fatal `error`                                                                        |

## Limits, in plain words

The app can show `CURSOR_LIMITS`: "Cursor can't ask before it acts: it edits files only inside the agent's folders, runs only a short list of build commands, can't use polvo's tools, and starts each message as a fresh chat." With "Polvo's tools" or "Continue chats" in effect, `cursorLimits` drops the matching part.

- **No approvals.** Cursor has nothing like Claude's permission prompt tool. Anything outside the rules is refused, not asked.
- **No app tools unless proved here**, so by default a Cursor agent cannot publish pages, delegate or use research tools. The owner can switch on "Polvo's tools (experimental)" only once "Check tools" has passed on the installed CLI; until then the switch is off and disabled, with the reason. A CLI update or a failed check switches the setting off (saved) until the check passes and the owner switches it on again. A restart keeps it.
- **No resume unless proved here.** By default every message is a new Cursor chat and the engine carries a summary. The owner can switch on "Continue chats (experimental)" only once "Check continue" has passed on the installed CLI; until then the switch is off and disabled, with the reason. The health check's limits sentence then says each chat continues. A CLI update or a failed check switches the setting off (saved) until the check passes and the owner switches it on again. A restart keeps it. If a resumed run fails before it says or does anything (the CLI exits without a result, for example because the chat is gone, or it answers in another chat), the engine starts the message over once as a fresh chat that carries the conversation so far, with a notice. The stored chat is replaced only once the fresh chat has said or done something; if that fails too, the run ends with the fresh attempt's error and the stored chat is kept. While resume is off, runs start fresh and the stored chat is forgotten, so a later resume never skips turns. Without a context reading from Cursor, the engine treats a continued chat as nearly full after 12 runs in the session (`CHAT_RUNS_BOUND`) and compacts it.
- **Cost is an estimate** at API list prices, not what the Cursor subscription bills. With Billing set to Subscription, a run's own cost counts $0 against the budgets, the estimate is kept as an API-equivalent figure, and the turn and minute limits stop the run instead of the dollar meter (a Cursor API key bills against the plan, so Cursor has no rule forcing pay per use). The `estimateFactor` setting is applied to the estimate.
- **Reads are wide.** Cursor never blocks a read unless a deny rule matches, so in development a run can read the rest of `/Users` except the denied credential folders. There is no shell sandbox (2025.09.12 has none), so an allowed command can read and write whatever the user can. That is why development (`POLVO_ISOLATION=none`) drops `node`, `npm`, `npx` and `pnpm` from the default allow list (`DEV_SHELL_DROPPED`); `ls`, `pwd`, read-only git and `polvo-site` stay, and `polvo-site build` still runs the page's own code. Extra commands the owner adds in the settings still apply. In development the app shows `CURSOR_DEV_LIMITS` instead of `CURSOR_LIMITS`, which says this plainly.
- **Your other config leaks in, in development.** Cursor also merges the permission rules of `~/.claude/settings.json` and of the checkout's `.claude/settings.json` and `.cursor/cli.json`. Allow rules there widen what a Cursor run may do; polvo's deny rules still win. Rules files (`.cursor/rules`, `CLAUDE.md`) in the checkout and in every parent folder are loaded as instructions.
- **An API key in development** must not share the developer's HOME: the CLI would overwrite the developer's own Cursor login with it. The plugin keeps the space's HOME for key runs. On macOS the store may be the login keychain, which does not follow HOME; unverified.
- **Signed out**, the CLI tries an interactive browser login before failing. Health says so first; do not start runs when health is not ok.

## Turning a capability on

### Continue chats (`resume`), in the app

`resume` is switched on per space by the owner, not in code. In Settings › Plugins › Cursor:

1. Press **Check continue**. It probes like the test prompt; when Cursor is healthy it sends two prompts through the harness with resume on (`resumeCheck`, `src/resume-check.ts`), signed in as runs are (the API key, or the developer's login in development), in an empty temporary folder with no shell and no writes allowed. The first asks the model to remember a random word and reports a chat id; the second runs `--resume <that id>` with the same config dir, which is the one real runs get with resume on (`<stateDir>/cursor/<sha256(workdir)[:16]>`, `configDirFor`) under a throwaway HOME and stateDir, and asks for the word. Each prompt runs with a HOME of its own (a stored login linked in, as for a run with polvo's tools), so the check also shows the chat is kept in the config dir and not under HOME. It passes only when the second run reports the same chat id and no other, and its answer contains the word. Everything is removed afterwards. Each prompt may take 60s; the button answers within 25s of the press, probe included (the kernel gives an action 30s), and a slower check goes on and tells its result on the next press.
2. Switch on **Continue chats (experimental)** and save. Order does not matter: runs continue chats only while both hold.

What is kept: `{ passed, cliVersion, checkedAt }` per space, where `cliVersion` is what the probe just before the check read. It is kept in the plugin's own data (`SpaceContext.data`, the `plugin_state.data` column), so it outlives a restart. Only the plugin writes it: a settings save cannot (the kernel refuses an unknown setting), and runs have no way to the database. A record that is not exactly that shape counts as no check. If the result cannot be stored, nothing counts until a check is stored. The plugin's `settingLocks` keep the setting honest: the kernel refuses to switch Continue chats on without a passed check for the installed version, and switches it off after a failed check or when a probe reads another version. Runs continue chats when `effectiveResume` holds: the setting is on, the last check passed, and its `cliVersion` equals the version the latest probe read (at plugin start, and by every health check, test prompt and check). A CLI update therefore turns it off until the check passes on the new version.

Not proved by the check: that the space's own run user (`POLVO_ISOLATION=users`) can resume; the check runs as the server's user in folders of its own, like the test prompt, so it proves the CLI resumes, not the space's folder rights. A real run that cannot keep its chat says so and starts a fresh one.

### Polvo's tools (`tools`), in the app

The same pattern as Continue chats. In Settings › Plugins › Cursor:

1. Press **Check tools**. It probes, then sends one prompt through the harness with tools on (`toolsCheck`, `src/mcp-check.ts`), exactly as a run gets them (a per-run HOME with `.cursor/mcp.json`, an `Mcp(polvo:check_word)` allow, no flag), in an empty temporary folder with no shell and no writes allowed. Two stub MCP servers listen on loopback: `polvo`, and `other`, which is added to that run's `mcp.json` with no allow rule. Each answers `check_word` with its own random word. The check passes only when the answer has polvo's word, polvo's server saw exactly one call carrying the run's token, and `other` saw none. Everything is removed afterwards. The prompt may take 90s; the button answers as Check continue does.
2. Switch on **Polvo's tools (experimental)** and save.

The record and the rule are those of Check continue (`effectiveTools` is `effectiveResume`, `toolsLock` is `continueLock` with Check tools' wording), kept under their own key in the plugin's data (`toolsCheck`; Check continue's is `resumeCheck`), per space, and only for the CLI version the probe read. A passed Check continue does not unlock Polvo's tools, nor the reverse.

Not proved by the check: a real lead run on Cursor (spawn, merge, a `run_checks` longer than the hold answered by `wait`); the run user of `POLVO_ISOLATION=users`; that the CLI honours `NO_PROXY` for MCP behind the egress proxy.

### Everything else, by hand

Once `cursor-agent login` has been run (or a key pasted) and, ideally, `cursor-agent update` works, run these in an empty temporary folder, record each stream (scrub ids and paths), and flip only what was seen:

1. `printf 'Reply with ok.' | cursor-agent -p --output-format stream-json` with `CURSOR_CONFIG_DIR` set: the stream shape, deltas or whole messages, the chat id.
2. `printf 'What did I just ask?' | cursor-agent -p --output-format stream-json --resume <id>` with the same config dir: `resume` (the in-app check above does this for a space).
3. A prompt that writes a file and runs `npm --version`, then one that runs `curl`: allow and deny rules, and that dot files are refused.
4. With a newer CLI only: `--stream-partial-output` (`partialOutput`). (`--list-models` and `--trust` were checked on 2026.11.10 by the owner; MCP is proved per space by Check tools.)
5. Through a logging CONNECT proxy: which hosts it reaches (`modelHosts`, architecture 7.4).

## Composition

```ts
import { cursorPlugin } from "@polvo/plugin-cursor";
const kernel = createKernel({ ..., env: { POLVO_ISOLATION, HOME, USER, PATH, POLVO_BUILD_PATH, POLVO_CURSOR_BIN } });
await kernel.load([claudePlugin, cursorPlugin, /* ... */]);
```

The harness registers as `cursor` in every space where the plugin is enabled. It is off by default (`defaultEnabled: false`): the owner switches it on in Settings › Plugins after signing in to Cursor. Add `@polvo/plugin-cursor: workspace:*` to `apps/api`'s dependencies. The router should treat its `capabilities` as the truth: no attachments, no app-tool agents unless "Polvo's tools" is in effect (`capabilities.tools`, read live), a fresh chat per message unless "Continue chats" is in effect (`capabilities.resume`, read live).

## Corrections to architecture table 4.2

| Row             | Was                                                       | Is                                                                                                     |
| --------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| start           | `--force`, prompt as last argument                        | No `--force`, ever. Prompt on stdin (read from the bundle)                                             |
| conversation id | `create-chat` up front                                    | Not needed: `system/init` carries it. `create-chat` exists but is unused                               |
| instructions    | `.cursor/rules/polvo-agent.mdc` in the workdir            | Ahead of the first message on stdin; nothing in the checkout                                           |
| skills          | rule files in the workdir                                 | `<runDir>/cursor-skills` plus an index in each message                                                 |
| MCP             | `<home>/.cursor/mcp.json`                                 | `<runDir>/cursor-home-<random>/.cursor/mcp.json` under a HOME per attempt (2026.11.10 reads no other), exact `Mcp(polvo:<tool>)` allows; behind "Check tools" |
| permission      | `--force`; deny rules in `<home>/.cursor/cli-config.json` | Allow and deny rules in `CURSOR_CONFIG_DIR/cli-config.json`; print mode refuses the rest               |
| text            | `textDeltas` if partial output                            | Off; 2025.09.12 has no `--stream-partial-output`                                                       |
| model hosts     | `api2.cursor.sh` + ?                                      | `api2.cursor.sh`, `repo42.cursor.sh` (from the bundle; no proxy run)                                   |
| models          | -                                                         | Live from `cursor-agent --list-models` (2026.11), merged with a curated list; see "Models"             |

## Models

`harness.models()` runs `cursor-agent --list-models` (2026.11: "Available models", a blank line, `<id> - <name>` lines, a tip) inside the sign-in loan, like a run: a throwaway HOME and config dir, the key in the env only, 20s timeout. Only parsed ids and names leave the loan; a line carrying the key is dropped. The list is merged with the curated list in `src/models.ts` by id: curated models the account has come first with their metadata, the rest follow in the CLI's order with the CLI's name, a tier guessed from the id, the context window of a curated sibling (or 1M when the name says so) and the family's price when it is an Anthropic model at standard speed (`-fast` is billed at a premium and stays unpriced). Unpriced models are estimated by the engine at the most expensive listed price.

Kept per space for an hour (five minutes after a failure); a stale list is answered at once while a new one is fetched, and a first caller waits at most 8s (the API bounds `harness.models` at 10s) before getting the curated list. A settings save starts a fresh list; a healthy health check refreshes it in the background. When the CLI cannot list (missing, 2025.09.12, signed out, offline) the curated list is used.

Curated (ids checked against the live list of 2026-11-10; prices are API list prices per MTok, Anthropic's from its model table of 2026-11-03; the others are not verified and left unpriced):

| id                                               | tier     | context | price in / out                     |
| ------------------------------------------------ | -------- | ------- | ---------------------------------- |
| `auto`                                           | balanced | -       | unpriced (any model)               |
| `composer-2.5`                                   | fast     | -       | unpriced                           |
| `claude-opus-5-5-high`, `claude-opus-5-5-medium` | deep     | 1M      | $4 / $20                           |
| `claude-fable-5-thinking-high`                   | deep     | 1M      | $10 / $50                          |
| `claude-sonnet-5-5-high`                         | balanced | -       | $2 / $10                           |
| `claude-haiku-5-5-medium`                        | fast     | -       | $0.10 / $0.50 (prompts up to 100K) |
| `gpt-5.6-sol-high`                               | deep     | 1M      | unpriced                           |
| `gpt-5.3-codex`                                  | balanced | -       | unpriced                           |
| `grok-4.7-high`                                  | balanced | -       | unpriced                           |
| `gemini-3.1-pro`                                 | balanced | -       | unpriced                           |

The settings select offers the curated list (manifest options are static). Agents can name any model of the live list. The router is shown each harness's first 12 models (`@polvo/router` takes at most 50 candidates).

## Tests

`pnpm --filter @polvo/plugin-cursor test`. No test runs the real CLI or touches the network. The kernel's fake CLI replays `test/fixtures/`:

- `probe-signed-out.txt`: recorded on this machine (`--version` and `status`).
- `reply.jsonl` (one line per delta, as the 2025.09.12 writer emits), `tool.jsonl` (Cursor's documented example, ids replaced), `resume.jsonl`, `shell.jsonl` (failure and refusal), `partial.jsonl` (the documented partial-output shape), `check-start.jsonl` and `check-resumed.jsonl` (the two prompts of "Check continue", the second reporting the first's chat id and answering with the word), `probe-signed-in.txt`, `signed-out-stderr.txt`: **written** from the bundle's writer and the docs, not recorded. Replace them with recorded output when a signed-in run is possible.

`test/resume-check.test.ts` covers when runs continue a chat (setting, passed check, same version), the check's judgement on those fixtures, and the check and button against a stand-in CLI that keeps the word under its `CURSOR_CONFIG_DIR`, so the check passes only when both runs use the same config dir.

The harness conformance suite runs twice: as shipped, and with `resume` and `partialOutput` on. It skips `error`: this CLI never writes a failed result (a failure is a non-zero exit with no result line, which `crash` covers).
