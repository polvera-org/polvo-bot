# @polvo/plugin-codex

The Codex harness plugin. It runs agents on OpenAI's Codex through the pinned ACP adapter
`@agentclientprotocol/codex-acp`, on the ACP base (`@polvo/acp`): the plugin is a profile
(`src/profile.ts`) plus a manifest (`src/plugin.ts`). The design is `docs/plans/acp.design.md`;
what was run for real is `docs/research/acp-spike-3.md`. Off by default (`defaultEnabled: false`).

| File | What |
| --- | --- |
| `src/plugin.ts` | manifest, settings, facts, health, the sign-in lender, `harnessFor` |
| `src/profile.ts` | the `AcpProfile`: launch, per-run layout, modes, tool names, sign-in env |
| `src/models.ts` | the model list (the adapter's `model` option values) |
| `src/pin.ts`, `src/lock.ts` | the npm recipe pin (`NpmPin` shape) with its manifest and lockfile |

## A run

- **Launch.** `/bin/sh -c <constant script> codex-launch <sign-in file> <node> <adapter entry>`.
  The script runs as the run user: it removes what in `CODEX_HOME` can start programs or steer the
  agent (`CODEX_HOME_CONTROL`: `config.toml`, `managed_config.toml`, `.env`, `AGENTS.md`,
  `AGENTS.override.md`, `instructions.md`, `hooks.json`, `hooks`, `rules`, `plugins`, `skills`,
  `prompts`, `auth.json`), links the sign-in, then execs `node <entry>`. A run's shell command can
  write in `CODEX_HOME`, and the next run would otherwise load it without asking.
- **Folders.** HOME is `<runDir>/codex-user`, empty and removed with the run. `CODEX_HOME` is
  `<stateDir>/codex/home`, kept for resume (sessions, sqlite state, logs). Treat it as secret: its
  log database holds token-shaped strings (spike 3, finding 5). Without a `stateDir`, `CODEX_HOME`
  is `<runDir>/codex-home` and nothing survives the run.
- **Sign-in link.** `CODEX_HOME/auth.json` is a symlink, never a copy (Codex refreshes a ChatGPT
  login and rewrites it through the link). For a login it points at `<login home>/.codex/auth.json`;
  for an API key at `<runDir>/codex-login/auth.json`, where the adapter's API-key login is written
  and removed with the run, so a key taken off the settings page is not used again.
- **`.codex/`** is removed from the run's folder and every extra folder before each run
  (`controlFiles`; the adapter forces `trusted` on them, so no setting stops it, spike 3 C2).
- **Mode.** Always `read-only` (`INITIAL_AGENT_MODE` and `session/set_mode` after new, resume and
  load), for read and edit runs alike. Codex's own sandbox (bwrap) needs user namespaces a run user
  does not get, so every write and every command arrives as an escalation the host answers; polvo's
  read/edit is enforced by those answers (a read run refuses changes and commands). `agent`,
  `agent-full-access` and `workspace-write` are forbidden: seeing one is fatal. An allowed command
  runs unsandboxed, as the run user.
- **Model.** `session/set_config_option` `model`, sent again after a load. Reasoning effort is left
  at the model's default. The adapter's "This session was recorded with model …" and "Falling back
  from WebSockets …" lines are dropped from the reply.
- **polvo's tools.** One HTTP MCP server, the bearer in `session/new` only. Codex's approval for an
  MCP tool carries only the call id; the base merges it with the earlier `tool_call`, whose
  `rawInput {server, tool}` and `_meta.is_mcp_tool_call` name it. `mcp.polvo.<tool>` is a polvo tool
  (`origin: "app"`); another server's tool is asked about as `mcp.<server>.<tool>`.
- **Cards.** Tool names by kind: `shell` (`command`), `edit` (`file_path`), `read` (`file_path`),
  `search` (`query`), `fetch` (`url`). The exec-policy amendment ("don't ask again") is never picked.
- **Cost.** None reported (`cost: "none"`): the engine estimates. Models are unpriced. Compaction:
  `engine`. No `untrusted`, `fork` or `autonomy`.

## Sign-in

| | How | Billing |
| --- | --- | --- |
| API key (the `apiKey` secret) | `CODEX_API_KEY` plus `DEFAULT_AUTH_REQUEST={"methodId":"api-key"}` in the adapter's env; the adapter logs in with it when a session finds no login | always metered |
| Development (`POLVO_ISOLATION=none`) | the owner's own `codex login`: `~/.codex/auth.json`, linked | as declared (subscription allowed) |

A ChatGPT login on the server is not offered yet. The engine's sign-in machinery
(`packages/engine/src/harness-login`) expects a CLI that prints a link, takes a pasted code and
prints a token; Codex's device login prints a link and a one-time code to type on OpenAI's page,
and leaves a file (`auth.json`) rather than a token. Fitting it needs an engine change: the login
view showing a code, and the sign-in ending by moving the file into the space's
`<stateDir>/codex/login/` for this plugin to link.

The key is in the adapter's environment, so a command the agent runs can read it (the engine's
`carriesRawCredential` case).

## Model proxy

None. With a ChatGPT login Codex's provider route (`requires_openai_auth: true`) sends the owner's
own token to the proxy, so the run holds the credential anyway; the proxy's per-run token has no
place to travel except `CODEX_CONFIG`, which the adapter logs and partly puts on argv. A run
therefore carries its sign-in, and the engine's run-env guard treats it as such.

## Cancel

Codex runs each shell command in a session of its own, so the kernel's process-group kill does not
reach it (spike 3, C6). With a run user, the engine stops every process of that user when the
space's last run has ended (`runs/autonomy.ts`, review N2), so a command left by a cancelled run
lives at most until then. **In development (no run user) nothing stops it: a cancelled run can
leave a command running until it ends by itself.** The health message says so there.

## For the wiring step

- `codexPlugin` (id `codex`), harness id `codex`.
- `CODEX_PIN` for `npmRecipe` (recipe id `codex`, plugin `codex`); no `omitOptional` (the Codex
  platform builds are optional packages).
- Host env: `POLVO_CODEX_BIN` (the adapter's `dist/index.js`), `POLVO_BUILD_PATH` (where `node` is).
- No login recipe (see Sign-in).

## Checked against

`@agentclientprotocol/codex-acp` 2.12.0 bundling `@openai/codex` 0.171.0, in spike 3 only. The
tests run the kernel's scripted ACP agent; nothing here has run the real adapter.

Not verified against the real adapter: the API-key login through `DEFAULT_AUTH_REQUEST`, whether it
writes through the `auth.json` link, and its egress hosts (`api.openai.com` is assumed); that Codex
recreates the removed `plugins/` and `skills/` cleanly; the `/bin/sh` launch step in the container;
the dropped warning lines in a real reply; the tool-call shapes for edit, read, search and fetch
(read from the adapter's source, not recorded).

## Tests

`pnpm --filter @polvo/plugin-codex test`: harness and plugin conformance, the launch and layout,
the removal of control files, the mode and model, the answers to Codex's requests, the pin.
