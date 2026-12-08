# Mock transport

An in-browser stand-in for the polvo API. The web app runs end to end without a backend: same
paths, same DTOs (`@polvo/shared`), same error bodies, same SSE run stream. When the real API or
`@polvo/shared` contract changes, update the matching mock route and fixture in the same pull
request.

## Turning it on and off

| Command                    | Transport                                |
| -------------------------- | ---------------------------------------- |
| `pnpm dev`                 | mock (default in dev)                    |
| `VITE_MOCK=0 pnpm dev`     | real API through the dev proxy (`:4420`) |
| `pnpm build`               | real API, no mock code in `dist/`        |
| `VITE_MOCK=1 pnpm build`   | mock, as a lazy `mock-*.js` chunk        |

## How the switch works

The app reaches the network in exactly two places, both in `src/api/transport.ts`:

- `transportFetch(url, init)`, used by `request()` in `client.ts`;
- `openEventSource(url)`, used by `subscribeRun()` in `sse.ts`.

Each function checks `import.meta.env.VITE_MOCK === "1"` inline. When the flag is set, it does
`await import("../mock")` and hands the call to `mockFetch` or `openMockEventSource`. Otherwise it
calls `fetch` or `new EventSource`.

`vite.config.ts` defines the flag as a constant, so Rollup folds the branch and drops the dynamic
import. With the flag off, no mock code ships. This was checked by grepping `dist/` after a build.

Views never import this folder. An ESLint `no-restricted-imports` rule enforces it for
`src/routes`, `src/components` and `src/layout`. They go through `src/api`, which does not know
which transport is live. The one mock-aware call is `canResetDemoData()` (= `isMockTransport()`),
which shows the Reset button in Settings → General. That button hits `POST /__mock/reset`, which
puts the demo back to a fresh install (see "Sign-in and first run").

`createMockServer` (and `configureMockServer`) take `resume: false` to leave a fixture run that is
in flight exactly where the fixture left it. Tests use it to assert on a "working" agent; the
browser resumes such runs on load, as it does after any reload.

## Layout

| File              | What it does                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `index.ts`        | Singleton entry (`mockFetch`, `openMockEventSource`, `configureMockServer`, `resetMockData`)      |
| `server.ts`       | `createMockServer`: URL parsing, latency, route dispatch, errors as `ApiErrorBody`, `MockEventSource` |
| `router.ts`       | `RouteTable`: `METHOD /path/:param` patterns. Static segments beat params, so order does not matter |
| `http.ts`         | `route()`, `MockContext`, `HttpError` helpers (`notFound`, `conflict`, `invalid`), zod `parse()` |
| `store.ts`        | `MockDb`: named tables keyed by `id`, seeded from `fixtures/`, debounced save to localStorage    |
| `player.ts`       | `RunPlayer`: plays scripted run events into the store, with approval pauses, expiry and resume after reload |
| `scripts.ts`      | Builds a run's events from the prompt (see below)                                                |
| `types.ts`        | Row types (DTO plus `spaceId`) and table names `T`                                               |
| `fixtures/*.ts`   | Seed data, one file per domain. Stable ids come from `fid(kind, n)`                              |
| `domains/*.ts`    | Route handlers, one file per domain. `domains/index.ts` collects them                            |

Persistence is localStorage key `polvo.mock.v1`, so edits survive a reload. "Reset demo data" in
Settings → General starts over as a fresh install; `?demo=1` reseeds the samples. The default latency is 80 to 220 ms per request. Runs play
at realistic pace: text arrives in 30 to 60 ms chunks and a tool call takes 0.4 to 1.2 s. Both are
options (`latency`, `pace`); tests switch both off, and an unpaced run plays in a single tick,
stopping only where its script waits for an approval.

## Scripted runs

Every message starts a scripted run. A word in the message picks the script (`SCRIPT_TRIGGERS` and
`pickScript` in `scripts.ts`). The table is read top to bottom and the first match wins, so
"fix the page" builds a page. Words match whole, in any case.

| Say a message with…                                    | Script       | What you get                                                                 |
| ------------------------------------------------------ | ------------ | ---------------------------------------------------------------------------- |
| expire, expires, timeout                               | `expire`     | An approval that nobody has to answer: it expires after 20 seconds            |
| budget, expensive, limit                               | `budget`     | A warning, then the run stops at the per-task limit ("Paused at the spending limit") |
| fail, crash, break                                     | `failure`    | A step fails twice, then the run fails with a plain reason and "Try again"    |
| restart, reboot                                        | `restart`    | The app restarts mid-command: the restart notice, the step closed, "Ended by a restart after …" |
| compact, tidy, summarise, summarize                    | `compact`    | The program tidies its own context mid-run: a "Context tidied up" line        |
| page, site, website, landing                           | `page`       | Builds a page (it really appears under Pages) and posts a card: preview, publish |
| long, essay, explain, detail                           | `long`       | A long streamed answer with headings, a list, a table, code and a link        |
| steps, investigate, audit, thorough                    | `steps`      | Many steps (one of them fails and is retried), then a short answer            |
| tools, terminal                                        | `tools`      | Calls as ACP reports them: a kind on each, a command that arrives after its call started, an allowed command folded into its call, a diff, output and exit codes. Its first five calls come with no words between them, so they fold into one line once done |
| screenshot                                             | `screenshot` | Takes a screenshot and reads it: the picture shows, open                      |
| screenshots                                            | `screenshots`| Reads five screenshots in a row: one grid of thumbnails                       |
| image, picture, sketch, chart, draw                    | `image`      | A picture in the conversation                                                 |
| computer, unattended, shell                            | `computer`   | A run that works without asking: what it may do is behind "About this run", an allowed command is a step |
| approve, install, deploy, push, run                    | `approval`   | Steps, then an approval card. Approve or Deny picks the branch                |
| delegate, ask, research                                | `delegation` | Hands a task to a helper, whose own run plays a few steps; its row opens to that run. With "impossible" in the message the helper fails (needs an agent it may ask) |
| fix, change, edit, write, refactor, add, update        | `diff`       | Changes to keep or discard, one private file among them (needs a workspace)   |
| anything else                                          | `default`    | A plain streamed answer                                                       |

Two more things a message can steer: the word **cursor** makes the router pick Cursor (where that
plugin is on), and a first message longer than 160 characters makes it pick the larger model.

Where each one is reachable by hand:

- **Shop Assistant** (COBU) has a workspace that was added by URL and two helpers, so every script
  runs there, and its changes can become a pull request.
- **Zine Editor** and **Lesson Writer** (polvera) work in a local folder: changes can be kept or
  discarded, there is no pull request to offer.
- An agent without a workspace or without helpers answers `diff` or `delegation` words with a
  plain reply.

Events use the kernel's vocabulary (`packages/kernel/README.md`, "Run events"): a run starts
`queued`, a new conversation's first run says `segment.started` and `router.picked`, every tool
call is `tool.started` … `tool.finished`, and every run ends with `usage`, `report`, then the
terminal `run.status`. A run that waits for an OK is still `running`; the approval is a row of its
own (`/approvals`). Timings come from a generator seeded with the run id, so a given run always
plays the same way. `buildLongScript` makes the 25-minute run that keeps one fixture agent
"working" in the demo.

**While a run is going, a new message is queued**, not refused: it comes back with
`status: "queued"` and `run: null`, shows in the scroll, can be removed
(`DELETE /threads/:id/messages/:messageId`), and starts its own run when the current one ends.

## Threads

A thread is a chat with an agent in a space (its default chat, an extra chat, a channel thread or
a child chat), or the place a routine posts its runs
(`packages/shared/src/threads.ts`). It is what the chat list and the thread screen read; sessions
and runs stay underneath as the engine's units.

- **Every agent has a thread, and so does every automation that is switched on.** Nothing creates
  them by hand: `ensureThreads(ctx)` in `domains/threads.ts` adds the missing rows on every thread
  request and drops the ones whose agent or automation is gone. The agents and automations
  handlers know nothing about threads.
- **A thread row stores only what cannot be derived**: the current segment, where the visible
  history starts (`/clear`), when it was last read, and its dividers. The preview line, the unread
  count and the state (`idle`, `working`, `waiting_approval`, `error`) are computed on every read
  from messages, runs, approvals and automation runs, so they are never stale.
- **A thread is read in pages, newest first.** `GET /threads/:id/messages` answers the newest 40
  items with the run in flight, the current session and the approvals still waiting;
  `?before=<prevCursor>` answers the page before it (no run, no session), until `prevCursor` is
  null. Each page carries the runs its messages started and all events of the finished ones.
- **A segment is one engine session.** The first message of a segment creates the session lazily.
  `POST /threads/:id/reset` with `{ mode: "new" }` ends the segment and leaves a divider;
  `{ mode: "clear" }` also hides everything before it and sets `clearedAt`. Both answer 409 while
  a run is active or while the segment has changes nobody kept or discarded.
- **`PATCH /threads/:id`** changes what the conversation thinks with and where it works. Another
  model of the same program applies from the next message. Another program or workspace ends the
  segment (divider `new` or `workspace-changed`). Before the first message it is only remembered.
- **Dividers** are segment boundaries: `new`, `compact` (the engine summarised a full conversation
  and carried on in a new one) and `workspace-changed`. When the program tidies its own context
  the segment stays, and the run records `context.compacted` instead.
- **Pictures**: `POST /threads/:id/attachments` takes `{ name, mediaType, dataUrl }` (JSON here,
  multipart on the real API; only `uploadAttachment` in `src/api/threads.ts` knows) and answers an
  attachment whose id goes in the message's `attachmentIds`. Large pictures are scaled down
  before they are stored.
- **Unread** = finished runs since the thread was last opened. `POST /threads/:id/read` clears it;
  the thread screen calls it on open and when a run ends in view.
- A routine's thread takes no messages (409). Its items are `routine_run` cards.

What the fixtures show, in the space the demo opens on (polvera):

| Thread                   | State                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| Zine Editor              | idle, unread; **a long thread**: about 300 messages over six weeks, five conversations (ended by hand and by tidying up), a built page along the way. Scroll up to page through it |
| Researcher               | **mid-run** ("Working…"), with a "Context tidied up" line in it     |
| Lesson Writer            | **waits for an approval**; two conversations with a divider, and a task handed to Researcher |
| Reviewer                 | delegate-only: has a thread, but the chat list hides it            |
| Morning research digest  | **routine** with run cards, unread                                 |

Other spaces add a thread whose changes can become a pull request (COBU, Shop Assistant), a
segment with unsaved changes that makes `/new` ask first (Mavu, Builder) and never-used threads
with suggested first messages (Mavu).

After a change to the fixtures, data saved earlier in the browser is stale: use "Reset demo data".

## Sign-in and first run

The demo starts set up and signed in as the fixture owner (any password works for them). `GET /me`
answers 401 otherwise, and the app's guard then asks `GET /setup`: a fresh install goes to
`/welcome`, everyone else to `/sign-in`. `POST /setup` creates the owner (name, email and a hashed
password, kept in the `authOwner` table), the first space, the main agent (`lead`: `core/lead`
renamed, with the chosen face and traits) and its team (`team`: starter ids), with a line from the
main agent to each; that owner then signs in with their own password only.

To walk the first run by hand (mock builds only; a real API build ignores all of these):

| Do this | And you get |
| --- | --- |
| Open `http://localhost:4410/?fresh=1` | A fresh install, Claude Code ready, Cursor not installed: after the account, `/start` goes straight to _Say hi_ |
| `?fresh=1&machine=login` | Claude Code installed but not signed in: `/start` shows _Connect_ with _Log in with your Claude account_ and _Paste a key instead_ |
| `?fresh=1&machine=none` | Nothing installed: _Connect_ starts with _Install Claude Code_ |
| `?fresh=1&machine=manual` | Claude Code installed by hand, not signed in, on a server that installs and signs in nothing itself: _Connect_ says what to run by hand (the plugin's `by_hand` scenario) |
| add `&code=1` | Setup asks for a setup code on its first screen. The mock's code is `polvo-demo`; open `/welcome?fresh=1&code=1#code=polvo-demo` to have the installer's link fill it in |
| Settings → General → **Reset demo data** | A fresh install (default machine) |
| `?demo=1` | The sample spaces, agents and chats back, signed in |

The switches are read once per page load, before the first `GET /me`, and then removed from the
address bar (`applyReviewSwitches` in `src/api/auth.ts`). Under them sit `POST /__mock/fresh-install`
(`{ machine?, code? }`) and `POST /__mock/sample-data`. After the account, the space's Claude Code
plugin plays the same machine; _Do this later_ on _Connect_ shows _Say hi_ without a program.

`GET /setup?recheck=1` looks for the programs again; `GET /setup` also lists the ready-made agents
offered as the main agent's team (`starters`, from the bundled catalog's agents) and the main
agent's template (`lead`, with its first message).

## Endpoints

All paths sit under `/api`. Space-scoped routes need an `x-space-id` header (`?space=` for SSE),
or they answer `space_forbidden`. `/me`, `/setup`, `/auth/*`, `/about` and `/spaces` are host-level.

```
GET    /me
GET    /setup                        POST /setup
POST   /auth/sign-in                 POST /auth/sign-out
GET    /spaces                       POST /spaces              PATCH /spaces/:id
GET    /harnesses

GET    /threads                      → { items: Thread[] }, newest activity first
GET    /threads/:id                  PATCH /threads/:id   { harness?, model?, workspaceId? }
GET    /threads/:id/messages?before=&limit=   → ThreadTranscript: one page, newest first
POST   /threads/:id/messages         → { message, run | null }   (201; queued while a run is going)
DELETE /threads/:id/messages/:messageId      (a queued message only; 409 once sent)
POST   /threads/:id/attachments      { name, mediaType, dataUrl } → Attachment (201)
POST   /threads/:id/reset            { mode: "new" | "clear" }
POST   /threads/:id/read

GET    /sessions                     POST /sessions
GET    /sessions/:id                 PATCH /sessions/:id
POST   /sessions/:id/messages        → { message, run }
GET    /sessions/:id/diff
POST   /sessions/:id/commit          → { session, commit, skipped }   (private files are left out)
POST   /sessions/:id/discard
POST   /sessions/:id/pr              → a pending Approval (201); the pull request opens on approve.
                                       A folder with openPrsUnasked: approved at once, opened now
GET    /threads/:id/proposals        → { items }: the lead chat's stack, bottom first, then the ended
POST   /threads/:id/proposals        { workspaceId?, title?, body?, draft?, stack } → the proposal (201)
GET    /proposals                    GET /proposals/:id        PATCH /proposals/:id
POST   /proposals/:id/decision       { decision: "approve" | "reject" | "retry", note? } → { proposal, outcome }
POST   /proposals/:id/approve-stack  POST /proposals/:id/withdraw
GET    /approvals?status=            GET /approvals/:id
POST   /approvals/:id/decision       { decision: "approve" | "deny" }   (409 once answered)
GET    /runs/:id                     POST /runs/:id/cancel
GET    /runs/:id/events?after=&space=   (SSE, one event name per RunEvent type)
GET    /runs/:id/image?path=         (a picture the run read: the screenshot drawn by `pictures.ts`)
POST   /runs/:id/approvals/:approvalId  (older spelling of the decision route, kept as an alias)

GET    /agents                       POST /agents
GET    /agents/:id                   PATCH /agents/:id         DELETE /agents/:id
GET    /skills                       POST /skills
GET    /skills/:id                   PATCH /skills/:id         DELETE /skills/:id
GET    /team/edges                   POST /team/edges          DELETE /team/edges/:id

GET    /automations                  POST /automations
GET    /automations/node-types       GET /automations/catalog  POST /automations/validate
GET    /automations/bundled          POST /automations/bundled/install
GET    /automations/:id              PATCH /automations/:id    DELETE /automations/:id
POST   /automations/:id/duplicate    GET /automations/:id/update-preview
POST   /automations/:id/update       POST /automations/:id/run GET /automations/:id/runs
GET    /automation-runs/:id          POST /automation-runs/:id/cancel
POST   /automation-runs/:id/retry    POST /automation-runs/:id/steps/:nodeId/decision

GET    /pages
GET    /pages/:name                  DELETE /pages/:name
POST   /pages/:name/deploys/:version/publish
POST   /pages/:name/unpublish

GET    /plugins                      PATCH /plugins/:id
GET    /plugins/github/overview      GET /plugins/github/limits
GET    /plugins/github/connection    POST /plugins/github/connection   DELETE /plugins/github/connection
POST   /plugins/github/connection/check
GET    /plugins/github/repos         PATCH /plugins/github/repos/:owner/:repo
       (a PATCH that renders a repo's automation adds Vero and Ayan from the Market's catalog
        when the space lacks them, each one added with a line from the main agent, as the API)
POST   /plugins/github/repos/:owner/:repo/pause   POST /plugins/github/pause
POST   /plugins/github/repos/:owner/:repo/automation/reset   { discardEdits: true }
GET    /plugins/github/runs?limit=&cursor=        GET /plugins/github/runs/:id
POST   /plugins/github/demo          (mock only: { scenario }, see fixtures/github.ts)
POST   /plugins/github/questions/:id/answer       POST /plugins/github/questions/:id/answer/post
       (the review queue's question; a note with "offline" plays a failed post on GitHub)
POST   /plugins/github/repos/:owner/:repo/pulls/:number/run
       (the review queue's "Try again": it starts, but the review cap stop, which is skipped again)
POST   /plugins/github/runs/:id/dismiss
       (the review queue's "Dismiss": any GitHub entry but the question; it stays off until run again)
GET    /market                       POST /market/:id/install

GET    /dictation                    POST /dictation   (a fixed sentence after a short wait; the
       localStorage key polvo.mock.dictation, off or no_api_key, plays a space without the plugin)
GET    /calls/voices                 (polvo.mock.voices: empty, error or truncated)
POST   /calls                        POST /calls/:id/end
GET    /calls/:id/events?space=      (SSE: a scripted call with a hand-off and an approval; no ElevenLabs)
GET    /calls                        GET /calls/:id            DELETE /calls/:id
PUT    /calls/:id/screen             (204, 404 once over; the last report: lastMockCallScreen(), or
       window.__polvoMockCallScreen in the browser console)

GET    /workspaces                   POST /workspaces
PATCH  /workspaces/:id               DELETE /workspaces/:id
POST   /workspaces/:id/check
GET    /credentials                  POST /credentials
PATCH  /credentials/:id              DELETE /credentials/:id
GET    /budget                       PATCH /budget
GET    /space/settings               PATCH /space/settings
GET    /about                        GET /programs   (host-level; ?recheck=1)

POST   /__mock/reset                 (mock only: back to a fresh install)
POST   /__mock/fresh-install         (mock only: { machine?, code? })
POST   /__mock/sample-data           (mock only: the sample data, signed in)
```

The test `test/mock-router.test.ts` checks the core of this list against `RouteTable.list()`.

## Adding a domain

Example: a domain called `widgets`.

1. **Contract.** Add the DTOs and zod inputs to `packages/shared/src/widgets.ts`, then export them
   from `packages/shared/src/index.ts`.
2. **Client.** Write `src/api/widgets.ts` with plain functions over `request()`, plus hooks on
   `useSpaceQuery` and `useInvalidateSpace`. Re-export it from `src/api/index.ts`.
3. **Fixtures.** Write `src/mock/fixtures/widgets.ts`. Add a `K.widget` kind in `fixtures/ids.ts`
   for stable ids. Add the table to `T` in `types.ts` and to `seed()` in `fixtures/index.ts`.
   (A handler can also create a table lazily with `ctx.db.table<MyRow>("my-table")`.)
4. **Handlers.** Write `src/mock/domains/widgets.ts` and export `routes`, built with `route()`.
   Validate bodies with `parse(schema, ctx.body)`, scope rows with `ctx.space()`, and return DTOs
   through `strip()`. Then add `...widgets` to `allRoutes` in `domains/index.ts`.
5. **Views.** Write `src/routes/widgets/index.tsx` exporting `widgetsRoutes` and spread it in
   `src/router.tsx`. Build each screen on `PageScaffold` (docs/design/ux.md). A new top-level
   place is a design decision: it goes through `docs/design/ux.md` before `src/layout/places.ts`.
   Something tucked into Settings gets a row in `src/layout/destinations.ts`.
6. **Tests.** Add a smoke case to `test/routes.test.tsx`. If the domain has real logic, add a
   handler test too.

Fixture content must be plausible and generic. Never put real people, secrets, or tokens in it,
not even fake ones that look real. Credentials are metadata only: the mock never keeps a secret
value and never returns one.

## Tests

`test/helpers.tsx` provides:

- `startMockServer({ resume? })`: memory storage, no latency, unpaced runs (one tick each);
- `renderApp(path, { spaceId?, resume?, viewport? })`: the full app on a memory router;
- `mountApp(path)`: remounts on the same mock data, which is how tests simulate a reload;
- `stubViewport("phone" | "tablet" | "desktop")`: jsdom has no layout, so tests say how wide the
  window is. Without it the app behaves as on a desktop.

`test/mock-threads.test.ts` covers the thread handlers (paging, queueing, reset, settings) and the
sign-in, budget and about handlers. `test/mock-player.test.ts` covers the run player (approvals,
expiry, stopping). `test/shell.test.tsx` covers the frame: dock, chat list, Settings entries, back,
phone or wider, the jump sheet.

Chat: `test/chat-run.test.ts` proves that what streams equals what replays, for every script;
`test/chat-history.test.ts` covers paging, the timeline and scroll anchoring;
`test/chat-commands.test.ts` the slash commands, drafts and first messages;
`test/chat-flow.test.tsx` walks threads end to end and `test/chat-cards.test.tsx` every card and
the composer. `test/chat-helpers.ts` has what keeps them quick on a busy machine: keys typed with
no pause, the message box found inside the composer instead of by role over the whole page, text
pasted rather than typed where the typing is not the point. To hold a run still in a test, send a
message with an approval word (it waits for the answer) or open a fixture thread with
`resume: false`; do not count timer ticks.
