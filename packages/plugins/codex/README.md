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
| `src/login.ts` | `codexLoginRecipe`: the ChatGPT sign-in from the plugins page (device code) |
| `src/pin.ts`, `src/lock.ts` | the npm recipe pin (`NpmPin` shape) with its manifest and lockfile |

## A run

- **Launch.** `/bin/sh -c <constant script> codex-launch <sign-in file> <kind> <node> <adapter entry>`.
  The script runs as the run user: it removes what in `CODEX_HOME` can start programs or steer the
  agent (`CODEX_HOME_CONTROL`: `config.toml`, `managed_config.toml`, `.env`, `AGENTS.md`,
  `AGENTS.override.md`, `instructions.md`, `hooks.json`, `hooks`, `rules`, `plugins`, `skills`,
  `prompts`, `auth.json`), links the sign-in, then execs `node <entry>`. A run's shell command can
  write in `CODEX_HOME`, and the next run would otherwise load it without asking.
- **A stored sign-in the run cannot read (#389).** `kind` is `space` for the space's stored login
  (with a `stateDir`), else `-`. Codex answers an `auth.json` that is missing or that the run's
  user cannot open exactly like no login (`-32000`, nothing on stderr; seen on Codex 0.171.0),
  while the plugin page, which looks at the stored file from the host, says signed in. So for
  `space` the script tests the file as the run's own user, where the run is (in a Sandcrab
  sandbox: its mounts, its uid and gid, no other groups), and when it cannot read it writes one
  stderr line (`SIGN_IN_UNREADABLE`): the file, `id -u`:`id -g`, `id -G`, and `ls -lnd` of the file
  and the two folders above it (owners and modes, never content). The run goes on; when Codex then
  says not signed in, the base reads that line (`auth.signInProblem`) and the card says Codex found
  no sign-in it could read for the space in the run, with what the run saw; the server log has it
  whole ("the run could not read its sign-in"). The run's user cannot tell a file never stored
  from one its sandbox hides (`-r` and `-e` both fail on an unsearchable folder), so the card
  covers both: first sign in or paste an API key if nobody has, then, if the page already says
  signed in, the file's owner or mode does not match the run user. When the run can read the file
  the script says so (`SIGN_IN_READABLE`), and a "not signed in" then means Codex refused the
  stored login (expired, revoked, refresh token used): the card says so and to sign in again
  (`SIGN_IN_REFUSED`), not the fresh-install sentence.
- **Refreshes reach the store (#389).** Codex 0.171.0 saves a refreshed ChatGPT login by following
  the link, writing a temp file beside its target and renaming it over the target, with its lock
  file (`auth.json.lock`) in the same folder (rust-v0.171.0 `login/src/auth/storage.rs`,
  `storage_file.rs`). The store folder `<stateDir>/codex/login` was polvo's 2750, so a run could
  not write there: the save failed after the token service had already rotated the refresh token,
  Codex retried with the used one, and answered `-32000`; the stored login was dead from then on
  while the page still said signed in. Reproduced with the real Codex against a rotating fake token
  service (`CODEX_REFRESH_TOKEN_URL_OVERRIDE`). Every run now makes that folder (`homes.make`)
  polvo's, 2770: the run's group writes there, and Codex's own lock and compare-and-save keep two
  runs of a space from losing each other's refresh. A sign-in leaves it 2750 again until the next
  run; an install from before this is mended by its next run.
- **Who can change the stored login.** Every run of the space, not only Codex's, runs as the same
  run user and group. Before, such a run could already read the stored login and rewrite it in place
  (it owns the file). With the folder 2770 it can now also delete it, rename another file (another
  ChatGPT account's login, say) over it, and plant files or links beside it. Another space's runs
  still cannot enter (`codex/` and the state folder are polvo's 2750 in the space's own group).
  Host-side code never follows what a run leaves there: the sign-in's copy sets owner and mode on
  its open file and stores nothing if its temp file was replaced by then
  (`engine/src/harness-login/file.ts`); the stored-login check, the health record and sign-out use
  `lstat`, `rm` and `find -P`. Under Sandcrab isolation the sandbox runs as the run's uid and gid
  with the state folder mounted read-write (`launcher-sandcrab/src/map.ts` `userOf`), so the group
  write works there too.
- **Folders.** HOME is `<runDir>/codex-user`, empty and removed with the run. `CODEX_HOME` is
  `<stateDir>/codex/home`, kept for resume (sessions, sqlite state, logs). Treat it as secret: its
  log database holds token-shaped strings (spike 3, finding 5). Without a `stateDir`, `CODEX_HOME`
  is `<runDir>/codex-home` and nothing survives the run.
- **Sign-in link.** `CODEX_HOME/auth.json` is a symlink, never a copy (Codex refreshes a ChatGPT
  login and rewrites it through the link). For the space's ChatGPT login it points at
  `<stateDir>/codex/login/auth.json`; for a development login at `<login home>/.codex/auth.json`;
  for an API key at `<runDir>/codex-login/auth.json`, where the adapter's API-key login is written
  and removed with the run, so a key taken off the settings page is not used again.
- **Skills.** The agent's skills reach Codex through the base (`skills: "extraRoot"`, see
  `@polvo/acp`'s README): a folder `<stateDir>/codex/skills/<hash>` the run can read and not
  change, given as a session folder; the adapter makes its `.agents/skills` a Codex skill root.
  Not `CODEX_HOME/skills`: the launch empties it each run and the runs of a space share it. Codex
  reads a skill with a shell command, so it asks the host like any other read (refused in a read
  run). Its own built-ins (`imagegen`, `openai-docs`, `skill-creator`, `skill-installer`) are
  extracted to `CODEX_HOME/skills/.system`; `skills.bundled.enabled = false` (every run's config,
  below) hides them from the model's list (probed). The ChatGPT account's remote plugins
  (`canva:*`, `pages:*`, `work-pets:*`, …) are downloaded into `CODEX_HOME/plugins/cache` each
  session and listed as skills; no setting found turns them off (probed on Codex 0.171.0,
  2026-11-26: `features.remote_plugin = false` and `features.plugins = false` both still
  downloaded and listed them).
- **Config.** Every run gets `CODEX_CONFIG` (JSON, no secret) = `CODEX_BASE_CONFIG`:
  `skills.bundled.enabled = false`, `allow_login_shell = false`, `features.shell_snapshot = false`
  and `developer_instructions` = `CODEX_SANDBOX_NOTE`. A standard run hit the same login shell
  (its PATH reset, so the build path was lost) and the same failed sandbox try as a computer run
  (probed), so the PATH settings and the note below apply to both. A computer run adds
  `shell_environment_policy` (`CODEX_COMPUTER_CONFIG`); a standard run keeps Codex's default
  command environment. No approval policy, sandbox or permission profile is set.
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
  `self` (`compaction_update`; its size after is the adapter's own recount, so `compacted` says
  `postTokensEstimated`) and `manualCompact` (a bare `/compact` prompt). No `untrusted` or `fork`. `autonomy`: yes, on the space's own sign-in (below).
- **Work without asking.** One switch, the agent's own "Work without asking"; there is no plugin
  setting for it (a leftover `ownLoginAutonomy` key in saved settings is ignored). Codex has no
  model-proxy route, so its sign-in (the space's ChatGPT login, or the API key) is in the run's
  environment: an agent working without asking can read and copy it, and the agent editor says so
  beside the switch. The engine's gate lets Codex runs work without asking and get the agent's
  computer without a proxy grant, only on the space's own sign-in or the stored key (a developer's
  login is refused); every other condition of the gate still holds. The run-env guard keeps a
  raw credential (a Claude key or login with no model proxy, a Cursor key, a developer's login)
  from overlapping it, but not another own sign-in: Codex and Antigravity runs on the space's own
  sign-ins start beside any run, so any run working without asking can read those
  (`packages/engine` README, the run-env guard). `approvals: auto` asks the
  engine's gate as Claude's does, for every agent on Codex: only a gate-approved run is answered
  without asking.
- **Computer runs** (`@polvo/acp`, "Computer runs"). HOME is the computer's (tool homes,
  `~/.gitconfig`), PATH the engine's (the agent's shims first), every engine variable passed
  unchanged; `CODEX_HOME` stays the space's state folder, so a `~/.codex` there is never read. The
  launch is `/bin/sh` (the control-file step) with node from the build path (`hostBins`) and the
  adapter from `/opt/polvo-harness`. `CODEX_CONFIG` = `CODEX_COMPUTER_CONFIG`, the base config
  plus `shell_environment_policy` inherit all, default excludes off, `CODEX_API_KEY` and
  `OPENAI_API_KEY` excluded. Probed on adapter 2.12.0 (2026-11-26, variable names only): an
  escalated command saw `*_TOKEN*`, `*_KEY*` and `*_SECRET*` names with and without it, and
  `exclude` dropped the excluded name; pinned so a later default cannot cut the computer's
  variables. The mode stays `read-only`; every escalation is answered by the host (allow_once and
  a note for a gate-approved run).
  - **PATH.** `allow_login_shell = false` and `features.shell_snapshot = false`. By default Codex
    runs each command in a login shell and sources a snapshot it took of a login shell at session
    start, so the image's `/etc/profile` (Debian resets PATH there) replaced the engine's PATH and
    `gh` was "command not found". Probed on adapter 2.12.0 / Codex 0.171.0 (2026-11-26, a
    `.profile` that resets PATH, a fake `gh` first on the adapter's PATH): default and snapshot-off
    alone, the profile's PATH; login shell off, the adapter's PATH after only Codex's own helper
    folders (`rg`, `apply_patch`, its sandbox helper), `gh` the shim.
  - **Sandbox note.** Codex's sandbox (bwrap) cannot start under polvo, so a command tried in it
    first fails and is run again escalated, and the model tends to report "the sandbox failed".
    `developer_instructions` (`CODEX_SANDBOX_NOTE`, before polvo's own instructions) asks the model
    to request escalation from the first attempt; probed, it did: one host request per command, no
    failed try. It is text only: no approval policy, sandbox or permission profile changes, and a
    model that ignores it falls back to the failed try and the escalation. Not found: a Codex
    setting that skips the sandbox and still asks for every command. `agent-full-access` never asks;
    `features.use_legacy_landlock` panics in `read-only` ("filesystem-restricted execution requires
    bubblewrap"); a working sandbox would run read-only commands without asking the host.

## Sign-in

| | How | Billing |
| --- | --- | --- |
| API key (the `apiKey` secret) | `CODEX_API_KEY` plus `DEFAULT_AUTH_REQUEST={"methodId":"api-key"}` in the adapter's env; the adapter logs in with it when a session finds no login. Wins over a ChatGPT sign-in when set | always metered |
| ChatGPT, signed in from the plugins page (`space`) | `<stateDir>/codex/login/auth.json`, linked | as declared (subscription allowed) |
| Development (`POLVO_ISOLATION=none`) | the owner's own `codex login`: `~/.codex/auth.json`, linked | as declared (subscription allowed) |

The ChatGPT sign-in is `codexLoginRecipe({ node })`, a file recipe for the engine's
`createHarnessLogin` (engine README, "Harness sign-in"):

- It runs `node <node_modules>/@openai/codex/bin/codex.js -c cli_auth_credentials_store="file"
  login --device-auth` (the CLI the adapter bundles, found from the adapter's entry,
  `codexCliOf`) through a constant `/bin/sh` step that makes `CODEX_HOME=<sign-in HOME>/codex-home`
  first (Codex refuses a missing one). The env is built from nothing: PATH, HOME, TMPDIR, no
  colours, the egress proxy. Hosts: `auth.openai.com`.
- Codex prints `https://auth.openai.com/codex/device` and a one-time code (`XXXX-XXXXX`, valid 15
  minutes). The owner opens the link and types the code there; nothing is pasted back.
- Done when `codex-home/auth.json` is there. The engine moves it to `<stateDir>/codex/login/auth.json`,
  the space's run user's, 0600, in polvo-owned folders: a run reads it through the link, and
  Codex's refresh renames a new file over it from the store folder, which each run makes its
  group's to write (2770, above). polvo never reads it.
- **Health.** The probe has no run user and no state folder, so it cannot open the stored login.
  A run that finds Codex refusing it (or unable to read it) is remembered against that very file
  (`ctx.data`, inode and change time; `AcpPluginOptions.onSignIn`): until a sign-in replaces the
  file or a run is accepted, the health check is `unavailable` with `SIGN_IN_REFUSED_HEALTH`
  ("Sign in again with ChatGPT on this page").
- **Sign-out** (the plugins page) removes the stored `auth.json` and also empties and removes the
  space's persistent `CODEX_HOME` (`<stateDir>/codex/home`, `CODEX_HOME_STATE`, the recipe's
  `signOutRemoves`): its log database holds token-shaped strings (review M3). The store folder
  (`CODEX_LOGIN_DIR`) goes the same way: runs leave Codex's lock there, and a refresh cut short
  its temp file. It is emptied as the
  run user, then by polvo without following a link, then `rmdir`. Codex conversations go with it:
  a chat continued after sign-out starts a new Codex conversation.
- Seen for real (0.171.0, cancelled before the code was used): the output, the code's shape, no
  TTY needed, the config flag accepted. Not seen: a finished login (the file it writes is taken
  from spike 3, C1) and the hosts of the token exchange.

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
leave a command running until it ends by itself.** The health message says which applies, in
production too (`CANCEL_WITH_RUN_USER`, review L4): in a busy space the last run may end late.

## Registration

Registered in `apps/api/src/plugins/registry.ts`:

- `codexPlugin` (id `codex`), harness id `codex`.
- `CODEX_PIN` for `npmRecipe` (recipe id `codex`, plugin `codex`); no `omitOptional` (the Codex
  platform builds are optional packages).
- Host env: `POLVO_CODEX_BIN` (the adapter's `dist/index.js`), `POLVO_BUILD_PATH` (where `node` is).
- Login recipe: `codexLoginRecipe({ node })` (`node`: the node the API runs on). Its `bin` is
  `harnessInstaller.binPath("codex")`, the adapter's entry; that file must pass the engine's
  `X_OK` check.

## Checked against

`@agentclientprotocol/codex-acp` 2.12.0 bundling `@openai/codex` 0.171.0: spike 3, the probes
below (a probe client, not polvo), and the owner's live check of the flow through polvo on
2026-11-26. The tests run the kernel's scripted ACP agent.

Skills (2026-11-26, Codex 0.171.0, adapter 2.12.0, a probe client in read-only mode): a skill in
`<additional directory>/.agents/skills` was listed, read (after an escalation the client allowed)
and followed, on new and on resume; dropped on a later resume, it was gone. Codex also lists
`CODEX_HOME/skills`, `$HOME/.agents/skills` and the checkout's `.agents/skills` (the last is not a
control file here).

Not verified against the real adapter: the API-key login through `DEFAULT_AUTH_REQUEST`, whether it
writes through the `auth.json` link, and its egress hosts (`api.openai.com` is assumed); that Codex
recreates the removed `plugins/` and `skills/` cleanly; the `/bin/sh` launch step in the container;
the dropped warning lines in a real reply; the tool-call shapes for edit, read, search and fetch
(read from the adapter's source, not recorded).

## Tests

`pnpm --filter @polvo/plugin-codex test`: harness and plugin conformance, the launch and layout,
the removal of control files, the mode and model, the answers to Codex's requests, the pin.
