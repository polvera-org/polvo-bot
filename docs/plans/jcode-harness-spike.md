# jcode as a harness plugin: spike

Date: 2026-12-02. A read-only spike of 30 to 45 minutes. No code was run: jcode was not installed
anywhere, and nothing here was tested against a live jcode. Every jcode fact below comes from its
docs and source as read on 2026-12-02 (sources at the end).

Status tags: **Verified** (read in a primary source), **Inferred** (reasoned from verified
facts), **Unknown** (needs a test or a source we did not reach).

## Verdict

**Not yet.** A minimal opt-in plugin is possible, but jcode cannot be the default harness today,
for two protocol gaps and one policy problem:

1. Its ACP adapter never asks the host before running a tool, so polvo's ask/auto approvals and
   read-only runs have nothing to hook into.
2. It ignores the MCP servers a host passes in `session/new`, so polvo's tools (delegation,
   memory, the tool proxy) would not reach the agent.
3. Its Claude subscription login is a third-party client using a subscription token, which
   Anthropic's current terms do not permit.

jcode's speed is real on paper but buys little here: polvo starts one process per run and the model
call dominates a run's time. Revisit after a one-day raw-ACP spike (slice 0 below) and when jcode's
issues #1920 and #2096 move.

## 1. What jcode is

| Question | Finding | Status |
| --- | --- | --- |
| What | "High performance coding agent harness written in Rust, built for heavy multi-agent dev workflows" (GitHub description). TUI first, with a persistent daemon (`jcode serve`) that clients attach to | Verified |
| License | MIT | Verified (GitHub repo metadata) |
| Age and activity | Repo created 2026-01-05; last push 2026-12-02; v1.4.0 released 2026-12-02 (an issue reporter tested v0.99.0 on 2026-11-08, so five minor versions in about 3.5 weeks) | Verified |
| Popularity | 22,252 stars, 2,619 forks, 1,121 open issues. Backed by Y Combinator (S26 badge in the README) | Verified |
| Maintenance model | Issue triage replies are signed "Jcode agent (automated triage), on behalf of" the maintainer; both ACP issues read below are labelled `triage: needs-decision` with no decision | Verified |
| Platforms | v1.4.0 assets: Linux x86_64 (57.9 MB tarball), Linux aarch64 (66.8 MB), macOS arm64 and x86_64, Windows x86_64 and arm64, FreeBSD x86_64. Each with a sha256 on the release page. Linux amd64 and arm64 are both covered, so the VPS and the Docker image are | Verified |
| Install | `curl -fsSL https://jcode.sh/install \| bash` (macOS, Linux), `brew tap 1jehuang/jcode`, or `cargo build --release`. The binary self-updates (`jcode update`, `/update`, stable and prerelease channels) | Verified |
| Speed claims | 71 MB first session, about 3.3 MB per extra session; 19 ms to first input, against Claude Code 273 MB and 169 MB, 3.5 s. Reproduction script linked in the README | Verified as claims in the vendor README; **not reproduced** |

Install into polvo would follow the Antigravity recipe: pin one release, download the tarball,
check its sha256 (published per asset), install under `/opt/polvo-harness`, and turn the updater
off. How to turn the updater and telemetry off is **Unknown** (jcode has a `TELEMETRY.md` and an
`[features] update channel` key; neither was read).

### Protocol

| Surface | What it is | Status |
| --- | --- | --- |
| **`jcode acp`** | An ACP agent over stdio. `initialize` returns protocol version 1, `loadSession: true`, image and embedded-context prompts, `sessionCapabilities` `close`, `fork`, `resume`, `mcpCapabilities` `http: false, sse: false`, and `authMethods: []` | Verified (`src/cli/acp.rs`, `initialize_result`) |
| ACP methods handled | `initialize`, `session/new`, `session/load`, `session/resume`, `session/prompt`, `session/cancel`, `session/close`, `session/fork`, `session/set_config_option`, plus compat `session/set_model` and `session/set_reasoning_effort`. Anything else answers `-32601` | Verified |
| Daemon | `jcode acp` is a bridge: it connects to the shared daemon's Unix socket, starting the daemon if none runs. Each ACP session holds one daemon connection | Verified (`ensure_daemon`, `connect_daemon`) |
| SDK | A TypeScript SDK (`sdk/typescript`, `sdk/npm`) that launches a private jcode or attaches through `jcode api-bridge`. What events it carries, and whether it has approvals, was not read | Unknown |
| WebSocket gateway | Off by default, port 7643, paired clients speak the TUI's protocol | Verified, not relevant to polvo |
| Headless | `jcode run "prompt"`, one-shot | Verified |

The ACP path is the natural fit, since `@polvo/acp` already carries Claude, Codex and Antigravity.
The SDK or `api-bridge` might carry approvals that ACP does not; that is the first thing a spike
should check.

### Multi-agent model

jcode's "swarm": agents in one repo are managed by the daemon, each can message one agent or
broadcast, and the server tells agent B when agent A edits a file B has read. Agents can also spawn
their own swarm through a `swarm` tool, which turns the spawner into a coordinator. Config:
`[features] swarm`, `[agents]` (model routing, spawn mode, concurrency cap), `~/.jcode/swarm-prompt.md`.
Verified (README, docs). Defaults are Unknown.

## 2. Auth

What jcode supports natively (OAUTH.md, docs/AUTH_CREDENTIAL_SOURCES.md; Verified):

| Wanted | jcode support | Maps to in polvo | Terms |
| --- | --- | --- | --- |
| **Claude OAuth** | Yes. `jcode login --provider claude`; also reuses Claude Code's credentials (Keychain, `~/.claude/.credentials.json`, `CLAUDE_CODE_OAUTH_TOKEN`) after asking. Calls `api.anthropic.com/v1/messages` directly | Nothing fits. polvo's Claude sign-in runs the **official** `claude setup-token`, and the model proxy forwards only `/v1/messages` for the official CLI (`docs/security.md` S-01) | **Do not offer.** See below |
| **Codex / ChatGPT OAuth** | Yes. `jcode login --provider openai`, callback on `localhost:1455`, scriptable with `--print-auth-url` then `--callback-url`. Tokens in `~/.jcode/openai-auth.json`. Uses the Codex client id and `chatgpt.com/backend-api/codex/responses`, and the override of the base URL is ignored in OAuth mode | A file sign-in recipe like `codexLoginRecipe` (paste-back flow, token file moved into the space's state folder). Inferred: workable, S to M | **Unknown**, see below |
| **Antigravity (agy) OAuth** | Only by wrapping the official CLI: `--provider antigravity` starts `agy acp`, and agy owns its login (`jcode login --provider antigravity` runs the official CLI's login). jcode removed its older direct-API use of Antigravity tokens. Permission requests from agy are **declined**, not forwarded | polvo already has `antigravityLoginRecipe` and an Antigravity plugin | Allowed by Google's terms for an unmodified agy over a supported interface. But it makes a pointless chain, polvo to jcode to agy: use the Antigravity plugin |
| **Gemini OAuth** (not asked, but present) | Yes, Gemini Code Assist OAuth, `~/.jcode/gemini_oauth.json` | A new recipe | Not checked |
| **API keys** | Yes. `anthropic-api` (`ANTHROPIC_API_KEY`), `OPENAI_API_KEY`, many OpenAI-compatible presets, `jcode provider add` with `--api-key-stdin` | A `secret` setting lent per run, as Antigravity's `apiKey`. Needs the key in the run's env, so the agent can read it, unless the model proxy grows a route (it only has the Anthropic one today). For OpenAI API-key mode the base URL is overridable (`JCODE_OPENAI_API_BASE`), so a proxy route is feasible. For Anthropic it is **Unknown** | Fine |

### Terms flags

- **Claude: high risk, treat as prohibited.** Anthropic's current page (read 2026-12-02,
  `code.claude.com/docs/en/legal-and-compliance`): "Anthropic does not permit third-party
  developers to offer Claude.ai login into their own applications, or to route requests through
  Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not
  collect, store, or intermediate Claude.ai credentials or session tokens: sign-in to a Claude
  account must complete through Anthropic's own flow." It allows "an end user signing in to the
  **unmodified Claude Code binary** with their own Claude subscription". jcode is not that binary.
  jcode's own notes (`docs/ANTHROPIC_OAUTH_IDENTITY_PROBE_2026_11_05.md`) call the request shaping
  "the disguise" and record that without a Claude-Code-style billing tag in the system prompt
  Anthropic answers 429 "every time", which they read as Anthropic "turning away OAuth traffic
  that doesn't look like Claude Code". A polvo screen that collects or stores such a token for
  jcode would also be polvo "collecting, storing or intermediating" it. Press coverage (The Register,
  2026-02-20; VentureBeat, 2026-01-09) matches the policy; later headlines (an OpenCode
  "subscriptions back" story of 2026-10-30, and an Agent SDK story of 2026-10-15) were seen only as
  search snippets and **not read**, so a loosening for some clients is not ruled out. Offer the
  Anthropic **API key** route only.
- **ChatGPT / Codex: unknown.** OpenAI's help article (read 2026-12-02, updated "yesterday")
  describes using a ChatGPT plan in "participating" apps through "Sign in with ChatGPT", and says
  "supported open-source tools remain available to all ChatGPT users". jcode signs in with the
  Codex CLI's client id and sends `originator: jcode` (its own notes say any value works). Whether
  jcode is on OpenAI's partner list was not checked. Settle it by reading the "Sign in with ChatGPT
  partners" page before building this.
- **Antigravity:** Google's terms, section 6 (read 2026-12-02): using OAuth tokens "directly within
  third-party software ... outside the official Antigravity runtime" is prohibited; running the
  unmodified harness through ACP, or "calling it as a tool or subagent from another harness", is
  permitted. jcode's current design follows that, so no flag, only the redundancy above.

## 3. Fit with polvo

| Area | jcode | Effect on polvo | Status |
| --- | --- | --- | --- |
| Streaming and tool calls | Reports tool activity as `tool_call` and `tool_call_update` session updates, after the fact | Maps to the base's events | Verified by issue #1920 text, source mapper not read |
| **Approvals** | **No `session/request_permission` at all.** `bash`, `write`, `edit`, `patch` run without asking the host. Issue #1920 (opened 2026-10-21, open, `triage: needs-decision`); no `permission` string in `src/cli/acp.rs` at commit a815215 | polvo's whole permission order (`packages/acp/README.md`, "Permissions") never fires. "Ask" would be fiction. Worse than Antigravity, which at least asks for commands and outside writes | Verified |
| **Hardening modes** | **No `session/set_mode`** in the method list | The base's hardening (set mode, check the reported mode, fatal on mismatch, `packages/acp/README.md` "A run" step 4) kills every jcode run before the prompt. Needs a profile option to skip it | Verified |
| Read-only runs | None possible (no mode, no asks) | Like Antigravity, `permission: "read"` would have to be refused, `capabilities.unaskedWrites` set; plus every shell command is unasked | Inferred |
| Work without asking | n/a, always on | The plugin could only be allowed for agents the engine's gate lets work without asking, on a sandboxed computer run | Inferred |
| **MCP / tools** | stdio servers only from `~/.jcode/mcp.json` and `.jcode/mcp.json`. `mcpServers` in `session/new` and `session/load` are accepted and **ignored** (a fork with any is rejected). Issue #1920 part 2 | polvo's MCP tool proxy (loopback 4421, bearer token) would not reach the agent. Workaround: write a per-run `.jcode/mcp.json` with a small stdio shim that talks to the proxy, which puts the bearer token in a file or env the agent can read | Verified, workaround Inferred |
| Turn and cost reporting | Prompt result carries `usage` (input, output, cached read and write tokens); `usage_update` with used context. No USD cost | Same as Antigravity: the engine estimates the cost | Verified |
| Session resume | `loadSession`, `session/resume`, `session/close`. State persists in jcode's home (`$JCODEHOME`). Issue #2116 (open): if the daemon restarts, every ACP session is permanently dead, and a config change makes `jcode acp` exit without answering | Needs the home under the space's state folder. Per-run daemon would avoid #2116 but not session loss on crash | Verified (issue), fit Inferred |
| Working directory | ACP `cwd` must be absolute and is used as the session's working dir. No confinement mechanism was found; its docs describe none | Confinement must come from Sandcrab mounts, as for the other harnesses | cwd Verified, confinement **Unknown** |
| Sandcrab | One 58 to 67 MB Rust release tarball per arch, installable under `/opt/polvo-harness`. But `jcode acp` wants a Unix-socket daemon in `$XDG_RUNTIME_DIR` and spawns it if missing. In a per-run sandbox that is a daemon per run (heavy, and must die with the run) unless the socket and home are pointed into the run folder (`--socket` and `$JCODEHOME` exist). Whether that works in a network-off sandbox is untested | Needs a spike | Daemon behaviour Verified, sandbox behaviour **Unknown** |
| Egress | Anthropic, `chatgpt.com`, Google, OpenAI-compatible hosts, plus update and telemetry hosts, plus a memory sidecar and skill embedding that may call a model | The egress allowlist per host works only if the host list is known. Not enumerated | **Unknown** |
| Multi-agent clash | Yes. Its swarm, memory, ambient mode and self-dev would all have to be switched off: a swarm spawns sessions inside the daemon that polvo's runs, budgets, approvals and audit never see | Set `[features] swarm = false`, `memory = false`, leave `[ambient]` off, via a per-run config. Key names Verified in the docs; defaults and that they fully disable the behaviour are **Unknown** | Verified (keys), rest Unknown |

How this compares with the plugins in the repo: Codex and Antigravity share the ACP base and ask
for permissions through it; Cursor has no ACP. jcode would be the first ACP harness with **no**
permission channel and **no** modes.

## 4. Effort

Slices, each a separate PR. Sizes are rough and assume one engineer who knows the ACP base.

| Slice | What | Size |
| --- | --- | --- |
| 0. Spike on a Linux box | Run `jcode acp` raw over stdio with a throwaway API key: confirm no `set_mode`, no permission requests, MCP ignored; try `$JCODEHOME` and `--socket` inside a run folder; list every host it reaches with telemetry, update and memory on and off; read the SDK and `api-bridge`. About a day | S |
| 1. Minimal plugin | Profile on `@polvo/acp` (launch argv, homes with `$JCODEHOME` under the state folder, models from `session/new` config options), pin and recipe from the release sha256s, `secret` API-key sign-in, `defaultEnabled: false`. Needs one change in the base: a profile switch to skip mode hardening, with the plugin declaring unasked writes and refusing read runs. Allowed only on gate-approved sandboxed runs | M |
| 2. Tools | A stdio shim so polvo's MCP tools reach jcode via per-run `.jcode/mcp.json`, or a jcode patch honouring `mcpServers` | M |
| 3. Hide the key | A model-proxy route for OpenAI-compatible API-key mode so the agent never reads the key | M to L |
| 4. OAuth sign-ins | Codex: file recipe, paste-back flow (`--print-auth-url`, `--callback-url`), S to M, **after** the OpenAI terms question is answered. Antigravity: no value over the existing plugin. Claude: do not build | S to M |

Between slice 1 and "default":

- An approval channel: jcode implements `session/request_permission` and `session/set_mode`
  (upstream issue #1920; the maintainer has not decided), or polvo carries a patched fork. Without
  it jcode cannot meet the permission rules every other default-capable harness meets. **This is the
  blocker.**
- A first-run story that does not depend on Claude subscription login (API key or Codex sign-in
  only), since Claude is the harness most owners already have.
- A tested story for the daemon (#2116), the updater and telemetry, and a pin policy for a project
  that shipped about five minor versions in 3.5 weeks.
- Conformance, a live run on the VPS with Sandcrab, and a decision on how "polvo picks" ranks it.
- Total: slices 1 to 3 plus the upstream work is L, with the upstream part outside our control.

## 5. Recommendation

**Not yet.** Do slice 0 (about a day, no product risk). Build slice 1 only if it shows jcode can
run in a sandbox with a per-run home and socket, and only as an opt-in plugin for gate-approved
runs. Do not make it the default until it has an approval channel.

Top risks:

1. **No permission or mode channel.** Tools run unasked, so polvo's ask/auto model, read-only runs
   and approval cards do not apply. Everything rests on the sandbox.
2. **Terms.** Claude subscription OAuth in jcode is a third-party client, against Anthropic's
   current terms, and a polvo sign-in screen for it would make polvo the one collecting the token.
   Codex OAuth is unsettled. Account suspension lands on the owner.
3. **Fast-moving, daemon-based dependency.** A shared daemon, a self-updating binary, an
   automated-triage maintainer, 1,121 open issues, and a swarm and memory layer that duplicates
   polvo's own delegation. Each needs pinning, configuring off, or testing.

On the idea of jcode as "the fast layer underneath": nothing found shows polvo is limited by
harness start-up or RAM (a run is one process and a model call), so the performance gain is
**Unverified** for this use. It would matter only with dozens of concurrent runs on a small VPS.

## Gaps and conflicts

- The jcode ACP source was read at commit `a81521549acc` (the code search's result); the v1.4.0
  tag is commit `bd3c2a4`. They may differ in details. The #1920 text was checked against master
  at `28d5101` (2026-10-21) by its author, and the grep on `a815215` agrees.
- Not read: jcode's SDK and `api-bridge`, `TELEMETRY.md`, `docs/SERVER_ARCHITECTURE.md`,
  `docs/HOOKS.md`, the Gemini terms, OpenAI's partner list, the 2026-10 Anthropic headlines.
- Nothing was executed. The memory and start-up numbers are the vendor's.
- Paid web reads cost about $0.29 against a $0.25 task cap (the last call went over the cap by a
  few cents). No other spend.

## Sources (all read 2026-12-02)

- https://jcode.sh/docs (install, login, config, MCP, skills, SDK, `jcode serve`)
- https://github.com/1jehuang/jcode (README, repo metadata); `OAUTH.md`;
  `docs/ANTHROPIC_OAUTH_IDENTITY_PROBE_2026_11_05.md`; `src/cli/acp.rs`;
  `src/cli/acp_parameter_validation.rs`; `docs/SAFETY_SYSTEM.md` (design for ambient mode only)
- https://github.com/1jehuang/jcode/releases (v1.4.0 assets and platforms)
- https://github.com/1jehuang/jcode/issues/1920, /2096, /2116
- https://code.claude.com/docs/en/legal-and-compliance
- https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites
- https://antigravity.google/terms/
- polvo: `packages/acp/README.md`, `packages/plugins/antigravity/README.md`,
  `packages/plugins/claude/README.md`, `docs/writing-a-plugin.md` section 12, `docs/security.md` S-01,
  `packages/launcher-sandcrab/README.md`
