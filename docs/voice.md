# Voice: dictation and calls

The **Voice calls** plugin (id `elevenlabs`) gives Polvo two things:

- **Dictation.** The microphone button in the message box records you, and the words land in the
  box as text. You edit them and press send. Nothing is sent for you.
- **Calls.** You call an agent from its chat and talk with it. It answers out loud, puts pages and
  links on the screen, looks things up, and hands real work to its own harness while you keep
  talking. When you hang up, the transcript goes into the chat.

ElevenLabs carries the voice: speech to text, text to speech and turn-taking. Every word the agent
says is written by Polvo, by a small fast model inside the plugin (the "talker"), not by
ElevenLabs.

The plugin is off until you switch it on. It has been tested against a fake ElevenLabs only, and
its screens were checked in a browser in mock mode. No real call has been made yet: read
[Not yet tested against real ElevenLabs](#not-yet-tested-against-real-elevenlabs) before your
first one.

## What you need

| What | For | Where |
| --- | --- | --- |
| An ElevenLabs account and API key | Dictation and calls | ElevenLabs › Developers › API keys. The key needs read and write access to Agents, and access to Voices and Speech to text |
| An OpenRouter key | Calls (the talker's fast model) | **Settings › Keys & logins** (host `openrouter.ai`), or `POLVO_OPENROUTER_API_KEY` on the server. A key granted to the agent is used first, then a space-wide one, then the server's |
| A public HTTPS address for the voice port | Calls | A Tailscale Funnel on a desktop, or your reverse proxy on a server (below). Dictation does not need it |
| A microphone and a recent browser | Both | Browsers allow the microphone only on `https://` pages and on `localhost` |

## How a call reaches Polvo

During a call ElevenLabs calls Polvo once or more per turn, at `POST /v1/responses` on the
**voice listener**: a second listener, separate from the app, that serves that one route and
nothing else.

- It listens on `POLVO_VOICE_PORT` (default 4440), and only when `POLVO_VOICE_URL` is set.
- `POLVO_VOICE_URL` is the public address ElevenLabs uses. It must be `https://`: ElevenLabs sends
  the voice key on every request. Polvo refuses to start with an `http://` address, except for
  `localhost` and `127.0.0.1`.
- In the workspace container the port is published on `127.0.0.1` only
  (`deploy/workspace/compose.voice.yaml`, added only while `POLVO_VOICE_URL` is set). The host
  port is `POLVO_HOST_VOICE_PORT` in `.env`, default 4440.
- The app, its sign-in page and the API are never on this address.

## Set it up

### 1. The public address

**On a desktop, with Tailscale Funnel.** Funnel must be allowed for the machine in your tailnet's
policy (the command says how when it is not).

```sh
tailscale funnel --bg 4440
```

It prints the address, `https://<machine>.<tailnet>.ts.net`. `tailscale funnel status` shows it
again later. `tailscale funnel --https=443 off` closes this funnel only; `tailscale funnel reset`
clears every serve and funnel entry of the machine.

Put the address in the server settings and restart:

- Development stack: add `POLVO_VOICE_URL=https://<machine>.<tailnet>.ts.net` to
  `~/.polvo-dev-stack/polvo.env`, then `pnpm dev:stack:stop && pnpm dev:stack`. The start prints a
  `voice` line, and `pnpm dev:stack:status` shows `127.0.0.1:4440->4440/tcp`. More in
  [dev.md](dev.md#a-first-real-call).
- Installed polvo ([deploy/workspace](../deploy/workspace/README.md)): set `POLVO_VOICE_URL` in
  `polvo.env`, then `polvo restart`. `bin/polvo` adds `compose.voice.yaml` by itself once the
  line is there.

**On a server, behind a reverse proxy.** Give the voice listener a hostname of its own, for
example `voice.example.com`, and have the proxy forward that hostname, over HTTPS, to
`127.0.0.1:4440` (or your `POLVO_HOST_VOICE_PORT`). Forward nothing else to that port, and do not
put the voice port behind the app's hostname. Then set `POLVO_VOICE_URL=https://voice.example.com`
in `polvo.env` and run `polvo restart`. The voice listener does not check the `Host` header, so
`POLVO_ALLOWED_HOSTS` needs no entry for this name.

ElevenLabs publishes the addresses its servers call from. If your firewall or proxy can limit
who reaches that hostname, you can allow only those addresses; look them up in ElevenLabs'
documentation. Polvo does not check the caller's address itself.

**By hand, without the container.** The voice listener binds `POLVO_HOST` on `POLVO_VOICE_PORT`,
the same interface as the app. Point your tunnel or proxy at it.

### 2. The plugin's settings

Open the plugin's page (**Settings › Plugins › Voice calls**, `/plugins/elevenlabs`) and switch it
on in the space. Then, in this order:

1. **ElevenLabs API key.** Save it. Dictation works from here on.
2. **Set up.** Polvo makes a voice key for the space (`pvk_...`), stores it on ElevenLabs as a
   workspace secret named `polvo_voice_key_<key id>`, and keeps only a hash of it. Pressed again,
   it changes nothing.
3. **Check.** Asks ElevenLabs one question with your API key, and checks that Set up is done,
   that `POLVO_VOICE_URL` is set and that an OpenRouter key is found. A key granted only to some
   agents counts: the check passes and says "found for some agents only", and calls work with
   those agents. The result is kept.
4. **Calls on.** Can be switched on only while the last check passed and `POLVO_VOICE_URL` is
   set. It shows the Call button in chats. A failed check switches it off again.

The other settings:

| Setting | Default | What it is |
| --- | --- | --- |
| Default voice | empty | The ElevenLabs voice id an agent speaks with when it has no voice of its own. A call to an agent with neither is refused |
| Fast model | `deepseek/deepseek-v4.1-flash-1017` | The OpenRouter model id the talker uses |
| Let the fast model reason | off | Slower to answer. Off keeps replies within about a second |
| Fallback model | empty | Another OpenRouter model id, tried when the fast model fails before saying anything |

**Regenerate key** makes a new voice key and writes it into the same ElevenLabs secret. The old
key stops working on the next request; a call in progress may lose a turn. If ElevenLabs fails,
nothing changes and the old key keeps working. Press it if you think the key leaked.

**Switching the plugin off** in a space pauses its key: requests with it are refused, and live
calls end. Switching it on again brings the same key back. Only Regenerate key replaces it.

Each agent you call gets an ElevenLabs agent of its own, named `Polvo: <agent name>`, made the
first time you call it and updated at the next call after its name or voice changed. Deleting a Polvo agent deletes its
ElevenLabs agent where the plugin is on. Switching the plugin off, or deleting the space, deletes
nothing on ElevenLabs: remove the agents and the secret there yourself.

### 3. Each agent's voice and look

In the agent editor, **Its voice and look**:

- **Voice**: a voice from your ElevenLabs account, with **Play sample**. Empty uses the plugin's
  Default voice. The row shows while the plugin is on with its API key.
- **Drawn as**: **Polvo** (the octopus) or **Portrait** (a dithered 3D bust). The call screen and
  the editor's preview draw the chosen style. Lists and chats still draw the octopus for a
  Portrait agent.

## Using it

### Dictation

Press **Voice input** in the message box, talk, then press it again or **Add to message**. The
recording is sent once, when you stop, and the words go in at the cursor. The language is
detected from what you say. A recording stops by itself at 5 minutes. The audio is not stored or
logged.

When the plugin is off or has no API key, the button says so and links to the plugin's page.

### Calling an agent

Press the **Call** button in the agent's chat header. It shows while Calls on is switched on, for
an agent you chat with directly that is not paused. The browser asks for the microphone the first
time.

On the call screen you see the agent, the transcript, what it puts on screen and the work it
started. **Mute** stops your microphone; **Hang up** ends the call. Leaving the screen or closing
the tab hangs up too.

### What the agent can do on a call

What the talker may do is fixed in code. It cannot be widened by a setting or by the agent's
instructions.

- **Talk.** Short spoken answers, in the language you use.
- **Show things.** `show_page` puts a page on screen (a plan, a comparison, a draft);
  `show_sources` shows links; `close_card` clears them.
- **Look things up**, with the agent's own tools that only read, such as `search_web`, when the
  agent is granted them. These run on Polvo's side, through the same checks as in a run. A tool
  that would need your OK does not run on a call.
- **Hand work off** with `ask_agent`: the agent's own harness starts a run with a short brief,
  in the background, and the call goes on. The screen shows the task as Working, Done or Didn't
  work, and the agent tells you the result when it comes back.

It cannot approve anything, run a command itself, or write files. Real work goes through a
hand-off, which runs as the agent does in a chat, with its own approval setting.

### What the agent knows about your screen

The app tells the agent what you see while the call is live, each time it changes: whether the
call screen is in front or you went elsewhere in the app, the name of that page as the top bar
shows it ("Chat with Scout", "Settings"), the titles and kinds of the cards on the call screen in
order, and which card is in front. Never what a page holds: only its name. So the agent does not
show again what is already up, refers to cards by title, and takes "this one" to mean the card in
front. When you are on another page it knows you cannot see the call screen, and says aloud what
matters.

These names stay in the live call's memory: they are not stored, not logged, and gone at the
hang-up. They go to OpenRouter with each turn, after redaction. The app's side that sends them is
not built yet: until it is, the agent knows only what it said.

### Quiet on a call

Ask the agent to be quiet, or say you need a moment, and it says a word and stops. After 30
seconds of silence ElevenLabs asks Polvo for a turn anyway (it always does; 30 is its longest
wait). Polvo answers that turn with silence, without asking the model, unless work the agent
handed off has news: then the agent tells you. So a quiet call checks in at most every 30 seconds,
and only when there is something to say. These silences leave no line in the transcript.

### Approvals during a call

When a hand-off's run asks for your OK, the approval card appears on the call screen and you
answer it there. The agent is told it is waiting. Approvals asked by runs that the hand-off itself
started (a helper or a child) do not show on the call screen yet: answer them in the app.

### Hanging up

When the call ends, Polvo writes it up once:

- The transcript, each line with its time and speaker, and the work started with its result (or
  "still running"), is posted in the chat the call came from as a **Voice call** card. **Show
  transcript** unfolds it, and each piece of work opens its own page.
- The fast model writes a short summary of the call for the agent: what you asked for, what was
  decided, the work handed off and how it stands, and what is still open. It shows on the card
  above **Show transcript**. A call whose transcript is under 1,200 characters is not summarised.
  The summary is recorded as spend of kind `voice` against the agent, like a turn. When it cannot
  be written (no OpenRouter key, the budget used up, a model error, or no answer within 20
  seconds) the card has no summary.
- The card says "<agent> will read this summary with your next message" ("will read this" when
  there is no summary). The next message you send in that chat carries the call to the agent,
  once: the summary, with the call's date, length and work. A call with no summary carries its
  transcript instead (up to 4,000 characters, the oldest lines dropped first). The agent does not
  get the full transcript: it stays in the app, on the card and in the Calls list. Then the card
  says "<agent> has read this summary" (or "has read this").
- Work still running at the hang-up keeps running.
- A call where nobody spoke leaves nothing behind.

A call placed from a channel's chat opened in the app (a Slack thread) is carried into the next run
started there, by you or by a channel message, and that run answers in the channel.

The server also ends a call nobody follows any more: no call screen open for 30 seconds and no
turn from ElevenLabs for 60 seconds. Calls cut off by a restart are written up at the next start.

### The Calls list

In the chat's **...** menu, **Calls with <agent>** lists the calls with that agent, newest first,
with their length, the first words and how much work they started. Open one to read its transcript
and work.

### Deleting a call

On a call's page, **Delete call** removes its transcript and the work started in it, with their
runs and folders. It is refused while the call is going, and while work started in it is still
running. The note in the chat, with its copy of the transcript, stays. This cannot be undone.

## What a call costs

A call spends money in two places. Polvo records one of them.

- **The fast model, on OpenRouter.** Each turn, each lookup the talker makes, and the summary
  written at the hang-up, is recorded as spend of kind `voice` against the agent you called. It
  counts toward the agent's week and the space's week, so their limits apply: at a limit the agent
  says it has used its budget and stops answering on that call. It shows in the agent's "Spending
  this week".
- **ElevenLabs' own minutes.** ElevenLabs bills the conversation (speech in and out) to your
  ElevenLabs account. Polvo does not record this cost and no Polvo limit applies to it. See it on
  the ElevenLabs dashboard. Dictation's speech to text runs on the same account.

Hand-offs are ordinary runs of the agent and are recorded as runs are.

## Limits

| Limit | Value | Where in the code |
| --- | --- | --- |
| Live calls per space | 2 | `MAX_LIVE_CALLS`, `packages/shared/src/calls.ts` |
| Hand-offs running at once, per call | 8 | `MAX_RUNNING_HAND_OFFS`, `packages/plugins/elevenlabs/src/hand-off.ts` |
| Hand-offs per call | 30 | `MAX_HAND_OFFS_PER_CALL`, same file |
| Model calls per turn | 4 | `MAX_ROUNDS`, `src/talker/rounds.ts` |
| Rounds of lookups per turn | 3 | `MAX_TOOL_ROUNDS`, same file |
| Lookups per call | 40 | `MAX_READ_CALLS_PER_CALL`, `src/talker/read-tools.ts` |
| Read tools offered on a call | 12 (`search_web` first) | `MAX_READ_TOOLS`, same file |
| A lookup before the turn goes on without it | 10 s | `READ_TOOL_TIMEOUT_MS`, same file |
| Silence before the agent says "Give me a moment, something is slow on my side." | 8 s | `SLOW_MODEL_MS`, `src/talker/guard.ts` |
| Conversation sent to the fast model per turn | the newest 48,000 characters | `MAX_INPUT_CHARS`, `src/talker/convert.ts` |
| A transcript shorter than this is not summarised | 1,200 characters | `CALL_SUMMARY_MIN_CHARS`, `apps/api/src/call-summary.ts` |
| Transcript the fast model reads for a summary | the newest 48,000 characters | `CALL_SUMMARY_INPUT_CHARS`, same file |
| Wait for the summary before the hang-up goes on without it | 20 s | `CALL_SUMMARY_TIMEOUT_MS`, same file |
| A call's summary | 2,000 characters | `MAX_CALL_SUMMARY_CHARS`, `packages/engine/src/runs/carried.ts` |
| Transcript carried to the agent, per call, when there is no summary | 4,000 characters | `MAX_CARRIED_CALL_CHARS`, same file |
| Dictation recording | 10 MB, 5 minutes | `MAX_DICTATION_BYTES`, `MAX_DICTATION_MS`, `packages/shared/src/calls.ts` |
| Dictation recordings per account | 20 a minute | `DICTATION_RATE_LIMIT`, `apps/api/src/modules/calls/dictation.routes.ts` |

Past a hand-off or lookup limit the agent says so on the call and nothing starts.

## Troubleshooting

The plugin's page shows its health. Each line, and what to do:

| It says | Do this |
| --- | --- |
| No ElevenLabs API key yet. Add it, then press Set up. | Save the key |
| Not set up yet. Press Set up. | Press **Set up** |
| The voice address is not set. Set POLVO_VOICE_URL and restart Polvo. | Set up the [public address](#1-the-public-address) |
| Not checked yet. Press Check. | Press **Check** |
| The last check failed. ... | Fix what follows it (below), then press **Check** |
| Ready for calls. | Nothing |

What a failed check can say:

| Problem | Do this |
| --- | --- |
| No ElevenLabs API key is saved. | Save the key |
| An ElevenLabs refusal, or "The ElevenLabs key could not be checked." | Check that the key exists and may read Agents |
| Voice calls are not set up yet: press Set up. | Press **Set up** |
| The voice address is not set: set POLVO_VOICE_URL and restart Polvo. | Set `POLVO_VOICE_URL`, restart |
| No fast-model key was found: add an OpenRouter key under Keys & logins. | Add an OpenRouter key (space-wide, or granted to the agents you call) |

The health details also say "ElevenLabs last reached Polvo at <time>" or "ElevenLabs has not
reached Polvo yet". That is what the voice listener saw, not a test: Polvo cannot ask ElevenLabs
whether it can reach the address. If a call connects but the agent never answers and this line
does not move, ElevenLabs is not reaching the voice listener: check the Funnel or the proxy, and
that `POLVO_VOICE_URL` is the address they serve.

On a call:

- "I can't answer right now: there is no key for my voice model." No OpenRouter key: add one.
- "I've used up my budget for the week ..." The agent's or the space's week is spent.
- "Calls are off: ..." when you press Call: the message says why (no key, not set up, the check
  failed, no voice chosen).
- "No voice is chosen." Pick a voice for the agent, or set the Default voice.
- "This space already has 2 calls going. Hang up one first."
- "The OpenRouter key under Keys & logins is not granted to this agent. ..." when you press Call:
  the saved key is granted to other agents only. Grant it to this agent on its page, or call an
  agent that has it.
- If every turn of a real call fails, open the browser console. A line starting
  `[call] the voice service says this is conversation ...` means ElevenLabs reports a different
  conversation id from the one Polvo started, which is the first item below.

## Not yet tested against real ElevenLabs

Everything here ran against a fake ElevenLabs. Expect trouble with these on a first real call:

1. **The conversation id.** Polvo registers the call under the `conversation_id` from the
   conversation token, and answers only requests whose `X-Conversation-Id` header matches it. If
   ElevenLabs sends a different id, every turn gets 404 and the agent never speaks.
2. **Reaching the voice listener** through a Funnel or proxy with the key from the workspace
   secret, and the health line showing "last reached".
3. **Starting the call** from Polvo's token, with every override switched off on the ElevenLabs
   agent. That the real API accepts each override flag on create is not confirmed.
4. **The 15-second first-word limit.** ElevenLabs drops and retries a turn whose first words take
   longer. A real retry should start no second hand-off or lookup.
5. **Screen tools** (`show_page`, `show_sources`, `close_card`) running as ElevenLabs client tools
   in the page, and their results coming back.
6. **The nudge.** When work finishes the page sends a hidden message so the agent reports it; it
   should come back through Polvo and stay out of the transcript.
7. **Mute**, and the output level that moves the character's mouth.
8. **Interrupting the agent**: the cut-off line is stored, and a pending report is kept.
9. **An approval from a hand-off** showing on the call screen and answered there.
10. **The reaper** never ending a call in use, and a real call staying well under the voice
    listener's 300 requests a minute per key.
11. **Regenerate key during a call** costing at most one turn.
12. **Dictation with real audio**: WebM/Opus from Chrome, MP4 from Safari, and the language you
    get back.
13. **Staying quiet.** Polvo answers ElevenLabs' turn after a silence (its `...`) with a call to
    its `skip_turn` system tool, or with an empty completed response when the request does not
    offer that tool. Neither reply, nor the `skip_turn` tool and `turn_timeout: 30` on the
    ElevenLabs agent, has been run against the real service.
14. **The API key's permissions.** The key check (`GET /v1/convai/agents?page_size=1`) and the
    secret and agent calls were written from ElevenLabs' SDK and an earlier prototype, not run by
    this code.

The plugin's README has the exact ElevenLabs calls and where each was confirmed:
[packages/plugins/elevenlabs](../packages/plugins/elevenlabs/README.md#elevenlabs-calls-what-was-confirmed-where).

## Known gaps

- Approvals asked by a hand-off's own helpers or children do not show on the call screen.
- A Portrait agent is still drawn as the octopus in lists and chats.
- ElevenLabs' minutes are not recorded in Polvo.

## Privacy and security

What is stored, what leaves the machine, and what bounds a hand-off:
[security.md, Voice calls](security.md#voice-calls). In short: Polvo stores the text transcript,
never audio; ElevenLabs gets the audio and the agent's name; OpenRouter gets the conversation
text, the agent's instructions and the names of what is on your screen (card titles and the page's
name), after redaction.
