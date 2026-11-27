# Voice calls in Polvo: plan

Written 2026-11-27. How the brain spike in this repo (`apps/brain`, `voice/brain-agent.mjs`, the
call screen in `apps/web`) becomes part of polvo-bot. Nothing in polvo-bot has been changed yet.

Revised the same day after four investigations (the engine's sessions and delegation, per-agent
storage, ElevenLabs without overrides, the mesh's licence). What is still untested is marked
**To test** and listed in section 12.

## 1. What we are building

The owner presses Call in a chat with any agent. The agent answers by voice within about a second,
shows its animated character, puts pages and sources on screen, and hands longer work to a normal
run on its real harness while it keeps talking. When the work is done it reports back. On hang-up
the call's transcript is posted in the agent's chat.

Three parts:

| Part | Where | What it is |
| --- | --- | --- |
| `elevenlabs` plugin | `packages/plugins/elevenlabs` | Settings, the ElevenLabs agent setup, the fast talker, call state |
| `@polvo/character` | `packages/character` | Character styles: the current octopus engine and the 3D dithered one from this repo |
| Calls in the app | `apps/api/src/modules/calls`, `apps/web/src/routes/call` | Routes, the call screen, the Call button, the Calls list |

## 2. Decisions already made

| Topic | Decision |
| --- | --- |
| Shape | One plugin plus one package. Plugins are server-only in Polvo, so the character cannot be a plugin |
| Fast voice | It is the agent's own mouth. Polvo owns a model loop and a fast-model key. This is a named exception to "the app never runs the agent loop" |
| Fast model | OpenRouter, `deepseek/deepseek-v4.1-flash-1017`, reasoning off. The model id is a setting. The key is the OpenRouter key Polvo already has |
| Reach | Calls need a public HTTPS address for the voice route, which has its own port. Tailscale Funnel is the documented way for a desktop install |
| ElevenLabs access | A key Polvo generates, which the owner can regenerate to revoke access |
| Who | Any agent with direct chat. Each Polvo agent gets its own ElevenLabs agent, with its voice set on it |
| No overrides | No per-call ElevenLabs overrides of any kind, and no ElevenLabs model as backup. The brain is always our endpoint, even when that is slower |
| Storage | A session of kind `call`, harness `polvo-voice`, outside any thread. Handed-off work is child sessions on the agent's real harness. On hang-up the transcript is the call session's last message, and a call card with the transcript is posted in the agent's chat. The agent gets the transcript with the owner's next message |
| Talker reach | Talk, screen tools, and tools with effect `read`. Everything else becomes a run |
| Screen | The spike's screen tools, drawn with `@polvo/ui` |
| Character | Each style animates states, emotions and talking, and gives every agent a default avatar. An owner's own image comes later, as its own ticket |

## 3. What polvo-bot has today

Read in the code on 2026-11-27 (branch `feat/sandcrab-launcher-pilot`, with uncommitted work by
another agent in `packages/kernel/src/harness/` and `packages/launcher-sandcrab`).

- **Every `/api` route needs a signed-in session.** `isPublicPath` in
  `apps/api/src/http/guard.ts` lets through only `/health`, `/api/setup`, `/api/auth/*` and paths
  outside `/api`. There is no API-key route anywhere. Slack uses Socket Mode, so nothing inbound
  exists to copy.
- **The guard refuses unknown Host headers.** Allowed hosts come from `POLVO_PUBLIC_URL`,
  `POLVO_PAGES_URL` and `POLVO_ALLOWED_HOSTS`. A Funnel address is refused until it is listed.
- **Published pages have their own listener** (port 4430, `POLVO_PAGES_URL`), and the MCP proxy
  has another (4421). A separate listener for one purpose is an existing pattern.
- **Polvo already calls OpenRouter itself.** `@polvo/router` routes the first prompt and drafts
  instructions, with the key from `POLVO_OPENROUTER_API_KEY`. `apps/api/src/web-keys.ts` finds an
  OpenRouter key the owner saved under Keys & logins (host `openrouter.ai`), else the env key.
  Spend is recorded with `Budget.record` (`kind: "router" | "assist" | "node"`).
- **Sessions already have `kind` and `harness`.** `kind` is checked to be `chat` or `routine`;
  `origin_kind` to be `owner`, `channel`, `automation` or `delegation`. There are
  `parent_session_id`, `root_session_id`, `summary` and `ended_at` columns, and `thread_id` may be
  null.
- **A plugin can start a run and hear it finish.** `Runs.start` with neither `threadId` nor
  `sessionId` makes a session outside any thread. The `run.finished` kernel event carries the run
  id and state; `Runs.wait` returns the redacted final report (`RunOutcome.summary`).
- **A plugin cannot call tools directly.** The scoped `tools.invoke` refuses any origin that is
  not an automation's.
- **A plugin's routes live in the API**, not in the plugin: `apps/api/src/modules/github/` reaches
  the plugin through a process-wide service the plugin provides in `load` (`GitHubControl`).
- **Plugin secrets** are settings fields of kind `secret`, readable only inside
  `ctx.secrets.use(slot, fn)`, and a result that carries the secret is refused. `ctx.data` is a
  64 KB JSON store per space and plugin.
- **Thread cards** are a closed union in `packages/shared/src/run-events.ts` (`document`, `link`,
  `page`, `approval`, `automation_run`, `image`).
- **The character engine** is `packages/ui/src/components/PolvoCharacter/`. It draws SVG, has
  ten expressions (`idle`, `happy`, `thinking`, `working`, `needs`, `done`, `sleeping`, `talking`,
  `failed`, `hello`), no listening state, and a mouth driven by text, not by sound. An agent's
  look is derived from one stored value, `agents.avatar_seed`. 55 files in `apps/web` and about
  10 in `apps/www` use it.
- **The harness resumes its own conversation.** The engine does not replay stored messages into
  the next run. A message a plugin posts into a thread with `Sessions.post` is shown to the owner
  but is not seen by the agent on the next turn (`packages/engine/src/runs/request.ts:328-350`).
- **A delegated child's result is its last message**, handed to the parent as the result of the
  parent's still-running `delegate` tool call. A parent must be a live run; a session with no run
  cannot be a parent through today's path (`packages/engine/src/runs/start.ts:123-142`).
- **Nothing validates `sessions.harness`** against the registered harnesses, except that a run
  cannot be started inside a session whose harness is unknown. For a call session that is the
  behaviour we want.
- **No per-agent plugin setting exists**, and a plugin's `select` field cannot take options from
  an API. A plugin action returns only `{ ok, message }`.

## 4. The voice route and its key

### The route

`POST /v1/responses`, the OpenAI Responses shape the spike already serves. ElevenLabs is given
`<voice address>/v1` as the custom LLM address.

**Decided: its own listener**, as pages have. `POLVO_VOICE_PORT` (proposed 4440) serves only
this route, and `POLVO_VOICE_URL` is its public address.

- On a desktop, `tailscale funnel --bg 4440` then exposes one route with key auth, not the whole
  app and its sign-in page.
- On the VPS, the reverse proxy forwards one hostname or path to that port and nothing else.
- The main API's guard, CSRF rule and public-path list stay untouched.

ElevenLabs publishes the fixed addresses its servers call from (six for the default regions).
The VPS's proxy or firewall can allow only those. Tested: every request to the spike's endpoint
came from `34.59.11.47`, one of the two published US addresses. Tailscale Funnel passes the
caller's address on as `X-Forwarded-For`, so a desktop install can check it too.

### The key

- Generated by Polvo: 32 random bytes, shown as `pvk_<space key id>_<secret>`. The key id lets
  the route find the space without a database scan.
- Polvo stores only a SHA-256 hash, in the plugin's `ctx.data`. Comparison is constant-time.
- The owner never copies it. The plugin's **Set up** action creates one ElevenLabs workspace
  secret (`POST /v1/convai/secrets`), and every agent's `custom_llm.api_key` points at it.
- **Regenerate** makes a new key, updates that secret in place (`PATCH /v1/convai/secrets/{id}`,
  so no agent needs re-pointing) and drops the old hash in one action. The old key stops working
  at once. If the ElevenLabs update fails, the old key stays.
- Every use and every regenerate writes an audit row. The key never enters a log.

### A second lock: the call must exist

The key alone starts nothing. The route answers only for a call the signed-in owner started in
this space and has not ended. A leaked key without a live call gets a 404.

The spike told our endpoint which call a request belongs to with `customLlmExtraBody`, which is an
override and is now ruled out. The replacement, with no override:

1. `POST /api/calls` asks ElevenLabs for a WebRTC conversation token
   (`GET /v1/convai/conversation/token`). The answer includes the `conversation_id`, so the server
   knows it before the call starts and stores it on the call.
2. Each ElevenLabs agent's `custom_llm.request_headers` sends
   `X-Conversation-Id: { variable_name: "system__conversation_id" }`. The agent schema allows a
   dynamic variable as a header value.
3. The route matches the header against the stored id.

Tested on the spike agent on 2026-11-27: the header arrives on every request, with the same id
the conversation reports to the client, and the same id a signed address carries when asked for
with `include_conversation_id=true`. `system__agent_id`, `system__user_id` and a dynamic variable
of our own passed at session start all resolve in headers as well, with no override enabled.

Not tested: the id returned with a WebRTC token, since that needs a browser. If it does not
match, the signed address is the proven path.

The agents are private (`platform_settings.auth.enable_auth: true`), so a conversation can only
start with a token our server asked for.

Also on the route: a body size limit, the existing rate limiter (`apps/api/src/http/rate-limit.ts`),
and a cap on concurrent calls per space.

### Health check

The plugin's `health` reports, in plain words: ElevenLabs key works, fast-model key found, voice
address set, and when ElevenLabs last reached the route.

ElevenLabs has no call that validates a custom LLM. So reachability is shown as a fact, not a
probe: the route records each authenticated request, and the page says "ElevenLabs last reached
Polvo at <time>" or "not yet". A fetch of the public address from the server itself is not used:
a Funnel address failed that way from the same machine here. A new text-only conversations API
(`POST /v1/convai/conversations`, marked alpha) could make a real end-to-end check later; the
docs do not confirm it goes through the custom LLM.

## 5. The fast model loop

The exception to "Polvo never runs the agent loop" should live in one named place.

- **`@polvo/router` gains a streaming chat client** beside `createRouter` and `createAssist`:
  same key handling, redaction and cost counting, plus streamed text and tool calls. Port of
  `apps/brain/src/upstream.mjs`, including `reasoning: { effort: "none" }`,
  `provider: { sort: "latency" }` and the timeouts.
- **A new kernel service, `FastModel`** (service id `fast-model`), provided by the host. The
  plugin asks it to stream a reply for a space. The host finds the key (a saved OpenRouter key,
  else `POLVO_OPENROUTER_API_KEY`, the same order as `web-keys.ts`), checks the budget and records
  the spend. The plugin never sees the key.
- **Budget:** `Budget.record` gets a new kind, `voice`, counted toward the agent's week. That is
  a migration on both backends (`spend_kind_check`), `SPEND_KINDS` in `packages/db/src/types.ts`,
  the kind in `packages/kernel/src/services.ts` and the fake budget. ElevenLabs' own per-minute
  cost is not known to Polvo and is not recorded.
- **Settings on the plugin:** model id (text, default `deepseek/deepseek-v4.1-flash-1017`),
  reasoning (toggle, default off), fallback model id (optional).

What the talker is allowed to do is fixed in code, not in the prompt:

| It may | It may not |
| --- | --- |
| Speak | Run code or touch files |
| Call the screen tools | Call a tool with effect `write` or `outward` |
| Call tools with effect `read` that the agent is granted | Approve anything |
| Hand work to the agent with `ask_agent({ title, brief })` | Start a run on another agent directly |

**Kernel change needed (ticket 10):** the scoped `tools.invoke`
(`packages/kernel/src/runtime/scoped-services.ts`) refuses every origin that is not an
automation's, and cannot see a tool's effect. The change: give it a lookup of a tool's effect from
the registry, and let a call's request through only when the effect is `read`. Read tools ask no
approval in the pipeline, so nothing else changes. How the call is named in that request (a new
origin kind, or a flag) is decided in that ticket; see section 7 on why runs avoid a new origin.

## 6. The talker, moved from `apps/brain`

Lives in `packages/plugins/elevenlabs/src/talker/`. What moves as it is:

- the conversion of ElevenLabs' request into chat messages, and the Responses event stream back;
- tool routing: screen tools go back to ElevenLabs as function calls, which the page executes;
- the hand-off tool and the report-back note (`[[polvo-done]]` nudge from the page);
- the `thinking`, `tool`, `task` and `timing` events for the page;
- the fake model (`BRAIN_FAKE=1` today) so tests need no network.

What changes:

| Spike | Polvo |
| --- | --- |
| One prompt, Ori's | Built per call from the agent's name, instructions and voice rules, plus the summary of the chat it was called from |
| `ask_polvo` simulated with a delay | `ask_agent` starts a real run (section 7) |
| Web search through an ElevenLabs webhook tool | Polvo's own `search_web` through the tool pipeline |
| Call state in memory | The call session in the database; live state in the plugin's per-space scope |
| Agent open to anyone with its id | ElevenLabs agents require auth; the server asks for a conversation token per call |
| One voice | One ElevenLabs agent per Polvo agent, with that agent's voice set on it |
| Call id through `customLlmExtraBody` (an override) | ElevenLabs' own conversation id, sent as a request header (section 4) |
| Typed test calls with the text-only override | Tests run against a fake ElevenLabs; no override is used anywhere |

Every ElevenLabs agent is set so that our endpoint is the only brain:

- `backup_llm_config.preference: "disabled"` and `cascade_timeout_seconds: 15`. Tested: an
  ElevenLabs model never answers for a custom LLM, with the backup disabled or left on default.
  The timeout does something else (see below).
- The soft-timeout filler stays off (`timeout_seconds: -1`). The page's Thinking state covers the
  wait.
- No override is enabled in `platform_settings.overrides`.

**What the timeout really does (tested).** If our reply's first words have not arrived within
`cascade_timeout_seconds`, ElevenLabs drops the request and sends the same one again. After three
tries it ends the call with "custom_llm generation failed". At the maximum of 15 seconds that is
45 seconds of silence and then a dropped call. Two consequences for the talker:

- **It must start speaking within the limit, always.** Sending the stream's opening events early
  does not stop the clock; only text does, and a filler ("... ") sent early at a 4 second limit
  still ended the call ("Generating the LLM response took too long"), so text must keep coming.
  The fast model's first word is under 1.5 seconds, so this is a guard, not a daily problem: if
  the model has said nothing after about 8 seconds, the talker answers with a fixed line ("Give
  me a moment, something is slow on my side") and ends the turn.
- **It must expect the same turn twice.** A retry carries the same conversation and the same last
  message. The talker cancels the earlier attempt and must not start a hand-off twice for one
  turn: `ask_agent` is keyed by conversation id and turn.

Known limit carried over: interrupting the agent while it reports a finished task drops that
report. Fix in the port by keeping a result pending until a reply that contains it completes.

## 7. Calls as sessions

### The call session

- `kind = 'call'`, `harness = 'polvo-voice'`, `thread_id` null, the agent's id, `ended_at` on
  hang-up.
- `polvo-voice` is a label, not a registered harness. The engine refuses to start a run inside a
  session with an unregistered harness, which is right: nothing should run in the call session
  itself.
- The transcript is written into it as messages while the call runs (owner and agent lines as
  they are finalised, one idempotency key per line).

Changes for the new kind:

- One migration on both backends: `sessions_kind_check` allows `call`
  (`packages/db/drizzle/tenant/` and `packages/db/migrations/sqlite/space/`).
- `SESSION_KINDS` in `packages/db/src/types.ts` and the kind type in `packages/db/src/testing.ts`.
- `GET /api/sessions` lists top-level sessions and would show calls as plain sessions; it filters
  them out, and calls get their own list.
- Deleting a call must delete its child sessions. Chat deletion follows `root_session_id` from a
  thread's segments only, so a call needs the same walk from the call session.

### No new origin kind for runs

The first draft added a `call` origin. The investigation found what that costs: three SQL checks
on each backend (sessions, runs, approvals), three exhaustive switches that stop compiling, and
about eight chains that silently fall to a default (author `system`, queue class `background`,
audit actor `system`, the router choosing the harness).

A run handed off from a call is started by the signed-in owner, so it uses the existing origin
`{ kind: "owner", userId }`. Approvals, trust for computer runs, the queue class and the audit
trail then behave as for a typed message, with no migration. What marks the run as a call's is
its parent session.

### Child sessions

`Runs.start` cannot name a parent today: `StartRunInput` has no field for it, and the engine takes
a parent only as a live run. The change:

- `StartRunInput` gains `parentSessionId?: string` (`packages/kernel/src/services.ts`).
- In `packages/engine/src/runs/start.ts`, when it is set: load that session, refuse it if it is
  missing or belongs to another agent, and create the new session with `parent_session_id`,
  `root_session_id` and `depth + 1` from it. The child keeps its own working folder.
- The plugin passes the agent's own `harness` and `model`, so the router does not pick another.

Known effects of being a child session, all acceptable here: session actions and proposals are
refused in it, and it is hidden from the general session lists.

### Hand-off and report-back

This follows delegation: the parent gets the child's last message.

1. The talker calls `ask_agent`. The plugin calls `Runs.start(space, { agentId, prompt: brief,
   title, parentSessionId: <call session>, origin: owner, harness, model })` and tells the page a
   task started.
2. The agent says it is on it and keeps talking.
3. The plugin listens for `run.finished` and reads the child's final message with `Runs.wait`
   (`RunOutcome.summary`). The page nudges when the agent is not speaking, and the talker reports
   the result.
4. A run that needs an approval shows the normal approval card on the call screen, and the talker
   is told so it can say that something waits on the owner. The talker cannot approve.
5. A run still going at hang-up keeps going. Its result is in the Calls list.

This step depends on `packages/kernel/src/harness/`, which another agent is changing for
ephemeral sandboxes. Start it after that work lands.

### Hang-up

1. The plugin builds the transcript text: every line, with a line for each task started and its
   result or "still running".
2. It is posted as the call session's last message, so the call session ends the way a delegated
   child does.
3. A message is posted in the agent's chat thread (`Sessions.agentThread`, then `Sessions.post`)
   with the agent as author. Its text is "Call transcript: <transcript>" and it carries a `call`
   card, so the owner sees a card, not a wall of text.

**The call card** (decided 2026-11-27). A new `call` kind in the card union in
`packages/shared/src/run-events.ts`, with the call session id, start time, duration and the
tasks started with their state. The web app draws it as:

- a header with the agent's avatar, "Voice call", the date and the duration;
- one row per task started in the call, each linking to its child session;
- the transcript folded away, opened with "Show transcript", with speaker names and times;
- a small line that says "<Agent> will read this with your next message", which changes to
  "<Agent> has read this" once it has been carried.

The message's plain text stays in place for clients and channels that don't draw cards.

**How the agent learns of the call** (decided 2026-11-27). Step 3 alone does not reach the
agent: its harness resumes its own conversation, and the engine sends only the new prompt. So
the post is marked to be carried: the engine puts the transcript in front of the owner's next
message in that thread, once. This is a small engine change, a carried-messages list per thread
read in `runs/request.ts`, and no extra run. The owner's own message is stored and shown as they
typed it; the carried text is added only to what the harness receives. Starting a run at hang-up
was turned down: it costs a run per call, produces a reply nobody asked for, and `Runs.start`
throws `busy` while the chat is working.

A long call's transcript is capped (proposed 12 000 characters, oldest lines dropped first with a
note saying so) before it is carried, so one call cannot fill the agent's context.

## 8. API routes and the web app

`apps/api/src/modules/calls/calls.routes.ts`, all signed-in and space-scoped:

| Route | Does |
| --- | --- |
| `POST /api/calls` | Starts a call with an agent; makes sure its ElevenLabs agent exists, and returns the call id and a conversation token |
| `GET /api/calls/:id/events` | The page's event stream (`thinking`, `tool`, `task`, `approval`, `timing`), using `http/sse.ts` |
| `POST /api/calls/:id/tool-result` | A screen tool's result from the page |
| `POST /api/calls/:id/end` | Hang-up |
| `GET /api/calls`, `GET /api/calls/:id` | The Calls list and one call's transcript and tasks |
| `GET /api/calls/voices` | The ElevenLabs voices, for the picker in the agent editor (`GET /v2/voices`) |

The public voice route is a second file in the same module (`voice.routes.ts`) mounted on the
voice listener. Shapes are zod schemas in `packages/shared/src/calls.ts`. The module reaches the
plugin through a process-wide `VoiceControl` service provided in `load`. Contract tests go in
`apps/api/test/contract/calls.test.ts`.

`apps/web/src/routes/call/`:

- the call screen: character, live transcript, status line (Listening, Thinking, Speaking),
  background-work notes, the page and sources panels, mute and hang-up;
- `apps/web/src/api/calls.ts` with the same routes in `apps/web/src/mock/domains/calls.ts`;
- a Call button in the chat header, shown only when the plugin is on and healthy;
- a Calls list, and a voice picker in the agent editor (a plugin's settings cannot list voices,
  so the picker is a web component fed by the route above);
- the ElevenLabs browser SDK as a new dependency of `apps/web`.

Port from this repo: `apps/web/src/live.ts`, `components/Call.tsx`, `tools.ts`. Raw controls
become `@polvo/ui` components; colours come from tokens; light and dark are both checked with
`agent-browser`, muted.

## 9. `@polvo/character`

A package that depends on nothing in the workspace (React as a peer, as `@polvo/ui` has).
`@polvo/ui` imports it and keeps `PolvoCharacter` and `AgentAvatar` as they are for their 65 or so
callers. `apps/web` and `apps/www` are the second consumers the new-package rule asks for. The
edge `@polvo/ui` to `@polvo/character` is new (`@polvo/ui` has no workspace dependency today) and
is named in the commit; `docs/architecture.md` and the `exports` list in
`docs/coding-standards.md` are updated in the same change.

### The contract

```ts
interface CharacterStyle {
  id: string;                                   // "polvo", "dither"
  name: string;
  /** A look for an agent that has none, stable for the same seed. */
  defaultLook(seed: string): Look;
  /** A still picture for lists and chat headers. Cheap: no animation loop. */
  avatar(look: Look, size: number): AvatarSource;
  /** The live character. */
  mount(el: HTMLElement, look: Look): CharacterHandle;
}

interface CharacterHandle {
  setState(state: "idle" | "listening" | "thinking" | "talking"): void;
  express(emotion: Emotion, strength: number): void;
  /** Loudness of the agent's voice, 0 to 1, for the mouth. */
  setLevel(level: number): void;
  resize(): void;
  dispose(): void;
}
```

`defaultLook` takes the same seed `AgentAvatar` uses today (`agents.avatar_seed`, else the name),
so every existing agent keeps its face.

What the `polvo` style has and lacks against this contract:

| Contract | `polvo` style today |
| --- | --- |
| `idle`, `thinking`, `talking` | Has them as expressions |
| `listening` | Missing. A new expression: attentive eyes, still body |
| Emotions | Has `happy`, `hello`, `failed`, `needs`, `done`, `sleeping`, `working`. These become the first `Emotion` list, and the `dither` style must draw each |
| `setLevel` | Missing. The mouth follows text (`polvoSpeech`), not sound. A new entry sets mouth openness from a level; `say(text)` stays for the places that use it |
| `avatar` | Has it: `polvoStillFrame` |

### Per-agent storage

Only `agents.avatar_seed` exists. Three new nullable columns on `agents`: `character_style`,
`character_look` (JSON) and `voice_id`. Null means the `polvo` style, the look from the seed and
the plugin's default voice, so nothing changes for existing agents.

Files: one migration per backend, `packages/db/src/repos/agents.ts`,
`packages/shared/src/agents.ts`, `apps/api/src/dto/map.ts`, the agents routes, the agent editor
(`apps/web/src/routes/agents/editor/`) and the web mocks.

### Steps

1. Create the package and move the engine in as style `polvo` (`engine.ts`, `runtime.ts`,
   `parts.tsx`, `idle.ts`, `motion.tsx`). No behaviour change; this can ship alone. Paths named in
   scripts and lint blocks move in the same commit (`scripts/path-keys.mjs` checks).
2. Add the contract, `listening` and `setLevel` to the `polvo` style, and a conformance test every
   style must pass: all states and emotions render, `avatar` returns a picture, `dispose` leaves
   no timers or GL contexts.
3. Port this repo's `packages/character` as style `dither`. Its mesh file is 2.1 MB, so the style
   is loaded only when used.
4. The three columns, and a style picker in the agent editor.

### The mesh's licence

Cleared. The mesh is built by `packages/character/tools/build_mesh.py` from 351 files of
MakeHuman's own assets (base mesh hm08, shape targets, heritage macros, expression units), which
match the official repository byte for byte and carry its 2020 CC0 headers. MakeHuman's licence
says those assets are CC0 "no matter how you got hold of them" and need no attribution. Hair is
our own code.

To do when porting: copy the generated mesh and the build script; keep a one-line credit beside
the file ("Derived from MakeHuman base mesh hm08 and targets, CC0 1.0"); add a section on 3D
assets to polvo-bot's `docs/licensing.md`, which covers none today. Whether the 6.5 MB of source
files are also copied, or fetched by the build script, is a choice for that ticket.

## 10. The plugin

Manifest sketch:

```ts
manifest: {
  id: "elevenlabs",
  name: "Voice calls",
  apiVersion: 1,
  provides: ["ui"],
  defaultEnabled: false,
  uses: {
    services: ["runs", "sessions", "tools", "budget", "audit", "redact", "fast-model"],
    secrets: ["apiKey"],
    hosts: ["api.elevenlabs.io"],
    emits: ["call.changed"],
  },
  settings: { fields: [ /* apiKey (secret), model, reasoning, fallbackModel, defaultVoice (text) */ ] },
}
```

- **Actions:** Set up (create the voice key and its ElevenLabs secret), Regenerate key, Check.
  An action can answer only `{ ok, message }`, which is enough for these.
- **One ElevenLabs agent per Polvo agent.** Created the first time that agent is called, and
  updated when its voice or the plugin's settings change. The map from Polvo agent id to
  ElevenLabs agent id is kept in `ctx.data`. Deleting a Polvo agent, or switching the plugin off
  for good, deletes its ElevenLabs agent. ElevenLabs documents no limit on the number of agents;
  the plan limit is on calls at the same time.
- **Every ElevenLabs agent is the same except for its voice:** our endpoint as custom LLM, the
  conversation-id header, auth on, backup model off, no overrides (section 6). The prompt on the
  ElevenLabs side is one fixed line; the real prompt is built by the talker.
- **Per-agent voice:** `agents.voice_id` (section 9), with the plugin's default as fallback.
- **Setting locks:** calls are shown on only while the last check passed.
- **Host env through `host.env`:** `POLVO_VOICE_URL`, and the ElevenLabs API base for the fake.
- **Tests:** `pluginConformance`; a fake ElevenLabs in `@polvo/plugin-elevenlabs/testing` that
  plays its side of the Responses exchange (the spike's `apps/brain/scripts/try.mjs` is the
  start) and its agents, secrets, voices and token routes; the fake fast model. The README says
  what ran against real ElevenLabs and what did not.

## 11. Order of work

Each line is one branch and one reviewable change.

| # | Ticket | Depends on |
| --- | --- | --- |
| 1 | `@polvo/character` with the `polvo` style moved in | none |
| 2 | Streaming client in `@polvo/router`; `FastModel` service; spend kind `voice` (migration) | none |
| 3 | Voice listener, `POLVO_VOICE_URL` and `POLVO_VOICE_PORT`, key generate and regenerate | none |
| 4 | Plugin skeleton: manifest, settings, Set up, health, per-agent ElevenLabs agents, fake ElevenLabs | 3 |
| 5 | Talker port behind the fake model: Responses route answers, screen tools, events, the slow-model guard and retried turns | 2, 4 |
| 6 | Session kind `call` (migration), `parentSessionId` on `Runs.start`, transcript, calls kept out of the session list | none |
| 7 | The character contract, `listening` and `setLevel` on the `polvo` style, conformance test | 1 |
| 8 | Calls routes and the call screen; first real call | 5, 6, 7 |
| 9 | `ask_agent` as real runs, report-back, approvals on the call screen | 8, sandbox work landed |
| 10 | Hang-up: transcript in the call session, the `call` card in the chat, the transcript carried to the agent's next turn; the Calls list | 9 |
| 11 | Read tools for the talker (`tools.invoke` by effect) | 8 |
| 12 | Agent columns (`character_style`, `character_look`, `voice_id`), voice picker | 4 |
| 13 | `dither` style and the style picker; 3D assets in `docs/licensing.md` | 7, 12 |
| 14 | Docs: Funnel and reverse-proxy setup, security notes, plugin README | 10 |

Tickets 1, 2, 3 and 6 can run in parallel. The first call that feels like the spike is ticket 8.

## 12. Open points

### For the owner to decide

- **Several people in one space.** The plan treats the caller as the owner. If a space can have
  other members, who may call is undecided.

### Tested against real ElevenLabs on 2026-11-27

Run on the spike agent with a stand-in for the brain that logged each request, over typed calls
with no audio. The agent's settings were put back afterwards.

| Question | Result |
| --- | --- |
| Does the conversation id arrive in a custom LLM header? | Yes, on every request, matching the client's id |
| Do other variables resolve in headers? | Yes: agent id, user id, and our own dynamic variable |
| Does an ElevenLabs model answer when ours is slow? | No, never, with the backup disabled or on default |
| What happens when ours is slow? | The request is dropped and retried at each timeout; after three tries the call ends |
| Do requests come from the published addresses? | Yes, all from one published US address |
| Does the request body name the conversation or user? | No. Its fields are `model`, `stream`, `input`, `max_output_tokens`, `temperature` and `tools` |

### Still untested

- The conversation id returned with a WebRTC token matches the header (needs a browser).
- How long a turn may run once text has started at the 15 second setting.
- Requests from an ElevenLabs workspace in another region come from that region's addresses.

### Settled by the investigations

- The mesh's source assets are CC0; nothing blocks shipping the mesh in polvo-bot.
- `sessions.harness` takes `polvo-voice` without a schema change.
- Secrets can be updated in place, so regenerating the key touches one secret, not every agent.
- ElevenLabs has no way to validate a custom LLM, so health shows when it last reached us.

## 13. Not in this plan

- Phone numbers and inbound calls.
- An owner's own image as an avatar.
- Voice providers other than ElevenLabs.
- Calls started by an agent or an automation.
- Recording or storing audio. Only the text transcript is kept.
