# Spike 3: the three ACP agents on Linux

Run on 25 November 2026, after [acp-spike-2.md](acp-spike-2.md) (including its "Antigravity gate
(spike 3a)"). A time-boxed spike with throwaway code and no product change. It answers the open
facts in [acp.design.md](../plans/acp.design.md) § 14 that block the last mile of the ACP harness
plugins, by running Codex, Antigravity (`agy`) and Claude for real on a Linux VPS.

Marks: **[ran]** observed in this spike; **[read]** read in shipped code, binary strings, docs or
changelogs, not executed.

## Environment

- **Host.** An x86_64 Ubuntu VPS (kernel 7.0, glibc 2.43, 2 vCPU), with
  `kernel.apparmor_restrict_unprivileged_userns = 1`. The live app runs on the same box.
- **User.** A throwaway unprivileged user `acpspike` (no sudo, no docker), with
  `ptrace_scope = 1`. A D-Bus session bus exists at `/run/user/1001/bus`. No Secret Service is
  registered on it.
- **Work folder.** All work ran in `/home/acpspike/spike/`, with one fresh git repo per probe
  under `runs/<probe>/repo`.
- **Node.** A private Node 22.19.0, from the official tarball. Its SHA256 was checked against
  `SHASUMS256.txt` from nodejs.org. That file's GPG signature was not checked.
- **Adapters.** All installed with `npm i --ignore-scripts`:
  - `@agentclientprotocol/claude-agent-acp` 0.112.0;
  - `@agentclientprotocol/codex-acp` 2.12.0 (it bundles `@openai/codex` 0.171.0, which is the
    version that ran, not the host's 0.172.0);
  - `@agentclientprotocol/sdk` 2.12.0;
  - `@modelcontextprotocol/sdk` 1.32.2, used only for the test MCP servers.

  These are the spike 2 pins, and they are still `latest` on npm.
- **CLIs, owner-installed and signed in.**
  - `agy` 1.5.17. Its sha256 was unchanged at the end.
  - `claude` 2.1.332, used through `CLAUDE_CODE_EXECUTABLE`.
- **Client.** The raw JSON-RPC client from spike 2, ported to Linux (`lib.mjs`). Each run had a
  clean environment: only `PATH`, `HOME`, `TMPDIR`, `USER`, `LANG`, plus what the probe names.
  Every message was logged with token-shaped strings redacted. The client declared `fs` and
  `terminal` as false.
- **Models.** `gpt-5.6-luna` at low effort, `gemini-3.8-flash` at thought level low, and
  `haiku`.
- **Permissions.** No run skipped permissions. Every answer came from the client. Only
  `allow_once` or `reject_once` was chosen.
- **Login files.** For each one, only existence, size, mode, mtime and sha256 were recorded
  (before and after). No login file was read, printed or copied off the VPS.

## Answers

### Codex

**C1 [O-10] Per-run `CODEX_HOME` keeps the ChatGPT login: yes [ran].**

- (a) An empty per-run `CODEX_HOME` failed: `session/new` returned `-32000 "Authentication
  required"`.
- (b) A per-run `CODEX_HOME` holding only `auth.json` worked: `session/new` succeeded and a turn
  answered "OK". All three forms worked:
  - a symlink to `~/.codex/auth.json`;
  - a `cp` copy (0600);
  - a read-only copy (0400).
- (c) A per-run `HOME` with the real `CODEX_HOME` also worked.
- Codex fills the per-run `CODEX_HOME` with sqlite DBs, `cache/`, `skills/`, `plugins/`,
  `shell_snapshots/` and `tmp/`. So the folder must be writable. The per-run `HOME` stayed empty.
- **A run does rewrite the login file [ran].** During the C3 proxy probes, a 401 from the spike
  listener made Codex refresh its token against the real `auth.openai.com`. It rewrote
  `~/.codex/auth.json` **through the per-run symlink**: the size went from 4407 to 4422, the hash
  changed, and the symlink was still a symlink afterwards. The login still worked afterwards
  [ran]. By timestamp, the refresh came from the `chatgpt_base_url` variant.
- Per the docs, Codex also refreshes on its own when `last_refresh` is older than about 8 days
  [read].
- **So the login file must be writable, and it must be the one shared file (a symlink), never a
  copy.** A copy would get the rotated refresh token while the original kept the old one.

**C2 [O-10] Project `.codex/config.toml` cannot be switched off by config: no [ran].**

| Repo `.codex/config.toml` with `[mcp_servers.planted]` | Planted command started at `session/new`? |
| --- | --- |
| absent | no (no marker file) |
| present, no trust entry | **yes** |
| present, per-run `config.toml` with `projects."<repo>".trust_level = "untrusted"` | **yes** |
| present, `trust_level = "trusted"` | yes |
| present, `managed_config.toml` in `CODEX_HOME` marking it untrusted | **yes** |

- Why [read]: `codex-acp` 2.12.0 `createSessionConfig` writes `projects[<root>].trust_level =
  "trusted"` for the cwd **and every `additionalDirectories` entry** as session-flag overrides,
  on every session.
- Only a legacy managed config ranks above session flags. On Linux that is
  `/etc/codex/managed_config.toml`, which needs root; the `CODEX_HOME` copy was ignored [ran].
- The plain CLI warns "Untrusted project-local configuration is disabled. Run `codex exec
  --trust`…" [read: binary strings]. That protection does not reach the adapter.
- **Stripping `.codex/` is required.** It must cover the cwd and every extra directory.

**C3 [O-3] Model-proxy route with the ChatGPT login: yes, through `CODEX_CONFIG` [ran].**

The listener logged method and path, plus only whether an `Authorization` or
`chatgpt-account-id` header was present.

- **`model_provider: "spike"`, `model_providers.spike = {base_url: <proxy>/backend-api/codex,
  wire_api: "responses", requires_openai_auth: true}`.**
  - Calls: `GET /backend-api/codex/models?client_version=0.171.0` and
    `POST /backend-api/codex/responses`.
  - The ChatGPT bearer and `chatgpt-account-id` were present.
  - A 401 led to 21 retries, then `session/prompt` failed with `-32000 "Authentication
    required"`.
- **`openai_base_url: <proxy>/v1`.**
  - Calls: `GET /v1/models`, `GET /v1/responses` (the WebSocket attempt, then "Falling back from
    WebSockets to HTTPS") and `POST /v1/responses`.
  - Same headers. Same failure.
- **`chatgpt_base_url`.** It does **not** move model traffic: the turn succeeded against the real
  `chatgpt.com`. It moved these calls only:
  - `GET /backend-api/ps/plugins/...`;
  - `GET /backend-api/wham/accounts/check`;
  - `POST /backend-api/ps/mcp` (with no auth header).
- So the route is `model_providers.<id>` with `requires_openai_auth: true` (or
  `openai_base_url`). The proxy then receives the owner's live ChatGPT access token and account
  id, and must forward them.
- A proxy 401 triggers a real token refresh and rewrites `auth.json` (C1). It is also
  indistinguishable from a lost login (`-32000`).

**C4 [O-4] Egress hosts of a normal turn with the ChatGPT login [ran].**

- Method: an HTTPS_PROXY CONNECT logger (host:port only), plus `strace -f -e trace=connect` to
  catch anything that bypasses the proxy.
- Seen in a turn:
  - `chatgpt.com:443`;
  - `sdmntpr{north,southcentralus,westus,centralus,westus3}.oaiusercontent.com:443`.
- `auth.openai.com` is used for refresh [read + C1]. It was not seen in this turn, because no
  refresh was due.
- No direct connect bypassed the proxy. The only non-proxy connect was the unix socket
  `/var/run/nscd/socket` (ENOENT).

**C5 [O-14] The MCP approval request does not name the server or tool: no [ran].**

- The `session/request_permission` for an MCP tool is
  `{toolCall: {toolCallId, kind: "execute", status: "pending"}, _meta: {is_mcp_tool_approval:
  true}, options: [allow_once, allow_session, allow_always, cancel]}`.
- It has no title and no `rawInput`, and the marker is in `params._meta`, not in
  `toolCall._meta`.
- The earlier `tool_call` with the **same `toolCallId`** carries `title: "mcp.spike.secret_word"`,
  `rawInput: {server, tool, arguments}` and `_meta.is_mcp_tool_call`. So `appTool` must match
  through the tracked tool call.

**C5 [O-5] Wait limits [ran].**

- A permission request held for 360 s, then allowed: the tool ran, and the turn ended normally
  with "PELICAN". No limit was hit.
- A slow MCP tool (200 s), once allowed, completed after 200 s ("TORTOISE"). No timeout was hit at
  200 s; the real limit is higher and unknown.

**C6 Mode, cancel and load on Linux [ran].**

- `INITIAL_AGENT_MODE=read-only` plus `set_mode read-only` made Codex ask. `touch asked.txt`
  asked (`execute`); the client answered `cancel`, the turn ended `cancelled`, and the file was
  not created.
- **The sandbox does not work on this host.** Codex's bundled `bwrap` fails: `codex sandbox linux
  -- /bin/echo` gave "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted" [ran].
  - Ubuntu restricts unprivileged user namespaces through AppArmor, and that blocks it.
  - Effect in `workspace-write`: the command was blocked **without a permission request, and with
    no `tool_call` update at all**. The model just said "the shell sandbox blocked it".
  - Effect in `read-only`: the command only ran when the model asked to escalate, which then
    asked the client and ran **unsandboxed**.
- **Cancel did not stop the child [ran].** `sleep 20 && touch late.txt` was escalated and
  allowed, then cancelled 3 s later.
  - `stopReason: cancelled` came after 43–62 ms.
  - 1.5 s later, `bash -c` and `sleep` were still alive.
- **A group kill of the adapter does not reach the child either [ran].** After a SIGKILL to the
  adapter's process group:
  - `bash` died;
  - **`sleep` survived, reparented to PID 1**.
  - `ps` showed the reason: Codex runs each command in **its own session**. In the run with
    pgid/sid columns, bash had pgid = sid = its own pid, distinct from the adapter's group.
  - `late.txt` was not created only because `bash` died before running `touch`. A single
    long-running process would have kept running.
  - The orphan `sleep` from the c6d run (spike 3's own) was found left after it and killed with
    `pkill`.
- **`session/load` worked [ran].** In a new process, with the same `CODEX_HOME`, `session/load`
  continued the conversation after the kill: it answered "7341", and the mode was `read-only`
  thanks to `INITIAL_AGENT_MODE`.

### Antigravity

**A1 Login under a per-run HOME on Linux: yes [ran].**

- The login is the file `~/.gemini/antigravity-cli/antigravity-oauth-token` (582 bytes, 0600).
  No keyring is used: no Secret Service is on the bus.
- Each layout, tried with a `session/new` and a turn:

  | Layout | Result |
  | --- | --- |
  | HOME and `--gemini-dir` both empty | `-32000 "Authentication required"` |
  | per-run HOME with `.gemini/antigravity-cli/antigravity-oauth-token` as a symlink, no `--gemini-dir` | works |
  | **empty per-run HOME + `--gemini-dir <abs per-run dir>` holding only `antigravity-cli/antigravity-oauth-token`** | **works, as a symlink, a copy, or a read-only (0400) copy** |

- Every file agy wrote went under the gemini dir (`antigravity-cli/`, `config/`). The per-run
  HOME stayed empty.
- `jetski_state.pbtxt` is created fresh; it does not need to be carried.
- The token file was not rewritten in any run (same hash, same mtime). Its access-token lifetime
  had not run out during the spike, so a refresh was **not observed**.
- `agy` connected to `/run/user/1001/bus` even though `DBUS_SESSION_BUS_ADDRESS` was not set
  [ran, strace]. It falls back to the default bus path.

**A2 [O-7] Sessions across runs with a fresh `--gemini-dir` [ran].**

| Second run's gemini dir | `session/load` |
| --- | --- |
| fresh | `Session not found`, and `session/list` gives 0 |
| fresh + a copy of `antigravity-cli/conversations/` only | loads (2 replayed updates), answers 7341, mode `default` |
| fresh + **`antigravity-cli/conversations` as a symlink to a persistent folder** | loads, answers 7341 |
| also `conversation_summaries.db`, or everything | same |

So the smallest persistent state is the `conversations/` folder (one sqlite DB per session).

**A3 [O-15] Starting mode on Linux: `default` [ran].**

- The mode list is `default`, `accept-edits`, `plan`. **There is no `auto`** on this host, where
  user namespaces are restricted, so the terminal sandbox is unavailable.
- After `set_mode default`, everything asked:
  - `ls` (`execute`);
  - a write outside the cwd (`edit`, titled `File ../outside/x.txt`);
  - an MCP tool (`other`, `Run mcp_spike_secret_word`);
  - `touch denied.txt` (`execute`). It was rejected, the file was not created, and the turn
    ended with no text.
- Whether `auto` appears on a host where the sandbox works is still open.

**A4 [O-4] Egress with the OAuth login [ran].** Hosts seen:

- `daily-cloudcode-pa.googleapis.com:443`;
- `aicode.googleapis.com:443`;
- `www.googleapis.com:443`;
- `lh3.googleusercontent.com:443`.

Other connects: no direct non-proxy connects, except the D-Bus unix socket. The API-key route
(`generativelanguage.googleapis.com`?) was not run.

**A4 [O-11] agy passes its environment to shell children: yes [ran].**

- `SPIKE_MARKER`, `SPIKE_API_KEY` and `SPIKE_TOKEN` were set on `agy`. `echo` printed all three
  values: there is no name-based filtering.
- So a `GEMINI_API_KEY` in agy's environment is readable by any command it runs.

**A5 [O-8] Download URL and hashes [ran + read].**

- The install script `https://antigravity.google/cli/install.sh` reads a manifest at
  `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<platform>.json`
  (`linux_amd64`, `linux_arm64`, `linux_<arch>_musl`) [read]. The manifest gives `{version, url,
  sha512}` [ran].
- URL template: `https://storage.googleapis.com/antigravity-public/antigravity-cli/<version>-<buildId>/<linux-x64|linux-arm>/cli_linux_<x64|arm64>.tar.gz`.
  The build id is opaque (`4823843970351104` for 1.5.17), so it must be pinned from the manifest.
- 1.5.17, verified with the manifest's sha512 and then hashed [ran]:

| Arch | tarball sha512 (manifest) | tarball sha256 | binary `antigravity` sha256 |
| --- | --- | --- | --- |
| linux x64 | `71a967aa16e0ab5d87196bcd6772130bdab55b2fd768cd24d21b1da401ff9f60280b976cad3dc14a2d646233b0eaf8caf87c490eed73044d54550cbb3d8d67d2` | `6304b4f592ae97e59231cfb1b365ee29c155750c9a881f0cc8efe5f5281077cf` | `f3f384bd2c15a74a036ebc3b0a2f48695cc6e56523ba0f9524fb6e4c4adb3baa` (= the installed `agy`) |
| linux arm64 | `e4f086d0730b325cfd438ea90396ee78eb23a3110ef7f792824c8817b8d0432462b7b5f91b3d933fc1932a6f4ba73de505e2e96f44448c9fb2427292ead716f7` | `d6d2b88493e6e02854da478b215cd1dd98fd8cf985b6be37829dacadea4ffc07` | `ea65d564db41f7f16b6efc423ab9abe7b0778c1da0157167b5284b5563131b47` |

- An alternative is `https://github.com/google-antigravity/antigravity-cli/releases/latest/download/agy_cli_<os>_<arch>.tar.gz`
  (a maintainer comment in issue #178) [read]. It has no checksum file and is `latest`-only.
- **A read-only binary runs [ran].** A copy at 0555 in a 0555 folder ran a full session (shell,
  edit, MCP, deny).
- With `AGY_CLI_DISABLE_AUTO_UPDATE=true`, no `updater/` folder or `last_check.timestamp` appeared
  in the gemini dir, and the binary hash was unchanged [ran]. The variable is documented, and only
  the value `true` works [read]. No run went without the variable, so the updater was never seen
  to fire under ACP.

**A6 Repo control files [ran].**

- With no `.agents/` and no `.gemini/config.json`, agy started no child process after
  `session/new` or after a prompt.
- A planted `.agents/hooks.json` ran **both** of its hooks, `SessionStart` and `PreInvocation`.
  A planted `.agents/mcp_config.json` started its command.
  - This was in a per-run HOME with no `trustedWorkspaces`.
  - There were zero permission requests.
- Same as on macOS.

### Claude

**K1 [O-12] Login and claude.ai connectors [ran].**

- **Login.** A per-run HOME holding only `.claude/.credentials.json`, as a symlink or a copy,
  worked. The CLI creates `.claude.json`, `.claude/{backups,plugins,projects,sessions}` and
  `.cache` itself.
- **An empty HOME still passes `session/new`.** Only the first prompt fails, with `-32000
  "Authentication required"`. Claude's sign-in probe therefore cannot stop at `session/new`.
- The credentials file was not rewritten in any run.
- **Connectors.** With the subscription login, `settingSources: []` and no MCP servers, the
  `/mcp` status listed 5 servers:
  - `claude.ai Google Calendar`, `claude.ai Gmail` and `claude.ai Google Drive` (needing
    authentication);
  - `claude.ai Claude Docs` and `claude.ai Asana` (connecting).
- Egress then included `mcp-proxy.anthropic.com`.
- **Each of these three settings turned them off:** "No MCP servers are configured".
  - `_meta.claudeCode.options.strictMcpConfig: true`;
  - env `ENABLE_CLAUDEAI_MCP_SERVERS=false`, which also removed `mcp-proxy.anthropic.com` from
    egress;
  - `options.settings: {disableClaudeAiConnectors: true}`.
- With polvo's `setup-token` token the docs say connectors do not load [read]; not run.

**K1 [O-13] Accepted `_meta.claudeCode.options` keys [read].** In the adapter's option table
(`dist/v1/session-fingerprint.js`, which must classify every SDK option):

- `plugins`, `pluginDelivery`, `skills`, `strictMcpConfig`, `mcpServersDelivery`, `settings`,
  `settingSources`, `tools`, `disallowedTools`, `maxBudgetUsd`, `maxTurns` and
  `allowDangerouslySkipPermissions` are all accepted pass-throughs.
- `permissionMode`, `cwd` and `executable` are managed or ignored.
- The local plugin-dir key is `plugins` (SDK shape `[{type: "local", path}]`, [read], not run).
  `strictMcpConfig` was run (above).

**K2 [O-9] `--omit=optional`: yes [ran].**

- The install is 78 MB instead of about 460 MB. There is no `claude-agent-sdk-linux-x64`.
- With `CLAUDE_CODE_EXECUTABLE`, it ran a full session: HTTP MCP tool, two turns, load, resume.

**K2 [O-2] `usage_update.cost` is cumulative per process, not per session [ran].**

- Turn 1 gave 0.00216 and turn 2 gave 0.00237 in the same process.
- After `session/load` in a new process, turn 3 gave **0.00029**: it starts again from zero.
- The adapter sends the SDK's `total_cost_usd` [read].
- Spike 2's rising numbers across processes are not reproduced here.

**K2 [O-6] Compaction is reported [read].**

- `compaction_update` (plus `compaction_summary_chunk`) when the client declares
  `clientCapabilities.session.compaction` as an object.
- Otherwise it is presented as a tool call (`context-compaction.js`,
  `clientSupportsCompactionUpdates`).

**K3 `mcpServersDelivery: "initialize"` with CLI 2.1.332 on Linux [ran].**

- `ps -eo args` was scanned every 250 ms through a turn that called the HTTP MCP tool, and
  through a resume.
- **The bearer was on no process's argv.**
- The CLI got `--await-initialize` and no `--mcp-config`, and no
  `--allow-dangerously-skip-permissions`.
- The starting mode is still `auto` (modes: `default`, `acceptEdits`, `plan`, `auto`). `set_mode
  default` worked.

## X1: minimal per-run layout

| | Claude | Codex | Antigravity |
| --- | --- | --- | --- |
| HOME | per-run, empty except the login link | per-run, empty (nothing is written there) | per-run, empty (nothing is written there) |
| Agent state dir | under HOME (CLI-created) | `CODEX_HOME=<dir>`, **writable**; it holds sessions, sqlite DBs and logs. Persistent `<stateDir>/codex/home` for resume | `--gemini-dir <abs per-run dir>` (writable); persist only `antigravity-cli/conversations/` (a symlink to `<stateDir>/antigravity/conversations` works) |
| Login file | `$HOME/.claude/.credentials.json` → symlink (a copy also works; no rewrite seen) | `$CODEX_HOME/auth.json` → **symlink to the one writable login file; never a copy** (a refresh rewrites it and rotates the refresh token) | `<gemini-dir>/antigravity-cli/antigravity-oauth-token` → symlink or copy (a read-only copy works; a refresh rewrite was not observed) |
| Env | `CLAUDE_CODE_EXECUTABLE`, `ENABLE_CLAUDEAI_MCP_SERVERS=false` | `INITIAL_AGENT_MODE`, `CODEX_CONFIG` (no secret) | `AGY_CLI_DISABLE_AUTO_UPDATE=true` |
| Session `_meta` | `settingSources: []`, `allowDangerouslySkipPermissions: false`, `mcpServersDelivery: "initialize"`, `strictMcpConfig: true` | — | persona append |
| Repo strip | — | `.codex/` in the cwd and every extra directory (the trust entry does not help) | `.agents/`, `.gemini/config.json` |
| Kill | group kill is enough | **group kill is not enough** (commands run in their own session) | group kill (spike 2) |

## Design open facts

| # | Answer | Status |
| --- | --- | --- |
| O-1 | `cli` transport on 2.1.332 | **still open** (not run) |
| O-2 | `usage_update.cost` is per process; it resets after load/resume in a new process | answered [ran] |
| O-3 | `CODEX_CONFIG` `model_providers.<id> {base_url, wire_api: "responses", requires_openai_auth: true}` (or `openai_base_url`). Paths `GET <base>/models?client_version=…`, `POST <base>/responses`, and a WebSocket `GET <base>/responses`. The ChatGPT bearer and `chatgpt-account-id` reach the proxy. A 401 triggers a real token refresh | answered [ran] |
| O-4 | Codex (ChatGPT): `chatgpt.com`, `*.oaiusercontent.com`, `auth.openai.com` (refresh, [read]). agy (OAuth): `daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com`, `www.googleapis.com`, `lh3.googleusercontent.com`. Claude: `api.anthropic.com` (+ `mcp-proxy.anthropic.com` with connectors) | answered for logins; **API-key routes open** |
| O-5 | Held permission: no limit at 6 min (Codex, agy). MCP tool run time: **agy times out at 3 min** ("timed out after 3m0s"); Codex was fine at 200 s | answered [ran]; Codex's upper limit open |
| O-6 | `compaction_update` when the client declares `session.compaction` | answered [read] |
| O-7 | Persist only `antigravity-cli/conversations/` (copy or symlink) | answered [ran] |
| O-8 | Manifest URL, template and hashes in A5 | answered [ran] |
| O-9 | `--omit=optional` works with `CLAUDE_CODE_EXECUTABLE` | answered [ran] |
| O-10 | Per-run `CODEX_HOME` + `auth.json` symlink keeps the login. `trust_level = "untrusted"` does **not** stop project config (the adapter forces `trusted`) | answered [ran] |
| O-11 | Yes: agy passes its whole environment to shell commands | answered [ran] |
| O-12 | Attached with the subscription login and `settingSources: []`. Off with `strictMcpConfig`, `ENABLE_CLAUDEAI_MCP_SERVERS=false` or `disableClaudeAiConnectors` | answered [ran]; setup-token case [read] only |
| O-13 | `plugins` (+ `pluginDelivery`), `skills`, `strictMcpConfig` accepted | answered [read]; plugin dir not run |
| O-14 | No. Only `toolCallId` + `params._meta.is_mcp_tool_approval`; match through the tracked tool call | answered [ran] |
| O-15 | `default` on this Linux host; `auto` is not even offered | answered for this host [ran]; a userns-capable host is open |

## Security findings

1. **Codex commands escape the process-group kill [ran].**
   - Each shell command runs in its own session. After cancel and a SIGKILL to the adapter's
     group, a grandchild kept running under PID 1.
   - The host needs a cgroup (systemd scope) or a kill of every process of the run uid on cancel
     and on exit.
2. **The Codex sandbox does not work on Ubuntu hosts that restrict unprivileged user namespaces
   [ran].** That includes this VPS.
   - In `workspace-write`, commands are blocked silently, with no tool call and no ask.
   - In `read-only`, they work only as escalations, which run **unsandboxed** once allowed.
   - On this box, Codex shell commands are either useless or unsandboxed. A network-off sandbox
     cannot be assumed.
3. **Project `.codex/` cannot be disabled by any per-run setting [ran + read].** The adapter
   forces `trusted` for the cwd and every extra directory. Stripping is the only control without
   root.
4. **The Codex refresh rotates the login [ran].** A run, even one hitting a 401 from a proxy,
   writes a new `auth.json`. A copy per run would fork the refresh token and could log the owner
   out. Use one writable file through symlinks.
5. **Codex's own log DB holds credential-shaped data [ran].**
   - The per-run `CODEX_HOME/logs_2.sqlite` held 96 JWT-shaped strings: whole JWTs, plus
     `__oailb` set-cookie values. Their content was not read.
   - Treat `CODEX_HOME` as secret (0700, run user only, removed with the run).
   - Spike 3 deleted these files.
6. **agy hands its whole environment to commands [ran].** So `GEMINI_API_KEY` is readable by
   every command. This is the `carriesRawCredential` case.
7. **agy repo hooks and MCP run without asking on Linux too [ran].** This holds with an untrusted
   per-run HOME.
8. **The Codex proxy route sends the owner's live ChatGPT access token and account id to the
   proxy [ran].** The proxy must be trusted and loopback-only.
9. **Claude account connectors attach by default with the subscription login [ran].** They also
   add `mcp-proxy.anthropic.com` to egress. One switch removes them.
10. **agy dials the default D-Bus session bus path even without `DBUS_SESSION_BUS_ADDRESS`
    [ran].** A run user should have no bus at `/run/user/<uid>/bus`.

## Surprises

1. Codex's `chatgpt_base_url` does not carry model traffic. Only plugins, accounts and apps MCP
   calls go there.
2. A Codex sandbox failure in `workspace-write` produces no ACP tool event at all. The model then
   reports "the sandbox blocked it". In C6 the model first refused to run anything after an
   earlier rejection, and it needed an explicit "request escalated permissions" prompt.
3. Claude's `session/new` succeeds with no login at all.
4. Claude's cost resets per process, which differs from spike 2's reading.
5. agy on Linux offers no `auto` mode at all on this host.
6. The real `~/.codex` gained session and sqlite state from the C1 "real `CODEX_HOME`" probe,
   which is normal use.

## Not verified

- **agy:**
  - token refresh and whether it rewrites the token file;
  - the API-key route, its hosts and its env leak;
  - `auto` on a userns-capable host;
  - the updater firing without the variable.
- **Codex:**
  - env passing to shell children (the echo never ran, because of the sandbox);
  - cancel in `workspace-write` with a working sandbox;
  - the MCP tool timeout above 200 s;
  - `/etc/codex/managed_config.toml` (needs root);
  - which of the 96 JWT-shaped log strings are credentials.
- **Claude:**
  - O-1;
  - connectors with a `setup-token` token;
  - a local `plugins` dir in practice;
  - compaction events in practice.
- **General:** a run as a separate OS user or in polvo's container.

## Spend

- **Claude:** about $0.013 API-equivalent (the sum of each process's last `usage_update.cost`),
  all on Haiku.
- **Codex:** about 507k tokens, mostly cache reads, almost all on `gpt-5.6-luna` low. One C2 turn
  ran on the default `gpt-6.2-sol[low]`.
- **agy:** about 291k tokens on `gemini-3.8-flash` low.
- **DeepAPI:** 16 web searches and about 25 scrapes. The lowest balance seen was about $10.82.

## Files

The scripts and redacted logs are left on the VPS in `/home/acpspike/spike/`:

- `lib.mjs` is the client.
- The probes are `c1`, `c2`, `c3`, `c5`, `c6*`, `a1`, `a2`, `a3`, `k1`, `k2` and `egress.mjs`,
  plus `proxy.mjs` and the `mcp-*.mjs` servers.
- `logs/` holds `raw-*.jsonl`, `summary-*.json` and `proxy-*`/`strace-*`.

A grep of logs and runs for token-shaped strings is clean after the Codex log DBs were deleted.
All per-run login links and copies (43) were removed, and no spike process is left running.
