# @polvo/plugin-antigravity

Google's Antigravity CLI as a harness: `agy acp` (the Agent Client Protocol over stdio) behind
harness contract v2, through `@polvo/acp`. The plugin is a profile (`src/profile.ts`), a pin and
an install recipe (`src/pin.ts`, `src/recipe.ts`), a curated model list (`src/models.ts`), the
Google sign-in recipe (`src/login.ts`) and the plugin object (`src/plugin.ts`). Imports
`@polvo/acp`, `@polvo/kernel`, `@polvo/base` and node
builtins. The design is `docs/plans/acp.design.md`; the facts are from
`docs/research/acp-spike-2.md` (including "Antigravity gate (spike 3a)") and
`docs/research/acp-spike-3.md`, which wins where they differ.

```ts
import { antigravityPlugin, ANTIGRAVITY_CLI_PIN, antigravityRecipe } from "@polvo/plugin-antigravity";
```

Registered in `apps/api/src/plugins/registry.ts` (the plugin, `antigravityRecipe` and
`antigravityLoginRecipe`), with `defaultEnabled: false`: the owner switches it on.

## What was run for real, and what was not

The tests run the kernel's scripted agent (`fake-acp.mjs`) with agy's message shapes copied from
spike 3's logs (`test/support.ts`). The owner's live check of the flow ran agy through polvo on
2026-11-26 (the `oauth2.googleapis.com` refresh below was seen there); the probes of skills and
computer runs below used a probe client launched as polvo launches agy, not polvo itself.

Run for real on 25 November 2026, outside the test suite, on a Linux x64 VPS:

| What | Result |
| --- | --- |
| Download of the pinned x64 tarball | sha256 equal to the pin; one entry, `antigravity` (278 MB); its sha256 equal to the pin |
| `antigravity --version`, as `nobody`, empty HOME, no network rules | prints `1.5.17`, exit 0, writes nothing in HOME |
| `agy --help`, `agy help acp` | `acp` takes `--gemini-dir`, `--login` ("Log in with Google interactively, then exit"), `--disable-telemetry`; there is no `login` subcommand |
| `agy acp --login --gemini-dir <empty dir>`, stdin a pipe, no login completed | prints a Google link (`redirect_uri=https://antigravity.google/oauth-callback`, a `state`, PKCE) and "Then paste the authorization code, or the full URL of the page you land on, and press Enter:"; stdin closed → "login cancelled", exit 1; a made-up code → "couldn't log in: token exchange failed: …", exit 1. No TTY needed |

Everything the profile does in a session (`default` mode asks for commands, outside writes and
tool calls, the persona in
`_meta`, a refusal ending the turn with no text, MCP tool names, `--gemini-dir` with the token
file, conversations surviving through a symlink, the four hosts) was seen in spikes 2 and 3 with
a raw client, not through this plugin.

Not verified at all: the API-key route (does agy pick `GEMINI_API_KEY` up without an
`authenticate` call, and which hosts it reaches); the persona sent on `session/resume` and
`session/load` (spikes sent it on `session/new` only); a token refresh and whether it rewrites the
token file in place (if agy replaces it instead, the refresh stays in the run and the next run
refreshes again from the stored file); a `--login` taken to the end (the file it writes is taken
from spike 3, A1; the hosts after the token exchange); `auto` mode on a host where agy's terminal
sandbox works; the arm64 tarball's layout.

## A run

`<agy> acp --gemini-dir <runDir>/agy-gemini`, with `HOME=<runDir>/agy-home` (empty) and
`AGY_CLI_DISABLE_AUTO_UPDATE=true` (only that exact value turns the updater off). Both folders
belong to the run and go with it, so nothing from a user-level `~/.gemini` (GEMINI.md, MCP
servers, skills, settings) reaches the agent, and nothing it writes there reaches the next run.
`--disable-telemetry` exists but was never run, so it is not passed.

Then, per the base: `session/new` (or `session/resume`) with polvo's MCP server over HTTP (agy
does not advertise HTTP, it works) and the persona as
`_meta.antigravity.systemPrompt.append` (agy ignores the standard `systemPrompt`), the same bytes
on new and resume; `session/set_mode default`, checked; the model set again on every run (a load
resets it to agy's default); one `session/prompt`.

- **Modes.** `default` for every run: it asks before every command, every write outside the folder
  and every tool call. **A change to a file inside the folder is not asked**: it never reaches
  `session/request_permission`, so neither the owner nor polvo's rules see it, in `ask` mode too.
  `auto` is forbidden: where agy's terminal sandbox works it may be the starting mode, and
  hardening moves it back or refuses the run.
- **No read-only runs** (review H2). Nothing can hold agy read-only, so a run with
  `permission: "read"` is refused before agy starts (`ANTIGRAVITY_NO_READ_ONLY`, never retried),
  and the health line says so. The harness reports `capabilities.unaskedWrites`, so the engine
  asks agy no conversation summary or hand-over (it uses the transcript instead). The one ask it
  makes is the commit and pull request writeup: a summary run with `permission: "edit"`, which
  starts (`purpose: "summary"`: no polvo tools, no skills, the `default` mode), and whose every
  request is refused without a card, whatever `approvals` says. The engine compares the folder
  before and after it and puts back what it changed (the engine README, `runs.ask`).
- **Unasked changes are watched** (the profile's `unaskedWrites`): a reported file change (edit,
  delete, move) whose path (`Path`, locations or diff) names `.agents` or `.gemini/config.json`
  ends the run, never retried. The file's content, `toolSummary` and the title are never matched,
  so writing about `.agents/` in a README is fine; commands are asked and checked on the request. agy reports the call when it runs it, so the write may already be done; the next
  run's strip removes it.
- **polvo's tools** arrive as `Run mcp_polvo_<tool>`, kind `other`, with `name: mcp_polvo_<tool>`
  and no marker; matched by name. agy gives up on an MCP call after 3 minutes, so
  `toolCallHoldMs` is 110 s.
- **A refusal** makes agy end the turn at once with no text; the base answers `Stopped: <why>`,
  `ok`, and the session goes on.
- **Cards** carry agy's own tool name (`run_command`, `write_file`, `mcp_polvo_…`) and polvo's
  keys where agy's are known: `CommandLine` → `command`, `Path` → `file_path`, `toolSummary` →
  `description`. Anything else carries agy's raw input.
- **No cost, no tool output.** `usage_update` has `used` and `size` only, and the engine
  estimates the cost. Tool updates carry no output for reads and MCP calls.
- **Compaction** is the engine's (a summary and a new conversation).
- **Web search does not ask.** agy's built-in search runs without a permission request, and a
  run with network off cannot remove it. The run's egress allowlist is what stops it.

### Skills

The agent's skills reach agy through the base (`skills: "extraRoot"`, see `@polvo/acp`'s README):
a folder `<stateDir>/antigravity/skills/<hash>` the run can read and not change, given as a
session folder; agy reads its `.agents/skills`. Probed 2026-11-26 on 1.5.17: listed, read without
a permission request and followed, on new and on resume; dropped on a later resume, gone. agy also
reads `skills/`, `config/skills/` and `antigravity-cli/skills/` in its `--gemini-dir` (not used:
the run can write there; a `~/.gemini` in HOME is not read). Its six built-ins
(`agy-customizations`, `antigravity-guide`, `conversations`, `run-workflow`, `swarm_monitor`,
`swarm_pane`) are written to `<gemini dir>/antigravity-cli/builtin/skills` each run and still
listed. They cannot be cleanly turned off: probed on 1.5.17 (2026-11-26),
`includeDefaultCustomizations: false` in `antigravity-cli/settings.json` and the matching
command-line flag both had no effect, and all six were still listed. Two workarounds were tried
and not adopted: a custom main agent (`--agent`, its file in the gemini dir's `config/agents/`),
and a plain file at `antigravity-cli/builtin` so agy cannot write its built-ins there.

### Control files

agy reads `.agents/` (hooks, MCP servers, rules, skills, agents, plugins) and
`.gemini/config.json` (a personal customizations folder) from the run's folder, each parent up to
the checkout root and every extra folder, and runs hooks and MCP servers without asking, trusted
workspace or not. Nothing switches that off, so the base removes both before every run. A
repository that commits them sees them deleted in the run's checkout. `AGENTS.md` and `GEMINI.md`
stay: they steer the agent and run nothing.

The run's folder is closed to the agent's calls, with one exception (`readableInRun`, #548): the
`read` tool may open one file of the results agy's own tools saved under
`agy-gemini/antigravity-cli/brain`, when its path lands there with every link followed. Writing
there, a search, any command that names the run's folder (`cat` too), and any other file of the
run's folder, the sign-in link included, stay refused.

### Hosts

`daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com`, `www.googleapis.com` and
`lh3.googleusercontent.com` were reached by a turn with the Google sign-in (spike 3).
`generativelanguage.googleapis.com` is the Gemini API's documented host, for the API key; not
seen. `oauth2.googleapis.com` is where agy refreshes an expired Google sign-in at the start of a
run: without it the refresh is refused and the run fails as "not signed in" (seen live).
`play.googleapis.com`, which agy also tries, stays refused: nothing shows a run needs it.

## Sign-in

Three ways, tried in this order for each run:

1. **Gemini API key** (setting `apiKey`). It travels as `GEMINI_API_KEY` in agy's environment.
   **agy passes its whole environment to every command it runs** (spike 3, A4), so the agent can
   read the key. Billed per use, whatever the billing setting says.
2. **Development** (`POLVO_ISOLATION=none`): the developer's own login under `HOME`.
3. **The space's Google sign-in**: one token file,
   `<stateDir>/antigravity/signin/antigravity-oauth-token`. The billing setting defaults to
   subscription for it.

For 2 and 3 a run gets a link, made in its gemini dir by `@polvo/acp` (the profile's `links`,
`antigravityLinks`), from `antigravity-cli/antigravity-oauth-token` to that one file, so a refresh
written in place lands where the next run reads it (on macOS, also a link `Library/Keychains` in
the run's HOME, where agy keeps a development sign-in). Every run with a state folder also links
`antigravity-cli/conversations` to `<stateDir>/antigravity/conversations`, so `session/load`
finds the chat in a later run.

The Google sign-in from the plugins page is `antigravityLoginRecipe`, a file recipe for the
engine's `createHarnessLogin` (engine README, "Harness sign-in"):

- It runs `<agy> acp --login --gemini-dir <sign-in HOME>` with an env built from nothing (PATH,
  HOME, TMPDIR, `AGY_CLI_DISABLE_AUTO_UPDATE=true`, the egress proxy). Hosts:
  `oauth2.googleapis.com` (the token exchange, in the binary), `www.googleapis.com` and
  `daily-cloudcode-pa.googleapis.com` (read, not seen).
- The owner gets agy's Google link (checked: Google's consent page, agy's callback, a `state`),
  signs in, and pastes back the code or the whole address Google sent them to. An address must be
  `https://antigravity.google/oauth-callback` with this link's `state`; it is typed whole, then
  Enter (a pipe: `\n`).
- Done when `antigravity-cli/antigravity-oauth-token` is in the sign-in HOME. The engine moves it
  to `<stateDir>/antigravity/signin/antigravity-oauth-token` (`ANTIGRAVITY_LOGIN_STORE`), the
  space's run user's, 0600, in polvo-owned 2750 folders. polvo never reads it.
- **Sign-out** (the plugins page) removes that token file only. The conversations
  (`<stateDir>/antigravity/conversations`) are kept, so a chat can go on after signing in again;
  they hold the chats' text, not the sign-in.

Whatever signs in, the token file is readable by the agent: it runs as the user that must
read and refresh it.

## Install

`antigravityRecipe(ANTIGRAVITY_CLI_PIN, { failure })` has the shape of the engine's
`HarnessRecipe` (a plugin does not import the engine, so `apps/api` passes
`(kind, message) => new InstallFailure(kind, message)`). It downloads the pinned build's tarball
from `storage.googleapis.com`, checks its SHA-256, unpacks the one file `antigravity`, checks its
SHA-256 too, and installs it as `agy`, 0755. The installer then makes the tree 0755 and polvo's:
a run user can run `agy` but not replace it, so agy's updater cannot either. The engine's
`--version` check expects exactly `1.5.17`.

The manifest agy's install script reads (`ANTIGRAVITY_MANIFESTS`) names the latest build only,
so it is how a new pin is found, not read at install time. A new pin: read
`<ANTIGRAVITY_MANIFESTS>/linux_amd64.json` and `linux_arm64.json`, download both tarballs, check
them against the manifest's sha512, then record the version, the build id from the URL, and the
SHA-256 of each tarball and of the binary inside.

## Settings

`binaryPath` (absolute path to `agy`; empty: `POLVO_ANTIGRAVITY_BIN`), `apiKey` (secret),
`approvals` (`ask`, the default: a card for everything agy asks, which is commands, writes
outside the folder and tool calls, never edits inside it; `auto`: every agent on agy works without
asking when the engine's gate says yes, see below; otherwise it asks), and the billing fields
(default subscription).

| Host variable | Use |
| --- | --- |
| `POLVO_ISOLATION=none` | development: the developer's own login under `HOME` |
| `HOME`, `USER` | that developer; read only with `POLVO_ISOLATION=none` |
| `POLVO_ANTIGRAVITY_BIN` | the installed `agy`, overridden by `binaryPath` |

Capabilities: resume, tools, usage, text deltas, context usage, extra folders, host-answered prompts
(`hostPrompts`; no MCP `permission` tool);
cost `none`, compaction `engine`, no images, no hard budget. No `untrusted` or `fork`.
`autonomy`: yes, on the space's own sign-in.

**Work without asking.** One switch, the agent's own "Work without asking"; there is no plugin
setting for it (a leftover `ownLoginAutonomy` key in saved settings is ignored). agy has no
model-proxy route: the Google sign-in (a token file linked into the run) or the Gemini API key (in
its env, which agy hands to every command) is within the agent's reach, so an agent working
without asking can read and copy it, and the agent editor says so beside the switch. The engine's
gate lets agy runs work without asking and get the agent's computer without a proxy grant, only on
the space's own sign-in or the stored key (every other condition still holds). The run-env
guard keeps a raw credential (a Claude key or login with no model proxy, a Cursor key, a
developer's login) from overlapping it, but not another own sign-in: Codex and Antigravity runs
on the space's own sign-ins start beside any run, so any run working without asking can read
those (`packages/engine` README). `approvals: auto` asks the same gate for every
agent on agy: only a gate-approved run is answered without asking.

**Computer runs** (`@polvo/acp`, "Computer runs"). HOME is the computer's and every engine
variable reaches agy unchanged (agy passes its whole env to commands, spike 3 A4); `--gemini-dir`
stays the run's own folder with the sign-in and conversation links. Probed on agy 1.5.17
(2026-11-26, throwaway HOME): a `GEMINI.md` and a `config/mcp_config.json` planted in
`$HOME/.gemini` did nothing (no marker in the reply, no MCP process); the same files in the
`--gemini-dir` steered the reply and started the MCP command. A `settings.json` there has no
observable effect either way, so it is untested. agy comes from `/opt/polvo-harness`, with no host
artifact. A read run is still refused, and a reported change to `.agents/` or
`.gemini/config.json` still ends the run.

## Tests

`pnpm --filter @polvo/plugin-antigravity test`. `test/conformance.test.ts`: the kernel's harness
and plugin conformance suites. `test/profile.test.ts`: launch and env, folders and links, the
persona, hardening, the MCP server, the strip, cards, app tools, a refusal. `test/recipe.test.ts`:
the recipe on a tarball made in the test.
