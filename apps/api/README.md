# @polvo/api

The HTTP API: Fastify 5 with zod schemas, BetterAuth for a single owner, thin routes over
`@polvo/engine`, `@polvo/kernel`, `@polvo/automations`, `@polvo/pages`, `@polvo/bundles` and
`@polvo/router`. `createApp(deps)` builds the app from one `ApiDeps` object (`src/deps.ts`). The
process entry (`src/main.ts`) and the wiring (`src/compose.ts`) live in the `assemble` step.

## Run in development

```sh
cp apps/api/.env.example apps/api/.env   # fill in the values; never commit it
pnpm --filter @polvo/api polvo migrate   # landlord + space migrations
pnpm --filter @polvo/api dev             # tsx watch src/main.ts
```

Ops commands (built `bin/polvo.mjs`; from the repo root: `pnpm polvo <command>`, which reads
`apps/api/.env` when the database is not already set in the environment):

- `polvo migrate` runs every migration.
- `polvo reset-password --email <email>` reads the new password from stdin, rehashes it and ends
  every session for that user.
- `polvo verify` asks the running API to test its walls again (the isolation self-test) and
  prints pass or fail per line; exit 0 only when every line passes. Only in the workspace
  container (`POLVO_WORKSPACE=container`), run as the API's own user: it talks to the API over
  `<POLVO_DATA_DIR>/ops/api.sock`. Elsewhere it prints "not applicable" and exits 1.
- `polvo export-settings <file>` and `polvo import-settings <file>` move the settings (accounts,
  spaces, agents, skills, saved logins, workspaces, automations, plugins, permission rules) from
  one instance to a new, empty one, on either database. The import needs the same
  `CREDENTIALS_MASTER_KEY`. No chats, runs or pages.
- `polvo db-backup <dir>`, `polvo db-restore <dir>` and `polvo db-user-count`: SQLite only, what
  `polvo backup` and `polvo restore` of an install run
  ([deploy/workspace](../../deploy/workspace/README.md#backup-and-restore)).

The database comes from `POLVO_DB` (`sqlite:/absolute/dir` or `postgres://…`), else
`DATABASE_URL` (Postgres), else SQLite under `$POLVO_DATA_DIR/db`; the boot log names it
(`database: …`). On SQLite one process holds the database: a command above that needs it while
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

## Auth rules

- One owner. `POST /api/setup` works once: it checks the setup token, claims the bootstrap row,
  creates the owner, the first space, the main agent (`lead`) and its team (`team`), and signs in.
  After that it answers 409. See [docs/onboarding.md](../../docs/onboarding.md).
- No other sign-up: `/api/auth/sign-up*` answers 403, and a BetterAuth hook refuses any user row
  that is not the current bootstrap claim.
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
- Paths must be in normal form. An encoded `/` is only allowed in market entry ids.
- Errors are always `{ error: { code, message, details? } }`. Every response has `x-request-id`.

## Routes by domain

| Domain | Routes |
| --- | --- |
| Instance | `GET /health`, `GET /api/about`, `GET /api/me`, `GET/POST /api/setup`, `POST /api/auth/sign-in`, `POST /api/auth/sign-out`, `/api/auth/*`, `GET /api/harnesses`, `GET /api/programs`, `GET /api/instance/isolation` (owner only: the boot self-test), `DELETE /api/account` (hard delete, see [docs/deleting-data.md](../../docs/deleting-data.md)) |
| Spaces | `GET/POST /api/spaces`, `PATCH /api/spaces/:id`, `POST /api/spaces/:id/archive`, `DELETE /api/spaces/:id` (hard delete), `GET/PATCH /api/space/settings` |
| Threads | `GET /api/threads`, `GET/PATCH /api/threads/:id`, `GET/POST /api/threads/:id/messages`, `DELETE /api/threads/:id/messages/:messageId`, `POST /api/threads/:id/attachments`, `GET /api/threads/:id/attachments/:attachmentId`, `POST /api/threads/:id/reset`, `POST /api/threads/:id/read` |
| Sessions | `GET/POST /api/sessions`, `GET/PATCH /api/sessions/:id`, `POST /api/sessions/:id/messages`, `GET /api/sessions/:id/diff`, `POST /api/sessions/:id/commit`, `POST /api/sessions/:id/discard`, `POST /api/sessions/:id/pr` |
| Runs | `GET /api/runs/:id`, `POST /api/runs/:id/cancel`, `GET /api/runs/:id/events` (SSE), `GET /api/runs/:id/egress` (the run's hosts) |
| Work | `GET /api/threads/:id/work` (the chat's Work strip, its children's rows after), `GET /api/space/egress?days=7&refused=false` (the space's hosts, 30 days at most) |
| Approvals | `GET /api/approvals`, `GET /api/approvals/:id`, `POST /api/approvals/:id/decision`, alias `POST /api/runs/:id/approvals/:approvalId` |
| Agents | `GET/POST /api/agents`, `GET/PATCH/DELETE /api/agents/:id`, `GET /api/agents/:id/profile`, `POST /api/agents/:id/pause`, `GET /api/agent-status`, `GET /api/agent-editor/options`, `POST /api/agent-editor/draft`, `POST /api/agent-editor/revise` |
| Skills | `GET/POST /api/skills`, `GET/PATCH/DELETE /api/skills/:id`, `POST /api/skill-editor/draft` |
| Team | `GET/POST/PUT /api/team/edges`, `DELETE /api/team/edges/:id`, `GET /api/team/suggested` |
| Workspaces | `GET/POST /api/workspaces`, `PATCH/DELETE /api/workspaces/:id`, `POST /api/workspaces/:id/check` |
| Credentials | `GET/POST /api/credentials`, `PATCH/DELETE /api/credentials/:id` (write-only secrets) |
| Budget | `GET/PATCH /api/budget` |
| Plugins | `GET /api/plugins`, `GET/PATCH /api/plugins/:id`, `POST /api/plugins/:id/health`, `POST /api/plugins/:id/actions/:action`, `GET/POST /api/plugins/:id/install`, `GET/POST /api/plugins/:id/sign-in`, `POST /api/plugins/:id/sign-in/code`, `POST /api/plugins/:id/sign-in/cancel` |
| Market | `GET /api/market`, `GET /api/market/extras`, `POST /api/market/team`, `GET/DELETE /api/market/:id`, `POST /api/market/:id/install`, `POST /api/market/:id/undo`, `POST /api/market/:id/update` |
| Automations | `GET/POST /api/automations`, `GET/PATCH/DELETE /api/automations/:id`, `GET /api/automations/node-types`, `GET /api/automations/catalog`, `POST /api/automations/validate`, `GET /api/automations/bundled`, `POST /api/automations/bundled/install`, `POST /api/automations/:id/run`, `GET /api/automations/:id/runs`, `POST /api/automations/:id/duplicate`, `GET /api/automations/:id/update-preview`, `POST /api/automations/:id/update`, `GET /api/automation-runs/:id`, `POST /api/automation-runs/:id/cancel`, `POST /api/automation-runs/:id/retry`, `POST /api/automation-runs/:id/steps/:nodeId/decision` |
| Pages | Mounted from `@polvo/pages` (`pagesRoutes`) under `/api/pages`; publishing asks for approval (202 `needs_approval`) |
| Push (per owner, no space) | `GET /api/push`, `POST /api/push/subscriptions`, `DELETE /api/push/subscriptions/:id`, `POST /api/push/unsubscribe`, `PATCH /api/push/prefs`, `POST /api/push/test`, `POST /api/push/presence`. Off (503 `not_configured` on subscribe and test) without `POLVO_VAPID_PUBLIC_KEY`, `POLVO_VAPID_PRIVATE_KEY`, `POLVO_VAPID_SUBJECT`. `src/push/` holds the sender (RFC 8291/8292 on node:crypto) and the notifier, which listens to `approval.requested` and `run.finished` |

SSE (`GET /api/runs/:id/events`): opens with `: stream open`, then `id/event/data` frames, and a
`: ping` comment every 15 s. Resume with `?after=<seq>` or `Last-Event-ID`.

Drafting helpers (`*-editor/*`) answer 503 `not_configured` when `POLVO_OPENROUTER_API_KEY` is unset.

When `POLVO_WEB_DIST` is set, the web build is served with history fallback: a GET outside `/api`
without a file extension gets `index.html`.

## Pending DTOs

Shapes the API uses that `packages/shared` does not have yet live in `src/dto/pending.ts`, each
with a one-line note. They move to shared at contract freeze:

- `threadResetInputExt`, `threadSettingsInputExt`: `decision` (commit, discard, carry) and
  `commitMessage` for the unsaved-work question.
- `unsavedWorkDetails`: the 409 `details` for unsaved work.
- `automationEdgeExt`, `automationNodeExt`, `automationInputExt`, `automationPatchExt`: edge
  `sourcePort`, and `dailyCapMicrousd`.
- `automationFactsExt`: `issues`, `runnable`, `triggerSummary`, `nextRunAt`, `updateAvailable`, `edited`.
- `automationRunActionInput`: the empty body of cancel and retry.
- `healthSchema`: `GET /health`.
- `approvalDecisionInputExt`: `remember`.
- `discardInput`: `confirm`.
- `storedAttachmentPending`, `threadClearedPending`: internal shapes.
- Notes with no shape change: `lastMessage.from` is inferred; typed slash commands have no
  engine entry point.

Mapping decisions in the manage and settings routes (no shape change): the budget is stored
weekly and shown monthly (x 52/12; "no limit" is a 100,000 USD sentinel); agent `traits` are kept
as the style block of the instructions (`traitsInInstructions` in shared reads them back); a
`pluginId: "slack"` credential fills the Slack plugin's bot-token slot, other plugin keys go
through `PATCH /plugins/:id { secrets }`; plugin health `checkedAt` lives in memory per process;
team lines have a composite key, and their `id` is a stable uuid derived from the pair.
