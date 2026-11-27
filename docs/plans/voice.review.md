---
title: "Voice: review-core (security and correctness before hand-offs)"
created: 2026-11-27
updated: 2026-11-27
tags: [review, voice, security, issue-64]
---

# Voice review-core (#64)

Branch `feat/voice` at `a08fade7`, reviewed against `origin/dev`. Flow step `review-core` in
`docs/plans/voice.flow.yaml`. I read the code and did not run it on this machine. The step check on
the check host is listed at the end.

**Verdict: PASS WITH FIXES.** No blockers. Three should-fixes, all small and all on the path that
ticket 9 (hand-offs) builds on. Fix them in ticket 9, as the flow plans.

Most installs are one owner on a Mac or a small VPS, and the ElevenLabs and OpenRouter keys can be
revoked, so the severities below are sized to that. Nothing here leaks a secret, crosses a space or
lets an outsider start a call.

---

## Blockers

None.

## Should-fix

### SF-1. On a desktop behind Tailscale Funnel, one rate-limit bucket is shared by every caller, so anyone can lock ElevenLabs out of live calls

- **Where:** `apps/api/src/modules/calls/voice.routes.ts:64` (`limiter.hit(req.ip)` before the key
  check). `apps/api/src/app.ts` `trustProxyOf` returns `false` unless `isolation === "users"`.
- **Failure:** On a Mac (`isolation: none`), Funnel connects to the voice port from 127.0.0.1, and
  `trustProxy` is off, so `req.ip` is `127.0.0.1` for every caller: ElevenLabs and strangers alike.
  Funnel hostnames appear in public certificate-transparency logs, so they are easy to find. A
  stranger sends 300 requests a minute with a bad key (or none). Each one is counted before the key
  is checked, the shared bucket fills, and ElevenLabs' real turns get 429. Every call in progress
  stalls and drops after ElevenLabs' three retries. Nothing leaks, but anyone on the internet can
  make calls unusable. The test `limits requests per client address` (voice.test.ts:268) encodes
  this behaviour: three 401s use up the limit for everyone.
- **Smallest fix:** Check the key first. It costs one map read and one SHA-256, and no body is read.
  Then count failures and passes separately: refused keys go to a failure limiter keyed by
  `req.ip` (refusals get 429), and accepted requests go to a limiter keyed by `check.keyId`.
  Strangers then fill only the failure bucket, and the real key keeps working. Change the test so
  it asserts that a good key still gets through after the failure limit is reached.

### SF-2. `parentSessionId` accepts any session of the agent, including an ended call or a chat segment

- **Where:** `packages/engine/src/runs/start.ts:167-180` (`parentSessionOf`).
- **Failure:** The check confirms only that the session exists in this space and belongs to the same
  agent. In ticket 9 the talker calls `ask_agent` as hang-up happens, which is a normal race
  (`endCallState` aborts the attempt, but a hand-off already in flight completes). The new run is
  then created under a call whose `ended_at` is set. The hang-up transcript (plan §7 "Hang-up",
  step 1) has already been built without it, so the task never appears in the call card. Any plugin
  with `runs` can also name one of the agent's chat-segment sessions as the parent. The run then
  becomes a hidden child of that chat, gets deleted with it (`root_session_id`), and session
  actions in it are refused.
- **Smallest fix:** In `parentSessionOf`, refuse unless `session.kind === "call"` and
  `session.endedAt === null`: `EngineError("invalid", "Work can be handed off only from a call
  that is still going.")`. If a later feature needs other parent kinds, widen the check then. Add
  the ended and non-call cases to `packages/engine/test/sessions/calls.test.ts:192`.

### SF-3. A turn's input has no size limit, so the per-turn budget check does not bound spend or first-word time

- **Where:** `packages/plugins/elevenlabs/src/talker/convert.ts:20` (`inputOf`) and
  `talker/turn.ts:66-76` (`messagesFor`). The body limit is 1 MiB (`voice.routes.ts:27`).
  `apps/api/src/fast-model.ts:25` checks a fixed estimate of 1 000 µUSD whatever the size of the
  prompt.
- **Failure:** There are two cases.
  - **Honest:** ElevenLabs sends the whole conversation on every turn. A long call (an hour or
    more) sends tens of KB per turn. Input cost and time to first word grow every turn until the
    8 s slow guard starts answering with its fixed line.
  - **Hostile:** Someone holding the voice key and a live conversation id sends 1 MiB bodies
    (about 250k tokens each), each new request cancelling the last (`beginAttempt`). A cancelled
    turn records no spend (the known gap), so the agent's weekly cap never trips, while OpenRouter
    bills for the input. This needs both secrets during a live call, so it is unlikely. The
    blast radius is an OpenRouter bill and a revocable key.
- **Smallest fix:** Cap what goes to the model in `toMessages` or `messagesFor`. Keep the system
  prompt and the newest items up to a character budget (for example 48 000 characters, the oldest
  dropped first, with one system line saying earlier talk was cut). The same 12 000-character idea
  is already planned for the carried transcript. Optionally, also record the 1 000 µUSD estimate
  as `estimated: true` spend when a turn is aborted after the request was sent, which closes the
  known gap.

---

## Notes

Ordered by area. Each note says what fails and the smallest fix.

**Listener and key**

1. `voice.routes.ts:79-84`: the audit write is not caught. This is the known open item. It is
   reachable only while a space is closing during a call (`lookup` needs a live scope, and
   `closeSpace` disposes it). It answers a 500 with no detail. Fix: wrap it in `try/catch`, log a
   warning, and go on, as `control.reached` already does on lines 91-95.
2. `voice.routes.ts:100`: the `close` listener is attached only after the audit write and
   `reached`. If ElevenLabs drops the request during those awaits, the abort is never signalled
   and the turn runs to the end (one wasted model call, at most 30 s). Fix: attach the listener at
   the top of the handler.
3. `voice.routes.ts:76` versus `:71`: a stranger can tell whether voice is on. A missing or bad key
   gets 401 once the plugin is loaded, and 404 without it. The plugin is bundled and always loaded,
   so in practice 401 means `POLVO_VOICE_URL` is set. That is acceptable. The design's sentence
   "the same 404 as any other path" applies to callers that already have the key, and the file
   header should say so.
4. `packages/kernel/src/points/voice.ts:73-77`: an unknown key id returns before the hash, and a
   known one hashes, so timing tells a stranger whether a 64-bit key id exists. It does not help
   anyone guess the 256-bit secret. Fine as it is.
5. Turning the plugin off in a space stops its key (the scope is disposed, so `lookup` misses).
   Turning it back on brings the same key back (`indexKey` in `enable`). This may be intended. If
   not, either regenerate on the first enable after a disable, or say in the README that only
   Regenerate revokes a key.
6. `packages/plugins/elevenlabs/src/keys.ts:81-93`, regenerate:
   - (a) Between `publish` (ElevenLabs holds the new key) and `put` (Polvo stores its hash), a turn
     of a live call gets 401. ElevenLabs retries, so this costs at most one turn. Acceptable.
   - (b) If `put` fails after `publish` succeeded (for example `ctx.data` at its 64 KB limit with
     many agents), ElevenLabs holds a key Polvo does not accept. The message then says "the old key
     still works", which is wrong: both keys now fail. Fix: catch a `put` failure on its own and
     say "Press Regenerate key again."
   - (c) Two presses at once can leave the stored secret id and the stored hash from different
     keys. Fix: one promise per space around `rotate`, as `state.inflight` already does for agents.
7. `X-Conversation-Id` lock: the key is per space, so a key holder can drive any live call in that
   space (at most `MAX_LIVE_CALLS` = 2). ElevenLabs is the only holder, so this is acceptable. The
   transcript's owner lines come from the request body (`talker/transcript.ts:55`). Anyone with the
   key and a live conversation id can therefore write "owner" lines that, after the hang-up ticket,
   are passed to the agent's real harness. Keep this in mind when that ticket builds the carried
   transcript, for example by marking it as heard through the voice service.
8. `apps/api/src/config/voice.ts:16`: `POLVO_VOICE_URL` accepts `http:`. Over plain http the voice
   key travels in clear on the public internet. Fix: allow `http:` only for loopback hosts (dev
   and tests), or add a config warning.
9. Host header, slowloris: the voice app reads no Host header and has no host routing, cookies or
   CORS, so the Host header changes nothing. Node's default `headersTimeout` (60 s) and
   `requestTimeout` (300 s) apply, and the body is read only after the key passes. Nothing to do.
10. Audit volume: every authenticated request writes one `voice.key_used` row to the append-only
    audit log, a few per turn and thousands per long call. Consider one row per call per minute,
    as `reached` already does with `REACHED_STORE_MS`.

**Talker**

11. When the hand-off becomes real (ticket 9), any call turn can start an agent run with owner
    origin, at most one per turn key, with no limit per call. Prompt injection through the chat
    summary (a summary can quote web content) can produce an `ask_agent` with an attacker's brief.
    Approvals still apply, because the origin is the owner. Fix in ticket 9: a small cap per call
    (for example 10 hand-offs) and a task line on the call screen for each, which is planned.
12. `talker/turn.ts:201`: `writeAgentLine` runs in `finally` after `endCallState`, so a cut-off
    agent line can be posted after the call session ended. The hang-up ticket should
    `await call.transcript.chain` before it builds the transcript, or `post` should refuse an ended
    call session.
13. A deleted agent's live call keeps going with the cached agent (`agentOf` is read once). Fix:
    the plugin's `agent.deleted` handler also ends that agent's live calls.
14. `packages/plugins/elevenlabs/src/agents.ts` (doc comment on `removeAgent`) still says "No
    kernel event tells a plugin that an agent was deleted yet". That is no longer true, so the
    comment should be updated.

**Calls routes and sessions**

15. After a restart, open call sessions (`ended_at` null) stay open for good unless a page that is
    still open calls `/end`. With SF-2 fixed they would also accept hand-offs. Fix: at boot, or the
    first time a space opens, end every `call` session whose id is not in the live map (an empty
    map after a restart).
16. `deleteCallSession` (`packages/db/src/usecases/engine.ts`) does not refuse a call that is still
    live (`ended_at` null). No route exposes it yet. When the Calls list adds `DELETE`, refuse
    unless the call is ended.
17. The plan's `GET /api/calls`, `GET /api/calls/:id` and `POST /api/calls/:id/tool-result` are not
    routed yet. The engine side exists. Tool results go through ElevenLabs client tools instead,
    which is a reasonable change. The calls flow should say which ticket adds the list routes.

**Migration**

18. `packages/db/src/sqlite/migrate.ts:71-77`: a database that already has a foreign-key violation
    (only possible after editing it by hand with foreign keys off, since the adapter always turns
    them on) now refuses every later migration. The message names the first table and parent but
    no row and no remedy, and it blames the migration that happened to run. Fix: run
    `foreign_key_check` once before the first pending file. If it is already broken, say so
    ("…already has N rows that break a foreign key (first: runs rowid 12 → sessions). Back up
    <path>, then inspect with `sqlite3 <path> 'PRAGMA foreign_key_check'`.") and refuse there,
    before any file runs.
19. If a migration fails after `PRAGMA legacy_alter_table = ON`, the pragma stays on for that
    connection. This is harmless, because `openFile` closes the connection on any migration error
    (`adapter.ts:245`). It is worth a comment next to the pragma.

**Web**

20. Microphone: the call screen's `checkMicrophone` stops its own tracks, and `link.end()` ends the
    SDK session on every exit path: hang-up, unmount (after one tick), `pagehide`, a server
    `ended`, a lost stream, and leaving while the call is starting or connecting
    (`controller.ts:194`, `:251`). The composer's recording is cancelled on unmount. Nothing goes
    to `localStorage`. The token stays in memory, is handed only to the SDK, and is never logged.
    Small gap: if the composer's `threadId` changes without an unmount, a recording in progress
    carries over to the new chat's box.
21. Design kit: the hang-up button is a solid danger button, which departs from the kit. That is the
    owner's call on taste. Noted only.

**Outside voice**

22. `apps/api/src/compose/build-path.ts:74-80`: the sandbox read list gains `@polvo/character`'s
    real directory, the same treatment `@polvo/ui` already gets. In a dev checkout that is
    `packages/character` (source, Python tools, the mesh). It holds no secrets and nothing is
    writable. Fine.
23. `agent.deleted` kernel event: it is emitted after the commit by both deletion paths (the agents
    route and the market's `removeRecord`). Any plugin may declare `emits: ["agent.deleted"]` and
    fake it, which would at worst make the ElevenLabs plugin delete an ElevenLabs agent that is
    rebuilt on the next call. This matches how every other event works. Fine.
24. `FastModel` is a new space-bound service, so any plugin that declares `fast-model` can spend
    the owner's OpenRouter key for any `agentId` in its space, including that agent's granted keys.
    Plugins run in the process and are trusted, so this is the same exposure as `runs`. Noted so
    the plugin docs list `fast-model` among the services that spend money.

---

## Design deviations I consider wrong

- None of substance. The one gap against the design is SF-2: plan §7 describes hand-offs "from a
  call", but the engine accepts any parent session.

## Tests that assert too little for a security property

- `apps/api/test/contract/voice.test.ts:268`: asserts that bad keys exhaust the shared limit, but
  never that a good key still passes (see SF-1).
- `packages/plugins/elevenlabs/src/testing/fake-conversation.ts:124` always sends `tools: []`, so no
  test shows that tools ElevenLabs sends in the request are ignored. Add one turn whose body names
  a `run_shell` tool, and assert that the model was offered exactly `TALKER_TOOLS`.
- `packages/db/test/sqlite/adapter.test.ts:102` covers the happy path well (rows, references,
  indexes, pragmas). It does not cover a failure in the middle of a file (the database stays at
  0005, the pragmas are restored, no `_old` table is left) or an existing violation (the refusal
  and its wording).
- `packages/engine/test/sessions/calls.test.ts:192` lacks a parent that is an ended call or not a
  call (see SF-2).

---

## Checked and found fine

- The voice listener is separate: `/v1/responses` exists only on `createVoiceApp`, and the main app
  answers 404 for it (tested). The app's guard, CSRF rule and public paths are unchanged. Every
  other path and method on the voice port gets the same plain 404.
- Order on the voice route: rate limit, then the plugin's presence, then the key, then the audit
  row, all in `onRequest` before the body is parsed. A refused key never reads the body (tested
  with a body larger than the limit). Body limit 1 MiB. Errors use the app's handler: no stack
  traces or internals, and 5xx answers carry no detail.
- Key: 8-byte key id plus 32-byte secret, exact shape checked before the split, SHA-256 stored
  (never the key), compared with `timingSafeEqual` on equal-length buffers. The key exists only
  inside `publish`. `lookup` reads the entry from the indexed space's own `ctx.data` and compares
  the key id, so a key for space A can never pass in space B, and a stale index entry finds nothing
  once the scope is disposed or the key is replaced.
- Abort handling: when ElevenLabs disconnects, the route aborts, which stops the turn (`writer.stop`)
  and the model fetch. Fastify destroys the `Readable.from` stream, so the queue iterator closes. A
  retry cancels the attempt in flight. `ask_agent` is deduplicated per turn key and position.
- The tool set is fixed in code (`TALKER_TOOLS`). The body's `model`, `tools` and settings are never
  read, and an unknown tool name gets a fixed answer. Instructions and summaries are redacted
  before they go into the prompt. The talker cannot approve anything, and nothing in the prompt
  changes what it can do.
- Screen output: `show_page` goes through `@polvo/ui` `Markdown`, which renders no raw HTML, keeps
  only `http`, `https`, `mailto` and `#` links, never loads remote images, and opens links with
  `noopener noreferrer`. `show_sources` keeps only http(s) URLs (`state.ts:68`, tested with
  `javascript:`), and links use `rel="noreferrer noopener"`.
- Secrets: the OpenRouter key is used only inside `keys.use`, sent only in the `Authorization`
  header, and scrubbed from every error detail (`router/src/stream.ts:171-180`). The ElevenLabs key
  is used only inside `secrets.use` → `withApi`. Its error messages scrub the key and anything
  shaped like `pvk_`. The logger censors `authorization`, and the redactor's
  `\bpvk_[0-9a-f]{16}_[A-Za-z0-9_-]{43}` matches the exact key shape. No key appears in `ctx.data`,
  audit details, SSE events, model prompts or responses.
- FastModel: the budget is checked before every round (at most 4 per turn). Spend is recorded as
  `voice` against the agent when usage is known. The slow guard (8 s) stays under the 10 s
  first-token limit and ElevenLabs' 15 s cascade.
- Calls routes: every route is signed in and scoped to the space. `events` and `end` check the space
  and the placing user (another member gets the same 404, tested). `/end` on a call that is no
  longer live checks `kind === "call"` and the origin's `userId`. `:id` is validated as a UUID.
  Starting a call undoes each step on failure (tested), and concurrent starts reserve their place
  under the cap (`starting`). The reaper ends a call only when no stream has been open for 30 s and
  no turn has come for 60 s. A page that loses its stream hangs up by itself, so the reaper cannot
  end a call that is in use. The SSE stream ends on `ended`, on client close or when the feed ends,
  and sends heartbeats.
- Dictation: the per-user rate limit, the content type, the declared length and the plugin's
  availability are all checked in `onRequest`, before the body is buffered. A chunked body is cut
  at 10 MiB by the parser and answered 413. The audio is never stored or logged.
- `GET /api/calls/voices`: preview URLs are https only, and anything else becomes null.
- Sessions: `parentSessionId` is mutually exclusive with thread, session, parent run and pinned
  checkout. It is scoped to the space and refused for another agent. Depth is the parent's plus
  one. Call deletion walks `root_session_id` in one transaction and runs the guard first.
  `GET /api/sessions` leaves out `call` (the only caller of `listSessions`).
- SQLite 0006: the rebuilt `sessions` and `spend` match their definitions after 0005 column for
  column and constraint for constraint. The only differences are the two kind checks (compared
  with `diff`). All four `sessions` indexes and all three `spend` indexes are recreated. Neither
  table has triggers. With foreign keys off and `legacy_alter_table` on, the references from other
  tables keep naming `sessions` (tested), and `DROP TABLE sessions_old` cascades nothing. The
  `foreign_keys` pragma is set outside the transaction and restored in `finally`. A failure rolls
  back the whole file. The Postgres 0030 file is equivalent (`character_look` is `jsonb`, as the
  codebase does elsewhere).
- Web: microphone lifetime and hang-up on leave as in note 20. No `localStorage`. The keepalive
  hang-up sends no body.

## What I verified

- Read the whole server-side diff for every area in scope, plus the web call screen, its state, the
  SDK wrapper and the composer's dictation. Compared the SQLite table definitions against
  0000/0001 with `diff`. Traced the trust-proxy behaviour, scope disposal (`closeSpace`) and
  connection closing on a failed migration.
- Step check on the check host: run `20261127-210226-2257601` (HEAD `a08fade7`, base `origin/dev`).
  GREEN in 4m36s (build, lint, typecheck, the changed packages' tests on SQLite; not a full check).
  I did not exercise the live app or real
  ElevenLabs or OpenRouter.
