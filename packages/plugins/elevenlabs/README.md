# @polvo/plugin-elevenlabs

The Voice calls plugin (id `elevenlabs`). It lets the owner call an agent and hear it answer, with
ElevenLabs carrying the voice and Polvo writing every word. The plan is
[docs/plans/polvo-voice-calls.md](../../../docs/plans/polvo-voice-calls.md); this package is its
ticket 4, the skeleton.

What is here now:

- the settings and the three buttons (Set up, Regenerate key, Check);
- the voice key the voice route checks (`VoiceKeys`), and the route's other side (`VoiceControl`);
- one ElevenLabs agent per Polvo agent, created and updated through `ElevenLabsControl`;
- health in plain words, and a lock on "Calls on";
- a fake ElevenLabs in `@polvo/plugin-elevenlabs/testing`.

Not here yet: the talker (a live call hears one fixed line until ticket 5), the calls routes and
screen (ticket 8), the `FastModel` service (ticket 2: the fast-model key reads "not checked yet").

The plugin is off until the owner switches it on (`defaultEnabled: false`). It registers no tool,
channel, step or harness, and it has no HTTP routes: the API's `apps/api/src/modules/calls/` reach
it through the services below.

## Settings

| Field | Kind | Default | What it is |
| --- | --- | --- | --- |
| `apiKey` | secret (`api_key`) | | The ElevenLabs API key. It needs Agents (read and write), Voices and Speech to text |
| `calls` | toggle | off | "Calls on". Locked off until a check passes (see below) |
| `defaultVoice` | text | | The ElevenLabs voice id for an agent with no voice of its own (`agents.voice_id`) |
| `model` | text | `deepseek/deepseek-v4.1-flash-1017` | The fast model a call talks with (OpenRouter id). Read by the talker, later |
| `reasoning` | toggle | off | Let the fast model reason. Read by the talker, later |
| `fallbackModel` | text | | Another OpenRouter model id, tried when the first fails. Read by the talker, later |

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
  and checks that set up is done and the voice address is set. The result is kept.

Both key buttons write the audit rows `voice.key_created` or `voice.key_regenerated`, with actor
`system`: a settings button does not say who pressed it.

## Health and the lock

`health` makes no network call. It reports the API key (not saved, not checked yet, works, or
failed at the last check), the fast-model key ("not checked yet" until `FastModel` exists, behind
the `fastModel` option), the voice address, set up, and "ElevenLabs last reached Polvo at <time>"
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
  `conversationToken`, `voices`, `transcribe`, `status`, `registerCall`, `endCall`, `liveCall`.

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
- `platform_settings.auth.enable_auth: true`;
- every override off: `custom_llm_extra_body`, webhook client data, and the
  `conversation_config_override` fields named in the code, all `false`;
- one fixed prompt line; the talker builds the real prompt.

No kernel event tells a plugin that an agent was deleted. `removeAgent(space, agentId)` is there
for the agents route to call; it is not wired yet. Switching the plugin off does not delete the
ElevenLabs agents either.

### Live calls

`registerCall` / `endCall` keep a small in-memory map per space, by ElevenLabs conversation id;
switching the plugin off in a space drops its calls. `respond` answers a live call with one fixed
line (`PLACEHOLDER_LINE`) as a Responses event stream ending in `data: [DONE]`, the shape the
spike's talker sends; anything else gets null (the route's 404). The talker replaces this.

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

Nothing in this package has been run against the real ElevenLabs. Everything ran against the fake
only. What the plan's section 12 tested on the real service (with the spike's scripts, not this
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
| `request_headers` with `{ variable_name }` | | Tested by the plan (§4) on the spike agent; the field shape is in the SDK |
| `platform_settings.auth.enable_auth` | | SDK only |
| Override flags all `false` | `conversation_config_override.agent.{first_message, language, prompt.{prompt, llm}}`, `tts.voice_id`, `conversation.text_only`, `custom_llm_extra_body`, `enable_conversation_initiation_client_data_from_webhook` | SDK only. Not confirmed that the real API accepts every one on create |
| Voices | `GET /v2/voices?page_size=100&next_page_token=` -> `{ voices: [{ voice_id, name, category, preview_url }], next_page_token }` | SDK only |
| Conversation token | `GET /v1/convai/conversation/token?agent_id=` -> `{ token, conversation_id }` | SDK only. That this `conversation_id` matches the header is untested (plan §12) |
| Speech-to-text | `POST /v1/speech-to-text`, multipart `model_id=scribe_v2`, `file` -> `{ text }` | SDK only |
| Key check | `GET /v1/convai/agents?page_size=1` | Assumed cheap and harmless; not run |

"SDK" means ElevenLabs' generated JavaScript SDK (`elevenlabs-js`, `main`, read on 2026-11-27).
Auth is the `xi-api-key` header throughout, as in the spike.

## Tests

```sh
pnpm --filter @polvo/plugin-elevenlabs test
```

`pluginConformance` with every button pressed against the fake; Set up and Regenerate key (the old
key refused, an ElevenLabs failure keeps it); key lookup across two spaces; `ensureAgent` create,
update, unchanged, re-create and delete, and the exact config sent; the token, voices, speech to
text and live calls; health wording and the lock; and that the API key and the voice key reach no
log, error, answer or stored value. No test calls ElevenLabs.
