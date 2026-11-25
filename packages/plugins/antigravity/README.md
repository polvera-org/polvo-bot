# @polvo/plugin-antigravity

Google's Antigravity CLI as a harness: `agy acp` (the Agent Client Protocol over stdio) behind
harness contract v2, through `@polvo/acp`. The plugin is a profile (`src/profile.ts`), a pin and
an install recipe (`src/pin.ts`, `src/recipe.ts`), a curated model list (`src/models.ts`) and the
plugin object (`src/plugin.ts`). Imports `@polvo/acp`, `@polvo/kernel`, `@polvo/base` and node
builtins. The design is `docs/plans/acp.design.md`; the facts are from
`docs/research/acp-spike-2.md` (including "Antigravity gate (spike 3a)") and
`docs/research/acp-spike-3.md`, which wins where they differ.

```ts
import { antigravityPlugin, ANTIGRAVITY_CLI_PIN, antigravityRecipe } from "@polvo/plugin-antigravity";
```

**Not registered anywhere yet**, and `defaultEnabled: false`. The `wiring` step adds it to
`apps/api/src/plugins/registry.ts`.

## What was run for real, and what was not

The plugin itself has never run against the real `agy`. Its tests run the kernel's scripted
agent (`fake-acp.mjs`) with agy's message shapes copied from spike 3's logs (`test/support.ts`).

Run for real on 25 November 2026, outside the test suite, on a Linux x64 VPS:

| What | Result |
| --- | --- |
| Download of the pinned x64 tarball | sha256 equal to the pin; one entry, `antigravity` (278 MB); its sha256 equal to the pin |
| `antigravity --version`, as `nobody`, empty HOME, no network rules | prints `1.5.17`, exit 0, writes nothing in HOME |
| `agy --help`, `agy help acp` | `acp` takes `--gemini-dir`, `--login` ("Log in with Google interactively, then exit"), `--disable-telemetry`; there is no `login` subcommand |

Everything the profile does in a session (`default` mode asks for everything, the persona in
`_meta`, a refusal ending the turn with no text, MCP tool names, `--gemini-dir` with the token
file, conversations surviving through a symlink, the four hosts) was seen in spikes 2 and 3 with
a raw client, not through this plugin.

Not verified at all: the API-key route (does agy pick `GEMINI_API_KEY` up without an
`authenticate` call, and which hosts it reaches); the persona sent on `session/resume` and
`session/load` (spikes sent it on `session/new` only); a token refresh and whether it rewrites the
token file; `--login` (whether it prints a link and takes a pasted code); `auto` mode on a host
where agy's terminal sandbox works; the arm64 tarball's layout.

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

- **Modes.** `default` for read and edit runs alike: it asks before every command, every write
  outside the folder and every tool call. `auto` is forbidden: where agy's terminal sandbox works
  it may be the starting mode, and hardening moves it back or refuses the run.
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

### Control files

agy reads `.agents/` (hooks, MCP servers, rules, skills, agents, plugins) and
`.gemini/config.json` (a personal customizations folder) from the run's folder, each parent up to
the checkout root and every extra folder, and runs hooks and MCP servers without asking, trusted
workspace or not. Nothing switches that off, so the base removes both before every run. A
repository that commits them sees them deleted in the run's checkout. `AGENTS.md` and `GEMINI.md`
stay: they steer the agent and run nothing.

### Hosts

`daily-cloudcode-pa.googleapis.com`, `aicode.googleapis.com`, `www.googleapis.com` and
`lh3.googleusercontent.com` were reached by a turn with the Google sign-in (spike 3).
`generativelanguage.googleapis.com` is the Gemini API's documented host, for the API key; not
seen.

## Sign-in

Three ways, tried in this order for each run:

1. **Gemini API key** (setting `apiKey`). It travels as `GEMINI_API_KEY` in agy's environment.
   **agy passes its whole environment to every command it runs** (spike 3, A4), so the agent can
   read the key. Billed per use, whatever the billing setting says.
2. **Development** (`POLVO_ISOLATION=none`): the developer's own login under `HOME`.
3. **The space's Google sign-in**: one token file,
   `<stateDir>/antigravity/signin/antigravity-oauth-token`. The billing setting defaults to
   subscription for it.

For 2 and 3 a run needs a link, made in its gemini dir, from
`antigravity-cli/antigravity-oauth-token` to that one file, so a refresh lands where the next run
reads it (on macOS, a link `Library/Keychains` in the run's HOME instead, where agy keeps its
sign-in). Conversations need a link too: `antigravity-cli/conversations` to
`<stateDir>/antigravity/conversations`, for `session/load` in a later run. The profile lists them
(`antigravityLinks`), **but `@polvo/acp` cannot make links yet**. Until it can, only the API key
signs in, and a conversation does not survive its run (a resume finds no session and the engine
starts a fresh chat).

How the owner signs in with Google is open. `agy acp --login --gemini-dir <dir>` is agy's own
sign-in; it would leave the token file in `<dir>/antigravity-cli/`. The engine's in-app sign-in
(`HarnessLoginRecipe`) reads a token the CLI prints, which agy does not do, so it does not fit as
it is.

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
`approvals` (`ask`, the default: a card for everything agy asks; `auto`: polvo approves and notes
each, only for runs with their own user, otherwise it asks), and the billing fields (default
subscription).

| Host variable | Use |
| --- | --- |
| `POLVO_ISOLATION=none` | development: the developer's own login under `HOME` |
| `HOME`, `USER` | that developer; read only with `POLVO_ISOLATION=none` |
| `POLVO_ANTIGRAVITY_BIN` | the installed `agy`, overridden by `binaryPath` |

Capabilities: resume, tools, usage, text deltas, context usage, extra folders, permission prompts;
cost `none`, compaction `engine`, no images, no hard budget. No `untrusted`, `fork` or `autonomy`:
untrusted runs, forks and the engine's "work without asking" gate are not offered on agy.

## Tests

`pnpm --filter @polvo/plugin-antigravity test`. `test/conformance.test.ts`: the kernel's harness
and plugin conformance suites. `test/profile.test.ts`: launch and env, folders and links, the
persona, hardening, the MCP server, the strip, cards, app tools, a refusal. `test/recipe.test.ts`:
the recipe on a tarball made in the test.
