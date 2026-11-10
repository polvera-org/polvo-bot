# The contract between the web app and the API

2026-11-10, Nova. This is the `contract-freeze` step. The web app was built against an in-browser mock; the API was built against the real packages. They now meet. This file says who wins when they differ, who may edit what while the integration steps run in parallel, and what is already known to differ.

## 1. Rules

1. **`packages/shared/src/*.ts` is the one contract.** Both sides parse with its zod schemas. Nothing in `apps/api/src/dto/pending.ts` survives integration: each entry moves into `packages/shared` or is deleted.
2. **The screen's needs win.** The screens are what the owner will use. If a screen needs a field, a route or a behaviour the API lacks, the API gains it, computed from the real packages. Only when the real system truly cannot provide it does the screen change, and then it says so in plain words rather than hiding a control that does nothing.
3. **The real system's behaviour wins over the mock's shortcuts.** Where the mock pretended (publishing a page in one step, a run that never asks permission, an instant result), the screen is changed to show what really happens: waiting for the owner's OK, a run in progress, a refusal with its reason.
4. **Names and shapes with no loss either way: the cheaper change wins**, and the mock is updated to match, so the web app's own tests keep describing the real contract.
5. **The mock stays.** `VITE_MOCK=1` must keep working with the frozen shapes (web tests and offline design work depend on it). `VITE_MOCK=0` is the product.
6. **No dead controls.** After integration every control on a screen either works against the real server or is removed. A feature the server cannot do yet is removed from the screen and listed in the step's report.
7. **Errors are `{ error: { code, message, details? } }`**, and the web shows `message` or a plain-words mapping of `code`. A 401 anywhere sends the owner to sign-in and brings them back.

## 2. Who may edit what during integration

Each integration step owns its domains end to end: the shared contract file, the API route file, the web API client, the mock handlers and fixtures, and the screens' data handling. Visual design is not theirs to redo.

| Step | Shared (`packages/shared/src/`) | API (`apps/api/src/routes/`) | Web client and mock (`apps/web/src/api/`, `mock/domains/`, `mock/fixtures/`) | Screens (`apps/web/src/routes/`) |
| --- | --- | --- | --- | --- |
| `integrate-chat` | `auth`, `common`, `errors`, `run-events`, `sessions`, `spaces`, `threads` | `instance`, `runs`, `sessions`, `spaces`, `threads` | `auth`, `chat`, `threads`, `spaces`, `client`, `transport`, `sse`, `queryClient` | `auth/`, `chat/`, `layout/*`, `state/*`, `router.tsx` |
| `integrate-manage` | `agents`, `skills`, `team`, `plugins`, `market`, `settings`, `credentials`, `workspaces` | `agents`, `skills`, `team`, `plugins`, `market`, `settings`, `apps/api/src/market/` | `agents`, `agentHelp`, `skills`, `team`, `plugins`, `market`, `settings` | `agents/`, `skills/`, `team/`, `plugins/`, `market/`, `settings/` |
| `integrate-pages` | `pages` | the routes inside `packages/pages` | `pages` | `pages/` |
| `integrate-automations` | `automations` | `automations`, `dto/automation.ts` | `automations*` | `automations/` |

Shared files that more than one step may need (`apps/api/src/dto/map.ts`, `load.ts`, `pending.ts`, `apps/web/src/api/hooks.ts`, `index.ts`, `packages/shared/src/index.ts`, `apps/web/src/mock/README.md`): touch only the lines of your own domain, prefer adding a new file for your domain, and never reformat. A change you need in another step's files: ask for it in your report, and work around it in yours meanwhile.

Engine and package defects found on the way: a small, obvious fix goes in its own clearly named commit and is listed in the report; anything larger is reported, not attempted.

## 3. How a domain is proven

No browser automation. Each step proves its domains with:

- **Live contract tests** in `apps/api/test/contract/<domain>.test.ts`: the composed server from `apps/api/test/e2e/support/stack.ts` (real Postgres, fake harness, random ports), called with exactly the paths, methods and bodies the web client sends, every response parsed with the shared schema the web client expects. One test per client function. If the web client's request functions can be imported and pointed at the test server without a browser, drive them directly; that is the stronger proof.
- **The web app's own tests**, still on the mock, updated to the frozen shapes.
- **A walk through the built stack by hand over HTTP** (`curl` with a cookie jar, on spare ports and the step's own database, never the database named `polvo`): the domain's main journey from the owner's point of view, start to finish.

## 4. Facts about the real server

- Base URL in development: `http://localhost:4410`; Vite forwards `/api` to `127.0.0.1:4420`. Use `localhost` everywhere, including pages on 4430: the sign-in cookie belongs to the host name.
- A state-changing request must carry `Origin` equal to `POLVO_PUBLIC_URL`'s origin, or `sec-fetch-site: same-origin`.
- The space travels in `x-space-id`; `EventSource` and `<img>` pass `?space=` instead.
- Run events: `GET /api/runs/:id/events?space=<id>`, resumable with `Last-Event-ID`.
- Setup: `GET /api/setup` (starters, which programs are ready, `?recheck=1`), `POST /api/setup` once (answers 409 afterwards). No setup code on loopback in development.
- Sessions last 30 days. `polvo reset-password --email <email>` is the way back in.
- No OpenRouter key is set on this machine: the router falls through to the agent's default program and model, and the drafting helpers answer 503 `not_configured`. Screens that offer "write it for me" must offer the manual path first and explain the missing key once, with the way to Settings.

## 5. Known differences, by domain

**Chat (`integrate-chat`)**
- Typed slash commands have no server entry point: `/new`, `/clear`, `/diff`, `/commit`, `/discard`, `/pr`, `/stop`, `/model` are client commands that call routes (`POST /threads/:id/reset`, session actions, `POST /runs/:id/cancel`, `PATCH /threads/:id`).
- `/new`, `/clear` and settings changes can answer 409 with `details.reason = "unsaved_work"` (files, additions, deletions, options): the screen asks commit, discard or carry, then repeats the call with `decision` (and `commitMessage`).
- Approvals: `POST /approvals/:id/decision` takes `remember` ("always allow"); deciding twice is 409 and the card shows the stored answer. An expired approval has its own outcome.
- A page card in chat does not publish in one step: publishing raises an approval ("waiting for your OK"), then goes live.
- Delegation: `delegation.started` links to `/chat/:threadId/work/:childSessionId`; a helper's approval arrives as a normal `approval.requested` in the parent run with `details[0] = { label: "Asked by", … }`; `delegation.finished.summary` may be empty. Three new notice codes exist: `delegation_refused`, `delegation_stopped`, `delegation_interrupted`.
- The run cost field is `costUsd`. `lastMessage.from` is inferred from the message role. A new agent gets a thread when it is created.
- A deleted agent's thread stays readable, marked "agent deleted" (the mock drops it).
- Without a router key a "router skipped" notice is recorded on every segment: do not show it. The pick line ("Using Claude Code · Sonnet") stays as one quiet line.
- Attachments: `POST /threads/:id/attachments`, served from `GET /threads/:id/attachments/:attachmentId?space=`.

**Agents, skills, team, plugins, market, settings (`integrate-manage`)**
- Skills: "update available" needs `updateAvailable { version, summary }` and `POST /skills/:id/update`; the catalog needs `changeNote`. "Edited" means the source hash differs from the content hash.
- Team: `PUT /team/edges` (whole set), `GET /team/suggested` versus the API's `GET /market/extras` and `POST /market/team` (choose one pair); `inUse` on a line must be computed from active handed-off runs; the three-hand-off limit is enforced when a line is added; the mock-only `POST /team/demo` has no real counterpart, so its control shows only on the mock.
- Plugins: a disabled plugin shows empty `abilities`, `needs` and `contributes` (the screen wants them to explain what switching it on gives); health `checkedAt` lives in memory; actions are `POST /plugins/:id/actions/:action`; Slack's setup guide and app manifest are exported by the plugin and must be served to its settings screen; Cursor shows as installed but not ready until `cursor-agent login`, and is off by default.
- Market ids contain `/` and travel URL-encoded.
- Budget is stored per week and shown per month (×52/12); "no limit" is stored as a large placeholder: show "No limit", never the number.
- Credentials are write-only: the API never returns a value, and `pluginId` on create is ignored.
- Slack's "Who answers in Slack" setting is not honoured by the server yet.

**Pages (`integrate-pages`)**
- Publish answers 202 with an approval, not 200. The mock's optional `madeBy`, per-version `warnings` and `rejected` do not exist on the server.
- A page link without a session is 401; with one it redirects to a signed `/_v/<token>/` address.

**Automations (`integrate-automations`)**
- The server sends `invalid_graph`; the mock sends `validation_error` with the issues in `details`.
- A step waiting for the owner is its own state on the server; the mock uses `running` with `waitingFor`. Cancelled is spelled `cancelled` by the engine and `canceled` by the mock.
- Mock nodes require `kind` and `label`; computed fields (`issues`, `runnable`, `triggerSummary`, `nextRunAt`, `updateAvailable`, `edited`) are flat on the automation in the mock. Edges carry `sourcePort`. `dailyCapMicrousd` is in the API's pending list.
- Schedules use the space's time zone on the server and the browser's in the mock.
- Routes the screens use that must exist for real: `GET /automations/catalog`, `POST /automations/validate`, `GET /automations/bundled`, `POST /automations/bundled/install`, `GET /automations/:id/update-preview` (and a way to apply the update), `POST /automations/:id/run` with a note, `GET /automation-runs/:id`, `POST /automation-runs/:id/steps/:nodeId/decision`, `POST /automation-runs/:id/cancel`, the list of runs per automation, duplicate.
- The screens added optional fields: `disabledReason`, `lastRunId`, `lastRunSummary`, `waitingRunId`, per-step `costMicrousd` and `reason`, per-run `missedReason`.
- The mock's catalog fixture lacks `core.prompt_agent` and `core.send_message`; the real catalog comes from `editorCatalog`.
- Runs are polled; there is no stream for automation runs.
- A routine has its own thread in Chats; its runs post there.
