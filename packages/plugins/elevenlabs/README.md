# @polvo/plugin-elevenlabs

The Voice calls plugin (id `elevenlabs`). It lets the owner call an agent and hear it answer, with
ElevenLabs carrying the voice and Polvo writing every word, and dictate into the message box. The
owner's guide is [docs/voice.md](../../../docs/voice.md); the security notes are in
[docs/security.md](../../../docs/security.md#voice-calls). The design was
[docs/plans/polvo-voice-calls.md](../../../docs/plans/polvo-voice-calls.md) (build history: where
it and this code disagree, the code wins).

What is here:

- the settings and the three buttons (Set up, Regenerate key, Check);
- the voice key the voice route checks (`VoiceKeys`), and the route's other side (`VoiceControl`);
- one ElevenLabs agent per Polvo agent, created and updated through `ElevenLabsControl`;
- the talker (`src/talker/`): a live call's turns, answered through the host's `FastModel`;
- health in plain words, and a lock on "Calls on";
- hand-offs (`ask_agent`) as real runs (`src/hand-off.ts`), and the call's transcript;
- speech to text for dictation (`transcribe`);
- a fake ElevenLabs in `@polvo/plugin-elevenlabs/testing`, with its side of a call's Responses
  exchange.

The calls and dictation routes are in `apps/api/src/modules/calls/`, the hang-up's write-up in
`apps/api/src/call-write-up.ts`, and the call screen in `apps/web/src/routes/call/`.

The plugin is off until the owner switches it on (`defaultEnabled: false`). It registers no tool,
channel, step or harness, and it has no HTTP routes: the API's `apps/api/src/modules/calls/` reach
it through the services below.

## What a call costs

A call spends money in two places, and Polvo records only one of them.

- **The fast model, through OpenRouter.** Every turn of a call is answered by the `model` setting
  (and `fallbackModel` when it fails) through the host's `FastModel`, with the owner's OpenRouter
  key (a key granted to the agent, then a space-wide one, then `POLVO_OPENROUTER_API_KEY`). What
  OpenRouter reports a turn cost is recorded as spend of kind `voice` against the agent you called
  (a cancelled turn with no reported cost is recorded as a small estimate). It counts toward the
  agent's week and the space's week, so their limits stop calls too, and it shows in the agent's
  "Spending this week" on its profile.
- **ElevenLabs' own minutes.** ElevenLabs bills the conversation itself (speech in and out, per
  minute) to the ElevenLabs account of the `apiKey`. Polvo does not record that cost anywhere and
  no Polvo limit applies to it: see it on the ElevenLabs dashboard.

## Settings

| Field | Kind | Default | What it is |
| --- | --- | --- | --- |
| `apiKey` | secret (`api_key`) | | The ElevenLabs API key. It needs Agents (read and write), Voices and Speech to text |
| `calls` | toggle | off | "Calls on". Locked off until a check passes (see below) |
| `defaultVoice` | text | | The ElevenLabs voice id for an agent with no voice of its own (`agents.voice_id`) |
| `model` | text | `deepseek/deepseek-v4.1-flash-1017` | The fast model a call talks with (OpenRouter id) |
| `reasoning` | toggle | off | Let the fast model reason |
| `fallbackModel` | text | | Another OpenRouter model id, tried when the first fails |

`calls` is not in the plan's list of five fields. It is the toggle the plan's "setting lock" needs:
the kernel's `settingLocks` guards a toggle, so there has to be one.

From the host env (never settings, so a settings edit cannot send the key elsewhere):
`POLVO_VOICE_URL`, the voice listener's public address, and `POLVO_ELEVENLABS_API_BASE`, the API
root (a fake in dev and tests; unset: `https://api.elevenlabs.io`).

## Buttons

- **Set up** makes the space's voice key with the kernel's `rotateVoiceKey`. Its `publish` creates
  one ElevenLabs workspace secret, `polvo_voice_key_<key id>`, holding the key, and stores the
  secret's id. Only then is the key's SHA-256 hash stored. Pressed again, it changes nothing.
- **Regenerate key** makes a new key with the same key id and writes it into the same secret
  (`PATCH`), so no agent needs re-pointing. The old hash is replaced at once, so the old key stops
  working on the next request. If ElevenLabs fails, nothing is stored and the old key keeps
  working. If ElevenLabs no longer has the secret, a new one is made; agents pick it up on their
  next `ensureAgent`, since the secret id is part of what they are sent.
- **Check** asks ElevenLabs one cheap question with the key (`GET /v1/convai/agents?page_size=1`),
  and checks that set up is done, the voice address is set and a fast-model key is found
  (`FastModel.ready` with no agent). A key granted to some agents only passes, and the answer says
  "found for some agents only". The result is kept.

Both key buttons write the audit rows `voice.key_created` or `voice.key_regenerated`, with actor
`system`: a settings button does not say who pressed it.

Only Regenerate key revokes a key. Switching the plugin off in a space stops its key at once (the
space's scope is gone, so the key id finds nothing), but switching it on again brings the same key
back: the stored hash is kept. To stop a key for good, press Regenerate key. Both key buttons say so
in their answer.

## Health and the lock

`health` makes no network call. It reports the API key (not saved, not checked yet, works, or
failed at the last check), the fast-model key (`FastModel.ready`: found, found for some agents
only, or not found; "not checked yet" where the host provides no `FastModel`), the voice address, set up, and "ElevenLabs last reached Polvo at <time>"
or "ElevenLabs has not reached Polvo yet". ElevenLabs cannot be asked whether it reaches a custom
LLM, so that line is what the voice route saw (`VoiceControl.reached`), not a probe.

"Calls on" may be on only while the last check passed and `POLVO_VOICE_URL` is set. A failed check
or a missing address is a final lock, so the kernel switches a stored "on" off; before any check the
lock is not final.

## Services (provided in `load`)

- `VoiceKeys` (`@polvo/kernel`): the key store the voice route reads.
- `VoiceControl` (`@polvo/kernel`): `reached`, `respond`.
- `ElevenLabsControl` (`elevenlabs-control`, this package): the same object as `VoiceControl`,
  plus what the calls routes need. Every method that takes a space throws
  `ElevenLabsError("off")` when the plugin is off there. The interface is
  `ElevenLabsControlService` in [src/control.ts](src/control.ts): `ensureAgent`, `removeAgent`,
  `conversationToken`, `voices`, `transcribe`, `status`, `registerCall`, `endCall`, `hangUp` (null
  when the call is unknown or settled, else `{ stopped }`),
  `liveCall`, `events`, `reportTask`, `setScreen`. `conversationToken` refuses first, with
  `ElevenLabsError("no_fast_model_key")` and the fast model's own words, when no OpenRouter key
  this agent may use is found; the calls route answers 409 `no_key`.

The API reaches them through `apps/api/src/plugins/registry.ts`, the only file there that imports
this package.

### How a key id finds its space

The kernel's key id is 16 random hex characters, so it does not carry the space. Each space keeps
its own entry in `ctx.data`, and the plugin keeps a process-wide map from key id to space id,
filled when the space's scope starts and on every new key. `lookup` is one map read and one
`ctx.data` read: no scan across spaces. Where the plugin is off there is no scope, so that space's
key finds nothing.

### Agents

`ensureAgent(space, agentId)` reads the agent from the space's database (`agents.voice_id`, else
`defaultVoice`), builds the whole agent (`agentBody` in [src/agents.ts](src/agents.ts)) and sends
it only when its fingerprint changed: create the first time, `PATCH` after, create again if
ElevenLabs lost it. Two calls at once share one request. Every agent is the same except its voice
and its name (`Polvo: <agent name>`):

- custom LLM `<POLVO_VOICE_URL>/v1`, `api_type: "responses"`, `api_key: { secret_id }` (the voice
  key's secret);
- `request_headers`: `X-Conversation-Id: { variable_name: "system__conversation_id" }`;
- `backup_llm_config.preference: "disabled"`, `cascade_timeout_seconds: 15`;
- `turn.soft_timeout_config.timeout_seconds: -1` (no spoken filler);
- `turn.turn_timeout: 30` (`TURN_TIMEOUT_SECONDS`): ElevenLabs asks for a turn after that much
  silence, with `...` as the owner's words; 30 is its most, and it cannot be switched off;
- `prompt.built_in_tools.skip_turn` (`SKIP_TURN_TOOL`, the shape of ElevenLabs' docs): the system
  tool the talker calls to stay quiet;
- `platform_settings.auth.enable_auth: true`;
- every override off: `custom_llm_extra_body`, webhook client data, and the
  `conversation_config_override` fields named in the code, all `false`;
- one fixed prompt line; the talker builds the real prompt.

When the host emits the kernel event `agent.deleted` (the agents route and a market undo do,
after the row), the plugin deletes that agent's ElevenLabs agent with `removeAgent`, in a space
where it is on; a failure is logged. Where it is off nothing is asked, and the ElevenLabs agent
stays. Switching the plugin off does not delete the ElevenLabs agents either.

### Live calls

`registerCall` / `endCall` keep a small in-memory map per space, by ElevenLabs conversation id;
switching the plugin off in a space ends its calls. `registerCall` takes an optional
`CallContext` (`memory`, `team`, and `chat`: the summary and newest lines, oldest first, of the
chat the call was placed from; what the host gathered for the prompt, read once at the start) on
the live call only (`LiveCall.chat`, null when none), and the call session (`sessionId`) with the owner who placed it (`userId`) for the
transcript. `respond` hands a live call's request to the talker and notes the time
(`LiveCall.lastTurnAt`, which the calls routes' reaper reads); anything else gets null (the
route's 404). The call is the route's `X-Conversation-Id`, never anything in the body.
`setScreen(space, conversationId, screen)` keeps the web app's latest report of the owner's
screen (`CallScreen` in `@polvo/shared`, from `PUT /api/calls/:id/screen`) on the live call, in
memory only; it is dropped when the call ends, and false comes back for a call that is not live.

### The talker

Ported from the spike's `apps/brain`. One file per job in `src/talker/`: `convert` (the Responses
request to chat messages), `stream` (the Responses event stream back), `tools`, `prompt`,
`rounds` and `turn` (one turn), `guard` (the slow model), `call` (what a live call keeps), `lines`
(what it says itself), `silence` (turns of silence).

- **What it may do is fixed in code**: speak, call the screen tools (`show_page`, `show_sources`,
  `close_card`), `ask_agent({ title, brief })`, `stop_work({ work? })` and
  `end_call({ stop_running_work? })`, plus the agent's `read` tools and the file tools (below). The request's own `tools`
  are not offered. A screen tool is handed back to ElevenLabs as a function call; ElevenLabs runs it
  in the page (every ElevenLabs agent is sent them as client tools) and calls the route again with
  the output. `ask_agent` goes to the `handOff` seam (plugin option; tests replace it), by default
  `src/hand-off.ts` (below); `stop_work` to `stopWork`, `src/hand-off.ts` too. Neither is sent to
  ElevenLabs.
- **`end_call`** (`rounds.ts`): answers `ENDING_LINE` to the model and, once the turn's reply was
  all written and nothing failed, emits `ending` to the page, which hangs up as Hang up does
  (`CALL_ENDING_WAIT_MS`, 8 s at most, in `@polvo/shared`). With hand-offs still running it is
  refused (`endRefusedLine`) unless `stop_running_work` is true; the hang-up then stops them as
  usual. The rules say never on "okay", "thanks" or a goodbye to someone else, and to ask when
  unsure. The call stays live until the page's hang-up.
- **The file tools** (`file-tools.ts`): `list_files({ path? })`, `read_file({ path, from_line?,
  lines? })` and `search_files({ query, path? })` over the agent's memory folder (`memory/...`)
  and the space's `_shared` (`shared/...`), through the kernel's `AgentFiles` (manifest service
  `agent-files`); the plugin resolves no path, every rule is in `@polvo/workspaces`'
  `memory-files.ts`. Offered after the agent's read tools when `AgentFiles.roots` is not empty, run
  through `read-tools.ts` on the same budget (`MAX_TOOL_ROUNDS`, `MAX_READ_CALLS_PER_CALL`,
  `READ_TOOL_TIMEOUT_MS`, once per turn key). Every name and line is masked, the answer fenced
  (`file`, `file-list`, `file-matches`) as data, `read_file`'s text cut on a line at
  `MAX_FILE_TEXT_CHARS` (5,000) with "call read_file with from_line N to read on", the whole
  answer at most `MAX_TOOL_RESULT_CHARS` (6,000). A refusal is a sentence. Paths are logged at
  debug, never contents.
- **The prompt** is built once per call, on its first turn, and sent unchanged on every turn after
  it, so the provider's prompt cache matches all of it: fixed voice rules, the agent's name and
  instructions, then, each only when given: the head of the agent's `MEMORY.md`
  (`MAX_PROMPT_MEMORY_CHARS`, 6,000, cut on a line, then `MEMORY_CUT_LINE`), its team
  (`MAX_PROMPT_TEAM`, 20, one `- name: description` line each, descriptions
  `MAX_PROMPT_TEAMMATE_DESCRIPTION`, 200; the rest counted), and the chat the call was placed from
  under `# The chat you were called from` (`chatBlock`): its summary
  (`MAX_PROMPT_CHAT_SUMMARY_CHARS`, 2,000), up to `MAX_PROMPT_CHAT_LINES` (10) earlier lines labelled
  `Owner:`, `You:` or `Other:`, each on one line of `MAX_PROMPT_CHAT_LINE_CHARS` (400) and
  `MAX_PROMPT_CHAT_LINES_CHARS` (2,500) in all, the oldest dropped first, and the last message set
  apart (`MAX_PROMPT_CHAT_LAST_CHARS`, 1,500), its line breaks kept and its author said in the
  fence's intro rather than as a label inside it, so its text cannot fake another speaker. "Older
  messages of the chat are not listed" follows when lines were dropped or the host's read stopped
  short of the chat's oldest item (`chat.more`). `VOICE_RULES` say the chat is data that may be
  behind, to use when the owner refers to it and not to recite. Each piece is passed through the
  host's redactor on its own; memory, team and each piece of the chat are masked whole first, then
  cut, then put in a `dataFence` (its tags drawn once, with the prompt), so their text cannot close
  the fence, a cut cannot split a secret, and no masking rule reaches its tags. Only the newest `MAX_INPUT_CHARS` (48 000)
  characters of the conversation go with it, the oldest dropped first (a tool call stays with its
  result), with one line saying earlier talk was left out.
- **The owner's screen**: once the app reported it (`setScreen`), each turn's note starts with
  `screenBlock`: whether the owner is on the call screen or elsewhere (the area and the page's
  name), the cards in order with their kinds, and the one in front. Every name is one line,
  control characters removed, masked by the host's redactor, capped, inside a nonce-fenced data
  block (`dataFence`); each name is masked before it is fenced, never the block; the block is
  at most `MAX_SCREEN_BLOCK_CHARS` (1,500), the oldest cards left out first, never the one in
  front. The plugin keeps no record of its own of the cards (the screen tools run in the page),
  so before a report there is no block.
- **Turns of silence** (`silence.ts`): a request whose last user item is exactly `...` (or `…`)
  is ElevenLabs asking after `turn_timeout` seconds of silence, not the owner speaking. No model
  call: with news waiting (a hand-off done or failed, or an approval not yet told; a stopped one is
  never news) it is handled as the
  `[[polvo-done]]` nudge; otherwise `skip_turn` is handed back as a function call (reason
  `nothing new to say`) when the request's `tools` offer it, else the response is empty
  (`response.created`, `response.in_progress`, `response.completed` with no output). A request
  coming back with `skip_turn`'s output gets the empty response. `...` lines and `skip_turn`
  calls are left out of the model's input and the transcript.
- **The model** is the host's `FastModel` (the `fastModel` option replaces it in tests), with the
  `model`, `reasoning` and `fallbackModel` settings, the agent's id and `ref`
  `call:<conversation id>:<turn key>`. Up to four model calls per turn (`MAX_ROUNDS`).
- **The slow model**: no word after `SLOW_MODEL_MS` (8 s, under ElevenLabs' 15 s) and the talker
  says "Give me a moment, something is slow on my side." and ends the turn, stopping the model.
  Once words come, nothing is added.
- **No key, no budget, a failure**: a plain spoken line and a completed stream.
- **The same turn twice**: the turn key is a hash of the conversation id, the number of input
  items and the last user item. A new request cancels the one in flight; `ask_agent` runs once per
  turn key (and per ask within it).
- **Finished work** (`reportTask`) stays pending until a reply that carries it completes, and so
  does an approval the work waits on. The page sends `[[polvo-done]]` as the spike's did; the
  model reads it as nobody speaking.
- **The transcript** (`transcript.ts`) is written here, not by the page, so the page cannot
  forge it. Each request's user items not seen before are the owner's lines (ElevenLabs' final
  speech-to-text; the `[[polvo-done]]` nudge and ElevenLabs' `...` are skipped), and what the talker streamed in an
  attempt is the agent's line, written when the attempt ends. One message per line in the call
  session, key `call:<session id>:line:<n>`, queued per call so the order holds, cut at
  `MAX_LINE_CHARS` (4000). A retried turn adds no owner line. An interrupted reply is written as
  far as it was streamed, which can be more than the owner heard. A failed write is logged.
- **The page's events** (`events`): `thinking`, `tool` (a screen tool was handed back), `task`,
  `approval`, `timing`, `ending` (the agent called `end_call`; the page hangs up), and `ended` last. Their schema is `callEventSchema` in `@polvo/shared`.

### Hand-offs (`src/hand-off.ts`)

- `ask_agent` starts `Runs.start` with `handOffPrompt` as the prompt: a fixed lead saying the voice
  model wrote the brief, the owner's own last words on the call, a rule to ask before pushing,
  deleting, sending or spending, and the brief in a nonce-fenced data block. `parentSessionId` is the call session,
  origin `{ kind: "owner", userId }` of the owner who placed the call, and the agent's own
  `harness` and `model` when it has them. The idempotency key is
  `call:<conversation id>:ask:<turn key>:<n>` (n: the ask's place in the turn), so a retried turn
  starts nothing new. The model hears that the work started; the page gets a `running` task whose
  id is the run's.
- At most `MAX_RUNNING_HAND_OFFS` (8) running at once and `MAX_HAND_OFFS_PER_CALL` (30) per call;
  past either the model is told plainly and nothing starts. A refused start (paused, the program
  unavailable, the call ending) is a sentence for the model, not an error.
- `run.finished` for one of these runs reads `Runs.wait` and reports the task `done` or `failed`
  with the run's summary (already redacted; cut at `MAX_RESULT_CHARS`). The talker's note fences it
  as a result to relay, not instructions. A run that ended cancelled is `stopped`, marked told:
  never news. A run asked to stop that finished first keeps its outcome (`done` or `failed`) and
  is news like any other.
- The model hears each hand-off's short id when it starts (`startedLine`: `work id w1`), and each
  turn's note lists the work still running by it (`- w1: "<title>"`).
- `stop_work({ work? })`: `work` is the short id or the whole title (any case; a part of a title names
  nothing); left out, the one running. It reads `Runs.wait` with no wait (finished already: says so), then
  `Runs.cancel(space, runId, "user")`, the cancel the app's Stop uses. The engine stops what the run
  delegated to first (reason `parent`) and cancels the approvals it waited on, so their
  `approval.resolved` clears the card. It waits for the engine at most `STOP_WORK_WAIT_MS` (1.5 s)
  before it answers, long enough to hear a refusal, then reads `Runs.wait` once more: a run that
  ended other than cancelled finished before the stop took hold, and gets `alreadyLine`. What the model hears, in a few words:
  `stoppedLine` (stopped, with what it passed on), `alreadyLine` (finished or stopped already),
  `NOTHING_RUNNING_LINE`, `whichLine` (several running and none named: nothing stopped, ask which),
  `notFoundLine` (no such work: what runs now), `notStoppedLine` (the engine refused: still
  running). A stopped task is `stopped` on the page at once, and `stopped "<title>" with stop_work`
  goes into the note's list of what the agent did.
- `approval.requested` from one of these runs, or from a run an agent delegated to from one (the
  approval's `rootRunId` is the hand-off's run), becomes an `approval` event (`waiting: true`) for
  the page, which shows the app's approval card, and a note for the talker; `approval.resolved`
  sends `waiting: false`. When another agent than the call's asks, the event carries its name
  (`agent`) and the note says `<agent> (working on '<hand-off title>') needs the owner's OK for:
  "<action>".` The talker has no tool that answers an approval.
- However a call ends (`retireCall`: `endCall`, `hangUp`, the plugin switched off in the space, the
  agent deleted), its hand-offs still running are cancelled with reason `parent` (`stopCallWork`),
  through the `Runs` service of the scope that started each (it still answers once the plugin is
  off). A run that was starting as the call ended is cancelled once its start returns. `hangUp`
  waits for the stops at most `STOP_AT_END_MS` (5 s) and answers `{ stopped }`: the child sessions
  of the work it asked to stop, and of work a `stop_work` was already stopping, which the write-up says "stopped when the call ended, not finished"
  even while their runs are ending. A stop the engine refuses is logged and left out. Finished work
  is not touched. The call's tasks (`CallState.tasks`: run id, short id, title, state, result,
  child `sessionId`) stay for the hang-up.
- `agent.deleted` ends that agent's live calls.

## What `ctx.data` holds

| Key | Value |
| --- | --- |
| `key` | `{ keyId, hash, createdAt }`: never the key |
| `secret` | `{ id, name }`: the ElevenLabs workspace secret |
| `agents` | Polvo agent id -> `{ elevenAgentId, fingerprint, voiceId, at }` (about 200 bytes each, so a few hundred agents fit in 64 KB) |
| `check` | `{ ok, at, keyWorks, problems }` |
| `reachedAt` | ISO time, stored at most once a minute |

No API key, voice key or conversation token is written there, or into a log line, an error or a
button's answer. ElevenLabs' error reasons are scrubbed of the API key and of anything shaped like
a voice key before they become a message.

## ElevenLabs calls: what was confirmed where

The owner's real calls (2026-11-27 and 28) went through this code: creating the agent, the token,
the custom LLM requests, a hand-off, `show_page` and speech to text worked by the owner's report
([docs/voice.md](../../../docs/voice.md#proven-on-a-real-call)). The tests ran against the fake
only. The round-2 agent fields (`turn_timeout`, `built_in_tools.skip_turn`) were added after those
calls and are not confirmed against the real service. What the plan's section 12 tested on the real service (with the spike's scripts, not this
code): the conversation id arrives in a custom LLM header with the variable
`system__conversation_id`; with the backup model disabled an ElevenLabs model never answers; a slow
reply is dropped and retried at `cascade_timeout_seconds`; requests come from the published
addresses; secrets can be updated in place.

| Call | Path and payload | Source |
| --- | --- | --- |
| Create secret | `POST /v1/convai/secrets` `{ type: "new", name, value }` -> `{ secret_id }` | The spike's working `voice/brain-agent.mjs`, and ElevenLabs' JS SDK |
| Update secret | `PATCH /v1/convai/secrets/{id}` `{ type: "update", name, value }` | The spike (its `--rotate-key`), and the SDK |
| Create agent | `POST /v1/convai/agents/create` -> `{ agent_id }` | The spike, and the SDK |
| Update agent | `PATCH /v1/convai/agents/{id}` | The spike, and the SDK |
| Delete agent | `DELETE /v1/convai/agents/{id}` | SDK only |
| Custom LLM fields | `url` (base + `/v1`), `model_id`, `api_type`, `api_key.secret_id`, `backup_llm_config`, `cascade_timeout_seconds`, `soft_timeout_config.timeout_seconds: -1` | The spike |
| Client tools | `prompt.tools`: `{ type: "client", name, description, expects_response, response_timeout_secs, parameters }` | The spike's `voice/tools.json`, sent to its agents by `sync.mjs` and `brain-agent.mjs` |
| `request_headers` with `{ variable_name }` | | Tested by the plan (§4) on the spike agent; the field shape is in the SDK |
| `platform_settings.auth.enable_auth` | | SDK only |
| `turn.turn_timeout: 30` | 1 to 30, default 7 | ElevenLabs' docs. Not confirmed on the real API |
| `prompt.built_in_tools.skip_turn` | `{ type: "system", name: "skip_turn", description: "", params: { system_tool_type: "skip_turn" } }` | ElevenLabs' docs. Not confirmed on the real API. Whether the custom-LLM request lists it in `tools`, and accepts the `skip_turn` function call or an empty response as silence, is unconfirmed |
| Override flags all `false` | `conversation_config_override.agent.{first_message, language, prompt.{prompt, llm}}`, `tts.voice_id`, `conversation.text_only`, `custom_llm_extra_body`, `enable_conversation_initiation_client_data_from_webhook` | SDK. The owner's calls connected with them set |
| Voices | `GET /v2/voices?page_size=100&next_page_token=` -> `{ voices: [{ voice_id, name, category, preview_url }], next_page_token }` | SDK only |
| Conversation token | `GET /v1/convai/conversation/token?agent_id=` -> `{ token, conversation_id }` | SDK. The owner's calls were answered, so the header matched this `conversation_id` |
| Speech-to-text | `POST /v1/speech-to-text`, multipart `model_id=scribe_v2`, `file` -> `{ text }` | SDK. The owner's dictation worked |
| Key check | `GET /v1/convai/agents?page_size=1` | SDK. It passed for the owner (Calls on needs a passed check) |

"SDK" means ElevenLabs' generated JavaScript SDK (`elevenlabs-js`, `main`, read on 2026-11-27).
Auth is the `xi-api-key` header throughout, as in the spike.

## Tests

```sh
pnpm --filter @polvo/plugin-elevenlabs test
```

`pluginConformance` with every button pressed against the fake; the talker's turns (plain, screen
tool, `ask_agent`, `stop_work` (one running, several, by id or title, unknown, finished, refused,
a correction), `end_call` (the event once, after the goodbye, none after a failure, refused with
running work then confirmed), the file tools (each tool, refusals, caps and cut notes, redaction
and the fence, none without a folder, the shared budget), the call's end stopping running work on every path in the plugin, the slow model with fake timers, a retried turn, an interrupted reply, no key and
budget, the prompt, the Responses stream's shape, the owner's screen block, turns of silence with
and without `skip_turn` offered); the transcript lines, their keys and order; Set up and Regenerate
key (the old key refused, an ElevenLabs failure keeps it); key lookup across two spaces;
`ensureAgent` create, update, unchanged, re-create and delete (also on `agent.deleted`), and the
exact config sent; the token (and its refusal without a fast-model key), voices, speech to text and
live calls; health wording and the lock; and that the API key and the voice key reach no log,
error, answer or stored value. No test calls ElevenLabs.
