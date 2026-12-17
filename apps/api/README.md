# @polvo/api

The HTTP API: Fastify 5 with zod schemas, BetterAuth for a single owner, thin routes over
`@polvo/engine`, `@polvo/kernel`, `@polvo/automations`, `@polvo/bundles` and
`@polvo/router`. `createApp(deps)` builds the app from one `ApiDeps` object (`src/deps.ts`). The
process entry (`src/main.ts`) and the composition root (`src/compose.ts`, `src/compose/`) wire
everything into one process.

## Run in development

```sh
cp apps/api/.env.example apps/api/.env   # fill in the values; never commit it
pnpm --filter @polvo/api polvo migrate   # landlord + space migrations
pnpm --filter @polvo/api dev             # tsx watch src/main.ts
```

Ops commands (built `bin/polvo.mjs`; from the repo root: `pnpm polvo <command>`). The command
reads `apps/api/.env` when it exists, and takes from it only what the shell left unset. The
database is one setting: when the shell sets `POLVO_DB` or `DATABASE_URL`, neither comes from the
file (`src/ops/env-file.ts`).

- `polvo migrate` runs every migration.
- `polvo reset-password --email <email>` reads the new password from stdin, rehashes it and ends
  every session for that user.
- `polvo vapid-keys` prints a fresh Web Push VAPID key pair as `POLVO_VAPID_*` env lines.
- `polvo push-test --email <email>` sends a test notification to every device of that user.
- `polvo verify` asks the running API to test its walls again (the isolation self-test) and
  prints pass or fail per line; exit 0 only when every line passes. Only in the workspace
  container (`POLVO_WORKSPACE=container`), run as the API's own user: it talks to the API over
  `<POLVO_DATA_DIR>/ops/api.sock`. Elsewhere it prints "not applicable" and exits 1.
- `polvo export-settings <file>` and `polvo import-settings <file>` move the settings (accounts,
  spaces, agents, skills, saved logins, workspaces, automations, plugins, permission rules) from
  one instance to a new, empty one, on either database. The import needs the same
  `CREDENTIALS_MASTER_KEY`. No chats or runs.
- `polvo db-backup <dir>`, `polvo db-restore <dir>` and `polvo db-user-count`: SQLite only, what
  `polvo backup` and `polvo restore` of an install run
  ([deploy/workspace](../../deploy/workspace/README.md#backup-and-restore)).

The database comes from `POLVO_DB` (`sqlite:/absolute/dir` or `postgres://…`), else
`DATABASE_URL` (Postgres), else SQLite under `$POLVO_DATA_DIR/db`; the boot log line `database opened` names it in its
`database` field (`sqlite <dir>` or `postgres <host>/<db>`). On SQLite one process holds the database: a command above that needs it while
the server runs stops with "The polvo server (pid N) has this SQLite database open"; stop the
server first (`db-backup` and `db-user-count` work beside it).

Tests run against a real database, SQLite or Postgres. On Postgres they create and drop a
throwaway database per file and refuse a database called `polvo`:

```sh
POLVO_TEST_DB=sqlite pnpm --filter @polvo/api test                                      # SQLite
TEST_DATABASE_URL=postgres://polvo:polvo@127.0.0.1:5440/polvo_api pnpm --filter @polvo/api test  # Postgres
```

On Postgres without a reachable database the database suites are skipped with a warning. `TEST_LOG_LEVEL=error`
shows server errors while debugging.

## Configuration

`loadConfig(env)` in `src/config.ts` (with the slices in `src/config/`) is the only parser of the
server's environment. Compose hands each package a typed slice of the result, and plugins a string
map built from it (`config/plugins.ts`); no package reads `process.env`. Templates with comments:
[`.env.example`](.env.example) for the by-hand path, and
[`deploy/workspace/env.example`](../../deploy/workspace/env.example) for the workspace container.

Every value is trimmed, and an empty value counts as unset. A bad value is one of two things:

- **A problem.** The API lists every problem together on stderr and exits with code 2. It does not
  start.
- **A warning.** The default applies, and the boot log has one `configuration warning` line per
  value, with the text in its `warning` field.

A failure after the configuration was read (the database cannot be opened, a port is taken) exits
with code 3, "polvo could not start".

**Database, addresses and secrets**

| Variable | Type and default | Bad value |
| --- | --- | --- |
| `POLVO_DATA_DIR` | path, required | missing: problem |
| `POLVO_DB` | `sqlite:/absolute/dir` or `postgres://…`. Unset: SQLite in `$POLVO_DATA_DIR/db` | a relative SQLite dir, or set together with `DATABASE_URL`: problem |
| `DATABASE_URL` | `postgres://…`, Postgres (installs from before SQLite was the default) | see `POLVO_DB` |
| `POLVO_PUBLIC_URL` | URL, required. Its origin is the one sign-in and CSRF check | missing or not a URL: problem |
| `POLVO_VOICE_URL` | https URL: the public address of the voice listener (ElevenLabs' `POST /v1/responses` only; it carries the voice key). `http://` only for `localhost` or `127.0.0.1`. Unset: the voice listener does not start | not a URL, or `http://` on another host: problem |
| `POLVO_VOICE_PORT` | whole number 0–65535 (0 picks a free port), default `4440`. Read only with `POLVO_VOICE_URL` set | problem |
| `POLVO_ALLOWED_HOSTS` | host names, comma-separated. The hosts of the two URLs above and loopback names are always allowed | not a host name (a scheme, port or path): problem |
| `POLVO_HOST` | default `127.0.0.1` | |
| `POLVO_PORT` | whole number 0–65535, default `4420` | problem |
| `POLVO_MCP_PORT`, `POLVO_EGRESS_PORT` | whole number 0–65535 (0 picks a free port), defaults `4421`, `4422` | problem |
| `BETTER_AUTH_SECRET` | at least 32 characters, required | problem |
| `CREDENTIALS_MASTER_KEY` | 64 hex characters. Unset: saving a login answers 503 `not_configured` | problem |
| `POLVO_SETUP_TOKEN` | string. Not needed on loopback with `POLVO_ISOLATION=none` | |
| `POLVO_AUTH_RATE_LIMIT` | whole number 0–10000, default `10` sign-in and setup tries per client address per minute; `0` turns the limit off | problem |
| `POLVO_TRUSTED_PROXY` | addresses or CIDRs, default `127.0.0.1/32`. Read only with `users` isolation | wider than /24 (IPv4) or /64 (IPv6), `192.168.65.1`, or loopback inside the workspace container: problem |
| `POLVO_WEB_DIST` | path of the built web app. Unset: the API serves no files | |
| `NODE_ENV` | `production`: `__Host-` cookies, and no plain-http git base (see `POLVO_GITHUB_GIT_BASE`) | |
| `POLVO_LOG_LEVEL` | pino level, default `info` | |
| `POLVO_OPENROUTER_API_KEY`, `POLVO_TAVILY_API_KEY` | string. Unset: the router, writing helpers and `ask_web` (OpenRouter) or `search_web` (Tavily) work only in a space that saved its own key | |
| `POLVO_ROUTER_MODEL`, `POLVO_ROUTER_FALLBACK` | model ids. Unset: `@polvo/router`'s defaults | |
| `POLVO_VAPID_PUBLIC_KEY`, `POLVO_VAPID_PRIVATE_KEY`, `POLVO_VAPID_SUBJECT` | Web Push: all three or none. The subject is `mailto:` or `https://` | one or two set, a bad key pair or subject: problem |

**Isolation and runs**

| Variable | Type and default | Bad value |
| --- | --- | --- |
| `POLVO_ISOLATION` | `users` (default), `sandcrab` or `none`. `sandcrab` is `users` with each harness run in a Sandcrab sandbox (`src/sandcrab.ts`) | any other value: problem. `none` without `POLVO_UNSAFE_NO_ISOLATION=1`, or inside the workspace container: problem |
| `POLVO_SANDCRAB_SOCKET`, `POLVO_SANDCRAB_TEMPLATE`, `POLVO_SANDCRAB_OWNER` | with `sandcrab` only: the server's socket (default `/run/sandcrab-server/server.sock`), the template (`polvo`), the owner label of this install's sandboxes (`polvo`; required to differ for each stack that shares one Sandcrab server, since a start or stop destroys every sandbox with its label) | not an absolute path, or not a plain name: problem. Set with another mode: warning, ignored |
| `POLVO_UNSAFE_NO_ISOLATION` | `1` or `0` | problem |
| `POLVO_WORKSPACE` | `container`, set by the workspace entrypoint once the firewall loaded. Never set it by hand | |
| `POLVO_AGENT_POOL` | uid range `first-last`, spaces allowed, `1 ≤ first ≤ last`. Required with `users` and `sandcrab` | problem, including a range that starts at 0 |
| `POLVO_UNTRUSTED_POOL` | uid range, as above. Unset: no sandbox slots (`Sandbox.exec` cannot run checks) | problem, also when it overlaps `POLVO_AGENT_POOL` |
| `POLVO_HARNESS_CHECK_UID`, `POLVO_HARNESS_LOGIN_UID` | uid 1–65533, outside both pools, not the same. Set by the workspace entrypoint | problem |
| `POLVO_REQUIRE_ISOLATION` | `1` or `0`, default `0`. `1`: the API does not start unless the walls' self-test passes | not `1`/`0`, or `1` with `POLVO_ISOLATION=none`: problem |
| `POLVO_MAX_RUNS` | whole number 1–64, default `4` | problem |
| `POLVO_TEST_PG_URL` | `postgres://` URL of a separate Postgres for the runs' test databases. Unset: off | not a `postgres://` URL, or the live database's host and port: problem |
| `POLVO_EGRESS_ALLOW` | extra hosts or `*.domain` runs may reach with network off, separated by commas or white space | an entry that is not a host name: warning, the entry is ignored |
| `POLVO_EGRESS_TRUSTED_HOSTS` | exact `host:port` (or `[IPv6]:port`) entries every run may reach, network on or off, on that port; a private or tailnet address only when the address itself is listed. Loopback and link-local never. Separated by commas or white space. What it gives up: a tricked run can reach every listed host on its port (docs/security.md) | no port, a wildcard, or loopback, link-local or another address no run may reach: warning, the entry is ignored |
| `POLVO_AUTONOMY` | unset, empty or `on`: each agent's own setting decides. Anything else: off for every agent | |
| `POLVO_COMPUTER` | only `on` turns the agent's computer on | |
| `POLVO_MIN_FREE_GB` | number of GB left free on the data disk, default `5`; `0` turns it off | problem |
| `POLVO_MODEL_PROXY` | `off` turns off only the harnesses' model route (S-01); the listener on 4423 still starts and serves granted keys' `/cred/…` routes | |
| `POLVO_MODEL_PROXY_PORT` | whole number ≥ 0, default `4423` | warning, the default |
| `POLVO_SANDBOX_REGISTRY` | hosts a sandboxed check may reach for packages, separated by commas or white space. Unset: `registry.npmjs.org`. Set but empty: none | |
| `POLVO_SANDBOX_CONCURRENCY` | whole number ≥ 1. Unset: the container's memory limit / 2.5 GB, at least 1 | warning, the default |
| `POLVO_CHECK_TIMEOUT_MS` | whole number ≥ 1, default 20 minutes | warning, the default |

**Plugins and harness CLIs**

| Variable | Type and default | Bad value |
| --- | --- | --- |
| `POLVO_<ID>_BIN` | path of a harness CLI, by installer recipe id upper-cased, `-` as `_`: `POLVO_CLAUDE_BIN`, `POLVO_CLAUDE_ACP_BIN` (the Claude Code ACP adapter's entry), `POLVO_CURSOR_BIN`, `POLVO_CODEX_BIN` (the Codex ACP adapter's `dist/index.js`), `POLVO_ANTIGRAVITY_BIN` (`agy`), `POLVO_CRABAGENT_BIN` (the `crabagent` binary; its recipe installs Sandcrab's pinned static musl build), `POLVO_PI_BIN` (the pi coding agent's `dist/bundle/cli.js`). Read by name, so a new harness needs no change here. Unset: the installed one in the container, else the plugin's default on `PATH` | |
| `POLVO_BUILD_PATH` | directories, separated by `:`, put first on every run's `PATH`. Unset: derived from node, pnpm, npm and git. With `POLVO_ISOLATION=sandcrab` they must exist in the sandbox image too | |
| `POLVO_HARNESS_AUTO_INSTALL` | harness recipe ids, comma-separated: `claude`, `claude-acp`, `cursor`, `codex`, `antigravity`, `crabagent`, `pi`. Container only | not an id's shape: problem. An id no recipe has: warning at start |
| `POLVO_SANDBOX_DOMAINS` | passed to the plugins as written (the Claude plugin parses it) | |
| `POLVO_PLUGIN_STRICT` | `1`: a plugin's undeclared service use is refused, not only audited | not `1`/`0`: warning, off |
| `POLVO_IMAGE_VERSION` | the version the image was built as (`deploy/workspace/Dockerfile` sets it from its build argument), reported by `/health` and `/api/about` in place of the API's own version; a pre-release's is `X.Y.Z-pre.<N>.g<commit>`. Unset or empty: the API's own version | |
| `POLVO_BUILD` | the commit the image was built from, 12 hex (`deploy/workspace/Dockerfile` sets it from its build argument), reported as `/api/about`'s `build`. Unset or empty: `null` | |
| `POLVO_SLACK_API_BASE` | the Slack plugin's API base (tests: its fake). Unset: slack.com | |
| `POLVO_ELEVENLABS_API_BASE` | the Voice calls plugin's ElevenLabs API base (dev and tests: its fake). Unset: api.elevenlabs.io. The plugin is also handed `POLVO_VOICE_URL` | |
| `POLVO_GITHUB_API_BASE`, `POLVO_GITHUB_GIT_BASE` | `http(s)://` URL, trailing `/` removed. Dev and test setups only (a fake GitHub); never set them on an install. Plain http to the git base is allowed only to a loopback address outside production | not an `http(s)://` URL: problem |
| `HOME`, `USER`, `PATH` | the process's own, handed to plugins as set | |

Problems name the value only for settings that are not secret. A secret (`BETTER_AUTH_SECRET`,
`CREDENTIALS_MASTER_KEY`, the API keys, the database URLs) is never echoed.

The ops CLI (`bin/polvo.mjs`, `src/ops/cli.ts`) reads only what each command needs, through the
same parsers. `POLVO_ISOLATION` there is lenient: `none` is none, anything else is `users`, and the
missing acknowledgement is not an error.

## Auth rules

- One owner. `POST /api/setup` works once: it checks the setup token, claims the bootstrap row,
  creates the owner, the first space, the main agent (`lead`) and its team (`team`), and signs in.
  After that it answers 409. See [docs/onboarding.md](../../docs/onboarding.md).
- No other sign-up: `/api/auth/sign-up*` answers 403, and a BetterAuth hook refuses any user row
  that is not the current bootstrap claim.
- BetterAuth's own `/api/auth/change-password` answers 404: a password change goes through
  `POST /api/account/password`, which limits wrong tries. A new password takes 8 to 128 characters.
- A setup token (`POLVO_SETUP_TOKEN`) is required unless `POLVO_ISOLATION=none` and the server
  binds a loopback host. If it is required but not set, setup answers 503.
- Sessions last 30 days. Production cookies use the `__Host-` prefix.
- Public: `/health`, `GET/POST /api/setup`, `/api/auth/*`, and static files. Everything else
  under `/api` needs a session (401 `unauthenticated`).
- Space-scoped routes need `x-space-id` naming a non-archived space the user belongs to. Missing,
  malformed, unknown and foreign spaces all get the same 403 `space_forbidden`. SSE and attachment
  GETs may pass `?space=` instead, because `EventSource` and `<img>` cannot set headers.
- CSRF: a state-changing request carrying a cookie must come from `POLVO_PUBLIC_URL`'s origin
  (`Origin` or `sec-fetch-site: same-origin`), or it gets 403 `csrf_forbidden`.
- Paths must be in normal form. An encoded `/` is only allowed in market entry ids and the evals
  subject ref (`/api/evals/<rubric>/<source>/<subject>`).
- Errors are always `{ error: { code, message, details? } }`. Every response has `x-request-id`.

## Routes by domain

| Domain | Routes |
| --- | --- |
| Instance | `GET /health`, `GET /api/about`, `GET /api/me`, `GET/POST /api/setup`, `POST /api/auth/sign-in`, `POST /api/auth/sign-out`, `/api/auth/*`, `GET /api/harnesses`, `GET /api/programs`, `GET /api/instance/capacity` (run slot counts), `GET /api/instance/isolation` (owner only: the boot self-test), `GET /api/instance/update`, `GET /api/instance/update/prereleases`, `POST /api/instance/update` (install owner only: what runs and what is out, and asking the host's `polvo-update` helper to upgrade; see `src/updates.ts`), `POST /api/account/password` (change the signed-in user's password; signs out other sessions; wrong tries limited per address and per user), `DELETE /api/account` (hard delete, see [docs/deleting-data.md](../../docs/deleting-data.md)) |
| Spaces | `GET/POST /api/spaces`, `PATCH /api/spaces/:id`, `POST /api/spaces/:id/archive`, `DELETE /api/spaces/:id` (hard delete), `GET/PATCH /api/space/settings` |
| Threads | `GET /api/threads`, `GET/PATCH/DELETE /api/threads/:id`, `GET/POST /api/threads/:id/messages`, `DELETE /api/threads/:id/messages/:messageId`, `POST /api/threads/:id/attachments`, `GET /api/threads/:id/attachments/:attachmentId`, `POST /api/threads/:id/reset`, `POST /api/threads/:id/read`, `GET /api/threads/:id/children`, `GET/POST /api/threads/:id/proposals` |
| Sessions | `GET/POST /api/sessions`, `GET/PATCH /api/sessions/:id`, `POST /api/sessions/:id/messages`, `GET /api/sessions/:id/diff`, `GET /api/sessions/:id/freshness`, `GET /api/sessions/:id/work/diff`, `POST /api/sessions/:id/commit`, `POST /api/sessions/:id/discard`, `POST /api/sessions/:id/sync`, `POST /api/sessions/:id/pr` |
| Runs | `GET /api/runs/:id`, `POST /api/runs/:id/cancel`, `GET /api/runs/:id/events` (SSE), `GET /api/runs/:id/egress` (the run's hosts), `GET /api/runs/:id/image?path=` (a picture the agent read: only a path a `read` call of that run named and finished with `ok`, as its events record it, so it never browses the run's folders; from the run's folders only (its checkout and its extra folders' checkouts; not its `<runDir>/tmp`, which the API cannot read and the run deletes): an image type, no link out of the run's folders and no run folder that is itself a link, checked on the open file through `/proc/self/fd` so a host without procfs serves none, at most 20 MB, SVG sandboxed), `GET /api/runs/:id/memory` (what the run changed in its agent's memory, with diffs), `POST /api/runs/:id/memory/undo` (owner only; see [docs/memory-and-sandbox.md](../../docs/memory-and-sandbox.md#api)) |
| Work | `GET /api/threads/:id/work` (the chat's Work strip, its children's rows after), `GET /api/space/egress?days=7&refused=false` (the space's hosts, 30 days at most) |
| Office | `GET /api/office` (who is working now in this space, plus instance run capacity) |
| Children | `POST /api/children/:id/merge`, `POST /api/children/:id/stop` |
| Review | `GET /api/review` (the owner's unified review queue), `POST /api/review/:id/decision`, `GET` and `POST /api/review/decisions` (the Review page's decision log, kept for good; `decisions.routes.ts`) |
| Proposals | `GET /api/proposals`, `GET/PATCH /api/proposals/:id`, `GET /api/proposals/:id/diff`, `POST /api/proposals/:id/decision`, `POST /api/proposals/:id/approve-stack`, `POST /api/proposals/:id/sync`, `POST /api/proposals/:id/withdraw` |
| Approvals | `GET /api/approvals`, `GET /api/approvals/:id`, `POST /api/approvals/:id/decision`, alias `POST /api/runs/:id/approvals/:approvalId` |
| Agents | `GET/POST /api/agents`, `GET/PATCH/DELETE /api/agents/:id`, `GET /api/agents/:id/profile`, `GET /api/agents/:id/memory` (its memory folder, read-only), `GET /api/agents/:id/skills` (its skills' names and descriptions, for "/" in the composer), `POST /api/agents/:id/pause`, `POST /api/agents/:id/chat`, `GET/POST /api/agents/:id/threads`, `GET /api/agent-status`, `GET /api/agent-editor/options`, `POST /api/agent-editor/draft`, `POST /api/agent-editor/revise` |
| Space files | The Folders tab's space root: shared knowledge and each live agent's memory folder, by handle (`shared` or the agent's slug; a folder no live agent owns is not listed and answers 404). `GET /api/space-files/roots`, `GET /api/space-files/tree?path=`, `GET /api/space-files/file?path=` (with `editable` and `version`, the sha256 of the file's bytes, only for a whole text file shown unredacted) for any member. `PUT /api/space-files/file` (`{ path, text, version }`, answers the file as now; 409 `conflict` when it changed since `version`) and `DELETE /api/space-files/file?path=` (a file, or a folder and everything in it; a root is 400 `is_root`, a folder holding hidden or protected entries 400 `has_hidden`, one with more entries than a walk visits 400 `too_many`) for the space's owner only (403 otherwise). Paths follow `@polvo/workspaces`' memory files rules: no dot-names, sensitive paths, links or escapes; written as the space's run user |
| Skills | `GET/POST /api/skills`, `GET/PATCH/DELETE /api/skills/:id`, `POST /api/skill-editor/draft` |
| Team | `GET/POST/PUT /api/team/edges`, `DELETE /api/team/edges/:id`, `GET /api/team/suggested` |
| Workspaces | `GET/POST /api/workspaces`, `PATCH/DELETE /api/workspaces/:id`, `POST /api/workspaces/:id/check` |
| Credentials | `GET/POST /api/credentials`, `PATCH/DELETE /api/credentials/:id` (write-only secrets; `allowedHosts` 1 to 20 names, and `proxy`, an inference key's credential proxy settings, below) |
| Budget | `GET/PATCH /api/budget` |
| Plugins | `GET /api/plugins`, `GET/PATCH /api/plugins/:id`, `POST /api/plugins/:id/health`, `POST /api/plugins/:id/actions/:action`, `GET/POST /api/plugins/:id/install`, `GET/POST /api/plugins/:id/sign-in`, `POST /api/plugins/:id/sign-in/code`, `POST /api/plugins/:id/sign-in/cancel`, `POST /api/plugins/:id/sign-out` (a sign-in kept as a file: Codex, Antigravity) |
| Model suggestions | `GET /api/plugins/:id/model-catalog/:provider`: one provider's model IDs and token prices, cached. The OpenRouter, OpenCode Go, OpenCode Console and SubQ lists are public; the OpenAI list is read with the plugin's stored OpenAI key, on the server only (#766) |
| GitHub | `GET/POST/DELETE /api/plugins/github/connection`, `POST /api/plugins/github/connection/check`, `GET /api/plugins/github/overview`, `GET /api/plugins/github/limits`, `POST /api/plugins/github/pause`, `GET /api/plugins/github/repos`, `POST /api/plugins/github/repos/:owner/:repo/pause`, `POST /api/plugins/github/repos/:owner/:repo/pulls/:number/run`, `GET /api/plugins/github/runs`, `GET /api/plugins/github/runs/:id`, `POST /api/plugins/github/questions/:id/answer`, `POST /api/plugins/github/questions/:id/answer/post` |
| Market | `GET /api/market`, `GET /api/market/extras`, `POST /api/market/team`, `GET/DELETE /api/market/:id`, `POST /api/market/:id/install`, `POST /api/market/:id/undo`, `POST /api/market/:id/update` |
| Automations | `GET/POST /api/automations`, `GET/PATCH/DELETE /api/automations/:id`, `GET /api/automations/node-types`, `GET /api/automations/catalog`, `POST /api/automations/validate`, `GET /api/automations/bundled`, `POST /api/automations/bundled/install`, `POST /api/automations/:id/run`, `GET /api/automations/:id/runs`, `POST /api/automations/:id/duplicate`, `GET /api/automations/:id/update-preview`, `POST /api/automations/:id/update`, `GET /api/automation-runs/:id`, `POST /api/automation-runs/:id/cancel`, `POST /api/automation-runs/:id/retry`, `POST /api/automation-runs/:id/steps/:nodeId/decision` |
| Voice (voice listener only) | `POST /v1/responses`, on its own port (`POLVO_VOICE_PORT`) when `POLVO_VOICE_URL` is set; not on the app's port. No session, cookie or space header: a voice key (`Authorization: Bearer pvk_…`, 401 when missing or wrong) and a live call for `X-Conversation-Id` in the key's space (404 otherwise, the same 404 as any other path). Body up to 1 MiB (413), per minute 300 refused keys per client address and 300 requests per accepted key (429; the key is checked first, so bad keys never slow the good one). A good key writes the audit row `voice.key_used` once per conversation per minute (401 when it cannot be written). The keys and calls come from the plugin that provides `VoiceKeys` and `VoiceControl` (`@polvo/kernel`); without it every request is a 404 |
| Calls | `GET /api/calls/voices`: `{ items: [{ voiceId, name, category, previewUrl }], truncated, defaultVoiceId }`, the ElevenLabs account's voices for the agent editor's picker, read by the Voice calls plugin (`ElevenLabsControl.voices`, up to 5 pages of 100; `truncated` when there are more). `previewUrl` is HTTPS or null; `defaultVoiceId` is the plugin's Default voice setting, or null. The same 409 `conflict` with `details.reason` `off` or `no_api_key` as dictation; 502 `upstream_error` when ElevenLabs fails |
| Calls: the call | `POST /api/calls` `{ agentId, threadId? }` → 201 `{ callId, conversationId, token, agent: { id, name, avatarSeed, characterStyle, characterLook } }`: a WebRTC conversation token for the agent's ElevenLabs agent (`ElevenLabsControl.conversationToken`), a call session (`Sessions.createCall`; `threadId` is kept in its origin, so the write-up finds the chat after a restart), the live call registered with the plugin (with the summary of `threadId`'s current segment, if it has one, and the session for the transcript), and the audit row `call.started`. A failure after the token undoes the rest. 409 `conflict` with `details.reason`: `calls_off` (plugin off, no key, Calls on switched off or locked: the message says which), `no_direct_chat`, `paused`, `too_many_calls` (2 live calls per space, `MAX_LIVE_CALLS`), or `no_key` (no OpenRouter key the agent may use: none at all, or one granted to other agents only; refused before the token, so no session, live call or audit row is made); 404 for a missing agent, or a `threadId` that is not that agent's chat; 502 when ElevenLabs fails. `GET /api/calls/:id/events` (SSE, `?space=` allowed): the plugin's `CallEvent`s (`thinking`, `tool`, `task`, `approval`, `timing`, `ended`) for the caller's own live call, one frame per event named by its type, closing after `ended`; 404 for a call that is not live or not theirs. `POST /api/calls/:id/end` → 204: hang-up (the plugin's call ends and its streams hear `ended`, the session's end time is set, audit row `call.ended`); a second one, or one after a restart, answers 204 too for the caller's own call (except a call nobody spoke in that a restart cut off: start-up deleted it, so 404), and 404 for anyone else's. At start-up, before any request, every call the last process left open is ended at its last line, and every call without its transcript message (`call:<id>:transcript`) is listed (`callsLeft`); once the server listens they are written up in the background as a hang-up would (`call-write-up.ts`, `writeUpCalls`): the summary (`call-summary.ts`: the fast model's, on the call session, once), the transcript and the card, once by their keys, or the session deleted when nobody spoke. The hang-up waits up to 20 s for the summary (`CALL_SUMMARY_TIMEOUT_MS`) and goes on without one; a call ended by the server shutting down is written up without a summary. The transcript is written by the plugin's talker, not sent by the page. A call with no event stream open for 30 s and no turn from ElevenLabs for 60 s is ended by the server (`live-calls.ts`; audit `call.ended` with `by: abandoned`), as is one whose plugin was switched off |
| Calls: the screen | `PUT /api/calls/:id/screen` `{ onCallScreen, page: { area, label }, cards: [{ id, kind, title }], focusedCardId }` (`callScreenSchema`: `area` one of `CALL_SCREEN_AREAS`, `kind` `page` or `sources`, at most 12 cards, `label` up to 80 characters, `title` 120, ids 64; unknown fields refused) → 204: what the owner sees now, for the talker's next turn (`ElevenLabsControl.setScreen`). Kept in the live call's memory only, never stored or logged, gone at the hang-up. 404 for a call that is not live or not the caller's; 400 for a body out of shape; 413 over 8 KB; 429 with `retry-after` after 30 reports a minute from one call |
| Calls: the list | `GET /api/calls` (`agentId?`, `before?` the previous page's `nextCursor`, `limit` 1–100) → `{ items: [{ id, agentId, startedAt, endedAt, durationMs, live, firstWords, taskCount }], nextCursor }`, the space's calls newest first, paged by start time and id. `GET /api/calls/:id` → the same fields plus `lines` (`speaker` `owner` or `agent`, `at`, `text`) and `tasks` (the work handed off, with the state of its latest run). `DELETE /api/calls/:id` → 204: the call, its transcript and the sessions handed off from it, with their runs and folders (audit `call.delete`); 409 `live` while the call is going, 409 `busy` while work from it runs; the chat's copy of the transcript stays. List, read and delete are open to any member of the space, as chats are; 404 for an unknown id |
| Dictation | `GET /api/dictation` (`{ available, reason?, calls }`: `reason` `off` or `no_api_key`; `calls` true while the Voice calls plugin's Calls on is switched on with its lock open, which shows the chat's Call button), `POST /api/dictation`: the raw recording as the body, `Content-Type` `audio/webm`, `audio/ogg` or `audio/mp4` (parameters allowed; else 415), up to 10 MB (413), 20 per account per minute (429). Answers `{ text }`, written out by the Voice calls plugin (`ElevenLabsControl.transcribe`, ElevenLabs speech-to-text with the plugin's key). 409 `conflict` with `details.reason` `off` or `no_api_key` when the plugin cannot take it, checked before the body is read; 502 `upstream_error` when ElevenLabs fails. The audio is not stored or logged, and nothing is sent as a message |
| Static folders (no space) | `GET/HEAD /api/static/:folder/*`: the folder a plugin provides with the kernel's `staticFolderKey` (`src/modules/static-folders/`), read per request, 404 when none. `index.html` for a folder (308 to the trailing slash first), a type by extension, `nosniff`, `no-cache`, and a CSP with `script-src 'none'` and `frame-ancestors 'none'`. Nothing outside the folder: hidden, `..`, encoded or NUL segments and links that land outside answer 404. Other methods: 405 `method_not_allowed` with `Allow: GET, HEAD` |
| Push (per owner, no space) | `GET /api/push`, `POST /api/push/subscriptions`, `DELETE /api/push/subscriptions/:id`, `POST /api/push/unsubscribe`, `PATCH /api/push/prefs`, `POST /api/push/test`, `POST /api/push/presence`. Off (503 `not_configured` on subscribe and test) without `POLVO_VAPID_PUBLIC_KEY`, `POLVO_VAPID_PRIVATE_KEY`, `POLVO_VAPID_SUBJECT`. `src/push/` holds the sender (RFC 8291/8292 on node:crypto) and the notifier, which listens to `approval.requested`, `run.finished` and `review.requested` |

`DELETE /api/threads/:id` deletes a chat for good, with its messages, runs and files, and answers
204. Its runs' cost moves to spend (kind `deleted_chat`), so budget caps still count it, and the
audit log gets `thread.delete`. Closed child chats under it go with it. A chat it refuses answers
409 with `details.reason`: `not_a_chat` (a routine's thread), `default_chat` (the agent's main
chat), `protected` (a plugin keeps it; `details.by` is its id), `child_chat` (it goes with its
lead's chat), `lead_chat` (stop or merge its children first) or `busy` (a run is active). Once
the chat's agent is deleted, nothing keeps the chat: its main chat and a chat a plugin kept can
be deleted too, and so can a lead chat with open children: the delete first stops and drops each
of them as `POST /api/children/:id/stop` with `discard` does (work committed on its branch, which
stays; its copy removed), then removes their chats with it. `child_chat` and `busy` still refuse;
`lead_chat` (or `child_busy` / `unavailable`) only when a child could not be closed. A thread's
`canDelete` says beforehand whether the owner may delete it: false for a live agent's chat with
open children.

`GET /api/agent-editor/options` lists each harness with `autonomy` and `autonomyReason` (whether
"Work without asking" may be on for it, and why not) and `autonomyWarning`: for Codex and
Antigravity, the line shown under the switch, on or off, saying the agent can read and copy the
space's own sign-ins. Null for every other harness.

SSE (`GET /api/runs/:id/events`): opens with `: stream open`, then `id/event/data` frames, and a
`: ping` comment every 15 s. Resume with `?after=<seq>` or `Last-Event-ID`.

Drafting helpers (`*-editor/*`) answer 503 `not_configured` when `POLVO_OPENROUTER_API_KEY` is unset.

When `POLVO_WEB_DIST` is set, the web build is served with history fallback: a GET outside `/api`
without a file extension gets `index.html`.

## Pending DTOs and mapping notes

`src/dto/pending.ts` is the holding spot for shapes the API uses before they move into
`@polvo/shared`. It is currently empty: every previous gap has moved into `packages/shared`.

Mapping decisions in the manage and settings routes (no shape change): the budget is stored
weekly and shown monthly (x 52/12; "no limit" is a 100,000 USD sentinel); agent `traits` are kept
as the style block of the instructions (`traitsInInstructions` in shared reads them back); a
`pluginId: "slack"` credential fills the Slack plugin's bot-token slot, other plugin keys go
through `PATCH /plugins/:id { secrets }`; plugin health `checkedAt` lives in memory per process;
team lines have a composite key, and their `id` is a stable uuid derived from the pair.

Credential proxy settings (#330, `settings.routes.ts`): `proxy` on `POST /api/credentials` and
`PATCH /api/credentials/:id` is `credentialProxyConfigSchema` from `@polvo/shared`
(`allowedRoutes`, `maxRequestsPerRun` 1 to 2,000, `maxRequestsPerMinute` 1 to 600,
`maxRunSpendMicrousd` or null). It is stored in the credential's `config.proxy`; on PATCH it
replaces the old settings, null removes them and absent leaves them. Unset caps are
`CREDENTIAL_PROXY_DEFAULTS`. The answer is 400 for proxy settings on a plugin's key, for a route
that manages the provider account or its billing, and (schema) for a `/*` route with fewer than
two segments before it (`/v1/*`). Every credential DTO carries `proxy` (null when unset). A PATCH
that changes the domains or the proxy settings writes one `credential.updated` audit row (the
changed fields and the key's domains, never a secret). Keys & logins
edits domains and caps in its **Domains & limits** sheet.
