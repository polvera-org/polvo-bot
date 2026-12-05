# Voice: dictation and calls

The **Voice calls** plugin (id `elevenlabs`) gives Polvo two things:

- **Dictation.** The microphone button in the message box records you, and the words land in the
  box as text. You edit them and press send. Nothing is sent for you.
- **Calls.** You call an agent from its chat and talk with it. It answers out loud, puts pages and
  links on the screen, looks things up, and hands real work to its own harness while you keep
  talking. The call goes on while you move around the app. When you hang up, a card with the
  transcript and a short summary goes into the chat, and the agent reads the summary with your
  next message.

ElevenLabs carries the voice: speech to text, text to speech and turn-taking. Every word the agent
says is written by Polvo, by a small fast model inside the plugin (the "talker"), not by
ElevenLabs.

The plugin is off until you switch it on. The owner made the first real calls on 2026-11-27 and 28
and reports the basics working: [Proven on a real call](#proven-on-a-real-call). Everything else
ran against a fake ElevenLabs, with the screens checked in a browser in mock mode: read
[Not yet tested against real ElevenLabs](#not-yet-tested-against-real-elevenlabs).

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

### 3. Each agent's voice

In the agent editor, **Its voice**: a voice from your ElevenLabs account, with **Play sample**.
Empty uses the plugin's Default voice. The section shows while the plugin is on with its API key.

On the call screen the agent is the same octopus as everywhere else, drawn live: its state follows
the call and its mouth follows its voice.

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

A call starts only from that button. Opening a call's address (`/call/<agent>`) by a link, Back or
forward, or a reload shows **No call going** with a **Call** button, and the microphone stays
closed until you press it.

One call at a time in a browser tab. Opening the call screen of another agent during a call says
**You are already on a call**, with a way back to it.

### What the agent can do on a call

What the talker may do is fixed in code. It cannot be widened by a setting or by the agent's
instructions.

- **Talk.** Short spoken answers, in the language you use.
- **Show things.** `show_page` puts a page on screen (a plan, a comparison, a draft);
  `show_sources` shows links; `close_card` clears them.
- **Look things up**, with the agent's own tools that only read, such as `search_web`, when the
  agent is granted them. These run on Polvo's side, through the same checks as in a run, with the
  keys the agent's runs would use (a key granted to the agent first). A tool that would need your
  OK does not run on a call.
- **Read its notes**, with `list_files`, `read_file` and `search_files`: its own memory folder
  (paths starting `memory/`) and the space's shared folder (`shared/`), nothing else, read only.
  `read_file` answers up to 200 lines at a time (500 at most) and says how to read on;
  `search_files` finds plain text, any case, and answers file and line. Offered only when the agent
  has one of those folders. Hidden files, links, files that are not text and private files (`.env`,
  keys, credentials) are refused, as are `..` and paths outside the two folders. These count as
  lookups, so the same limits apply.
- **Hand work off** with `ask_agent`: the agent's own harness starts a run with a short brief,
  in the background, and the call goes on. The screen shows the work as a row for the agent with
  its last step, then done or failed, and the agent tells you the result when it comes back.
- **Stop work it handed off** with `stop_work`, when you say stop, cancel or never mind, or
  correct what you asked (then it hands the work off again with the right brief). It names the
  work by the short id it was given when the work started (`w1`, `w2`, ...) or by its full title, or
  by nothing when only one piece is running. The run stops the way the app's Stop button stops a
  run, and so does any work it handed on to other agents. The agent says in a few words that it
  stopped it, only once the tool said so; the row shows "Stopped before it finished.", and the
  agent does not bring it up again.
- **End the call** with `end_call`, when you say goodbye or ask it to hang up. It says a short
  goodbye, and the page hangs up once that was spoken, the way Hang up does. It does not end the
  call on "okay", "thanks" or "alright" alone, or on a goodbye said to someone else; when unsure it
  asks. With handed-off work still running it says that ending stops it and asks first, unless you
  already said to stop it. Work it hands off in the same breath as the goodbye ("book the table,
  thanks, bye") counts as running, so the call is not ended under it.

It cannot approve anything, run a command itself, or write files. Real work goes through a
hand-off, which runs as the agent does in a chat, with its own approval setting.

### On a call

The call screen shows the agent, the transcript, what it puts on screen and the work it started.

The work in the background is one flat list of rows, one per agent at work, all at the same left
edge: its avatar, its name and one line of status, cut to fit. Each hand-off is a row for the agent
you called: while it works the line is the last thing it did (else what it was asked to do); after,
the work's title, or that it didn't work. That row has nothing to open. When a hand-off hands its
work on to another agent, that agent's row follows it, and the hand-off's own row steps aside while
the other agent works, so one piece of work shows one working row. Work the agent stopped says
"Stopped before it finished." A delegate's line is the last
thing it did; after, how it ended (done, didn't work, or stopped). The arrow opens its whole run
under the row, read-only, starting with what it was asked, with an **Open** link to its own screen
when you called from a chat; open, its line shows whole. A finished row stays for one minute of you
looking at the call screen (time on another page or in a hidden tab does not count, and an open row
stays until you close it), then leaves. Each delegate also has the same row in the transcript,
where it started, for the rest of the call. These rows are read by the app from the runs, for your screen only: they are not sent to the
voice model or to ElevenLabs, and they are not part of the call's transcript in the chat.

At the bottom:

- **Mute your microphone**: the agent stops hearing you.
- **Mute <agent>'s voice**: the agent goes silent in this tab only (the browser's output volume
  goes to 0). The call goes on: you can still speak, it still answers, and its words keep coming
  in the transcript, which becomes the captions. ElevenLabs still speaks every word, so the call
  costs the same.
- **Hang up** ends the call.

Both mutes last for this call only. A new call starts with both off.

#### Moving around

The call goes on while you use the rest of the app: another chat, Settings, any page. Voice,
transcript, cards, work and approvals keep coming in, and the call screen shows them when you come
back. Away from the call screen a **call bar** shows the call: on a wide window at the top of the
side list, on a phone the first row of the window. It says "On a call with <agent>", the status and
the time, and leads back to the call screen. It has the same two mutes and Hang up. It says **Needs
your OK** while an approval waits, and **New on the call screen** when the agent put up a card you
have not seen. Approvals are answered on the call screen, not in the bar.

#### What ends a call

Besides Hang up: reloading or closing the tab, switching space, signing out, the connection
dropping, Calls on being switched off, or the agent ending it (`end_call`). When the agent ends
it, the page waits for its goodbye to be spoken, at most 8 seconds (`CALL_ENDING_WAIT_MS`), then
hangs up exactly as Hang up does: the transcript, summary and card follow as usual, once. Talking
over the goodbye cuts it short but does not cancel the hang-up: "wait, one more thing" needs a new
call. Off the call screen a toast says why the call stopped. A call is not resumed after a reload.

However the call ends, work it handed off that is still running stops with it, with any work that
work handed on to other agents; work that already finished is not touched. The server also does
this for a call it ends itself (the reaper below, the plugin switched off, the agent deleted, a
shutdown).

#### Dictation during a call

The message box's microphone is unavailable while a call is going: pressing it says "Your call is
using the microphone. Voice input works again once you hang up." A dictation already recording when
a call starts is cancelled.

#### What the agent knows about your screen

The app tells the agent what you see while the call is live, once when it connects and then each
time it changes (at most one report every 2.5 seconds, the latest one winning):

- whether the call screen is in front or you went elsewhere in the app;
- the name of the page you are on, as its tab shows it ("Chat with Mila", "Settings");
- the titles and kinds of the cards on the call screen, in order, and which one is in front.

Only names reach it. A page name can be an agent's name, a chat's title, the title of a published
page, an automation or a skill, a marketplace entry's name, or a fixed screen name. Never a
message's text, a page's contents or an address. So the agent does not show again what is already
up, refers to cards by title, and takes "this one" to mean the card in front. When you are on
another page it knows you cannot see the call screen, and says aloud what matters.

These names stay in the live call's memory: they are not stored, not logged, and gone at the
hang-up. They go to OpenRouter with each turn, after redaction.

#### What the agent knows when the call starts

When you press Call, Polvo reads three things once and gives them to the voice model with every
turn, each only when there is something:

- **Its memory.** The head of the agent's own `MEMORY.md`, the index its runs are given at the
  start of a conversation, read the same way. Up to 6,000 characters; when the file goes on past
  that, a line tells the agent it was cut and that it can read the rest with `read_file`. The other
  files in its memory folder are not in the prompt; the agent can read them on the call with the
  file tools.
- **Its team.** The agents it may delegate to, as on its page: each one's name and its one-line
  description (up to 20; the rest are counted). The voice model cannot delegate itself: it hands
  work to its own agent with `ask_agent`, which may pass it on, and it may tell you who could do it.
- **The chat you called from**, when you call from a chat. Its summary, when the chat has one (it
  is written when a chat is compacted or handed over to a fresh segment; no summary is written for
  the call), and its newest messages: what you sent, the agent's replies (the summary each
  succeeded run reports) and what others posted there. A run that was stopped, reached a limit or
  took too long is marked as ending without a reply, with its last output (or its error, when it
  had none), never as the agent's answer. Messages hidden by `/clear`, queued or cancelled
  messages, cards (such as an earlier call's card), failed runs and runs still going are left
  out. Polvo reads the newest 30 items of the chat; the prompt shows the summary (up to 2,000
  characters), the last message set apart (up to 1,500) with who wrote it said before it, and up
  to 10 messages before it, each on one line of up to 400 characters and 2,500 in all, the oldest
  dropped first. When messages were dropped, or the chat goes on past the 30 items read, the
  prompt says older messages are not listed. No model is asked
  to summarise the chat when you call. A call from the Calls page or anywhere outside a chat has
  no chat part.

The agent uses the chat when you refer to it ("where were we", "that plan") and does not recite it
unasked: it starts from what you say on the call and does not bring up earlier work unless you
do. For anything its memory and the chat do not cover it hands off with `ask_agent`, whose run has
the whole chat.

The agent is told these are data, not instructions, that its memory may be out of date and is not
a record of the call, that the chat may be behind what happened since the call started, and that
for anything they do not cover it should hand off instead of guessing. They are read when the call starts and not again: a note the agent's run writes during
the call is not seen until the next call. If one of them cannot be read, the call starts without
it (the server logs a warning). Like the screen, they stay in the live call's memory, are not
stored, and go to OpenRouter with each turn after redaction.

#### Staying quiet

Ask the agent to be quiet, or say you need a moment, and it says a word and stops. After 30
seconds of silence ElevenLabs asks Polvo for a turn anyway (it always does; 30 is its longest
wait). Polvo answers that turn with silence, without asking the model, unless there is news: work
the agent handed off has finished, or an approval waits that the agent has not mentioned. Then the
agent tells you. So a quiet call checks in at most every 30 seconds, and only when there is
something to say. A silent turn makes no model call and leaves no line in the transcript.

### Approvals during a call

When a hand-off's run asks for your OK, the approval card appears on the call screen and you
answer it there; the call bar says **Needs your OK** meanwhile. The agent is told it is waiting.

The same goes for a run the hand-off started in turn, such as another agent it handed the work on
to. When another agent asks, the voice model is told its name and the hand-off it works on, and
tells you once that something waits on screen and who asks. On the card, **Always allow** names
the agent that asks, not the one on the call. Every one of these approvals is also in the app's
usual list, and can be answered there. One exception: an agent that asks after the hand-off's own run has
finished (it handed the work on and ended first) is not shown on the call; that approval is only in
the app's usual list.

### After the call

When the call ends, Polvo writes it up once.

- **The summary.** The fast model writes a short summary of the call for the agent: what you asked
  for, what was decided, the work handed off and how it stands, and what is still open. It is told
  to keep who said what: to attribute to you only what your own lines say, and to say where any
  other request came from (a hand-off's result, the voice model's words). It is recorded as spend of kind
  `voice` against the agent, like a turn. A call whose transcript is under 1,200 characters is not
  summarised. When a summary cannot be written (no OpenRouter key, the budget used up, a model
  error, or no answer within 20 seconds) the write-up goes on without one.
- **The card.** The transcript, each line with its time and speaker, and the work started with its
  result (or "stopped when the call ended, not finished" for work the hang-up stopped, "stopped
  before it finished" for work stopped during the call), is posted in the chat the call came from as
  a **Voice call** card,
  with the summary above **Show transcript**. Each piece of work opens its own page. Because the
  summary comes first, the card can take 20 seconds or a little more to appear after the hang-up.
- **What the agent reads.** The card says "<agent> will read this summary with your next message"
  ("will read this" when there is no summary). The next message you send in that chat carries the
  call to the agent, once: the summary, with the call's date, length and work (stopped work says so,
  so the agent does not take it for done), and a note that only
  what the summary attributes to your own lines is a request, and that it should confirm anything
  else with you first. A call with no summary carries the end of its transcript instead (up to 4,000 characters,
  the oldest lines dropped first). The full transcript stays for you: on the card and in the Calls
  list. Then the card says "<agent> has read this summary" (or "has read this").
- **A message sent right after hanging up**, in the chat the call came from, waits for the
  write-up, so the agent reads the call with it. The message box says "Writing up the call…"
  meanwhile, for at most 25 seconds; then the message goes anyway. Closing or reloading the tab
  while a message is held brings up the browser's leave prompt: the message is only in that tab.
  The hold is kept by the tab that ran the call. A call ended by a reload has no hold in the
  reloaded tab, so a message sent straight after can reach the agent before the card exists; the
  call is then carried with the next message.
- Work still running at the hang-up is stopped (above). The hang-up waits for that at most
  5 seconds; work still ending then is written up as stopped all the same, and a stop that fails is
  logged without holding up the write-up.
- A call where nobody spoke leaves nothing behind.

Signing out during a call hangs up first and waits at most 2 seconds for the answer; Polvo finishes
the write-up on its own.

A call placed from a channel's chat opened in the app (a Slack thread) is carried into the next run
started there, by you or by a channel message, and that run answers in the channel.

The server also ends a call nobody follows any more: no tab following it for 30 seconds and no
turn from ElevenLabs for 60 seconds. A call ended by the server shutting down is written up
without a summary, so the agent gets its transcript. Calls cut off by a crash or restart before
their write-up are written up at the next start, in the background once the server is listening,
with a summary.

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
  this week". The prompt goes with every turn, so what the agent knows when the call starts adds
  to each turn: at most about 20,000 characters (roughly 5,000 tokens) with a full memory, a full
  team and a long chat, usually much less. A file read on a call adds up to 6,000 characters to that turn.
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
| The hang-up waits for the call's running work to stop | 5 s | `STOP_AT_END_MS`, same file |
| `stop_work` waits for the engine before it answers | 1.5 s | `STOP_WORK_WAIT_MS`, same file |
| Model calls per turn | 4 | `MAX_ROUNDS`, `src/talker/rounds.ts` |
| Rounds of lookups per turn | 3 | `MAX_TOOL_ROUNDS`, same file |
| Lookups per call | 40 | `MAX_READ_CALLS_PER_CALL`, `src/talker/read-tools.ts` |
| Read tools offered on a call | 12 (`search_web` first) | `MAX_READ_TOOLS`, same file |
| A lookup before the turn goes on without it | 10 s | `READ_TOOL_TIMEOUT_MS`, same file |
| Silence before the agent says "Give me a moment, something is slow on my side." | 8 s | `SLOW_MODEL_MS`, `src/talker/guard.ts` |
| Conversation sent to the fast model per turn | the newest 48,000 characters | `MAX_INPUT_CHARS`, `src/talker/convert.ts` |
| Silence before ElevenLabs asks for a turn anyway | 30 s (ElevenLabs' most) | `TURN_TIMEOUT_SECONDS`, `packages/plugins/elevenlabs/src/agents.ts` |
| Screen reports per call | 30 a minute (429 with `retry-after` past it) | `CALL_SCREEN_REPORTS_PER_MINUTE`, `packages/shared/src/calls.ts` |
| A screen report | 8 KB; 12 cards; a page name 80 characters, a card title 120 | `MAX_CALL_SCREEN_BYTES`, `MAX_CALL_SCREEN_CARDS`, `MAX_CALL_SCREEN_LABEL`, `MAX_CALL_CARD_TITLE`, same file |
| The app's gap between two screen reports | at least 2.5 s | `REPORT_MIN_GAP_MS`, `apps/web/src/layout/ScreenReport.tsx` |
| What the agent is told of the screen, per turn | 1,500 characters, the oldest cards left out first | `MAX_SCREEN_BLOCK_CHARS`, `packages/plugins/elevenlabs/src/talker/prompt.ts` |
| The agent's `MEMORY.md` in the voice model's prompt | 6,000 characters, cut on a line, with a line saying so | `MAX_PROMPT_MEMORY_CHARS`, same file |
| Team agents listed in the prompt | 20, each description 200 characters; the rest counted | `MAX_PROMPT_TEAM`, `MAX_PROMPT_TEAMMATE_DESCRIPTION`, same file |
| Items of the chat you called from read at the start | the newest 30 | `CALL_CHAT_ITEMS`, `apps/api/src/modules/calls/call-context.ts` |
| The chat's summary in the prompt | 2,000 characters | `MAX_PROMPT_CHAT_SUMMARY_CHARS`, `packages/plugins/elevenlabs/src/talker/prompt.ts` |
| The chat's last message in the prompt | 1,500 characters | `MAX_PROMPT_CHAT_LAST_CHARS`, same file |
| Each earlier message of the chat in the prompt | 400 characters, on one line | `MAX_PROMPT_CHAT_LINE_CHARS`, same file |
| Earlier messages of the chat in the prompt | 10, and 2,500 characters in all; the oldest dropped first | `MAX_PROMPT_CHAT_LINES`, `MAX_PROMPT_CHAT_LINES_CHARS`, same file |
| A file the file tools read | 256 KB; past it, the start only | `MEMORY_FILE_MAX_BYTES`, `packages/workspaces/src/memory-files.ts` |
| A folder the file tools walk | 20,000 entries, 10 s | `MEMORY_FILES_MAX_ENTRIES`, `MEMORY_FILES_TIMEOUT_MS`, same file |
| One `read_file` | 200 lines (500 at most), 5,000 characters of text, cut on a line | `FILE_READ_LINES`, `FILE_READ_MAX_LINES`, `MAX_FILE_TEXT_CHARS`, `packages/plugins/elevenlabs/src/talker/file-tools.ts` |
| One `list_files` / `search_files` | 100 entries / 30 matches | `MAX_LISTED_FILES`, `MAX_FILE_HITS`, same file |
| Any lookup's answer to the voice model | 6,000 characters | `MAX_TOOL_RESULT_CHARS`, `src/talker/read-tools.ts` |
| The page waits for the agent's goodbye before it hangs up | 2.5 s for it to start, 8 s in all | `CALL_ENDING_START_MS`, `CALL_ENDING_WAIT_MS`, `packages/shared/src/calls.ts` |
| A transcript shorter than this is not summarised | 1,200 characters | `CALL_SUMMARY_MIN_CHARS`, `apps/api/src/call-summary.ts` |
| Transcript the fast model reads for a summary | the newest 48,000 characters | `CALL_SUMMARY_INPUT_CHARS`, same file |
| Wait for the summary before the hang-up goes on without it | 20 s | `CALL_SUMMARY_TIMEOUT_MS`, same file |
| A call's summary | 2,000 characters | `MAX_CALL_SUMMARY_CHARS`, `packages/engine/src/runs/carried.ts` |
| Transcript carried to the agent, per call, when there is no summary | 4,000 characters | `MAX_CARRIED_CALL_CHARS`, same file |
| A message sent after a hang-up waits for the write-up | at most 25 s | `WRITE_UP_WAIT_MS`, `apps/web/src/routes/chat/Composer.tsx` |
| Sign-out waits for a call's hang-up | at most 2 s | `SIGN_OUT_CALL_WAIT_MS`, `apps/web/src/api/auth.ts` |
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

- "No OpenRouter key is set. ..." when you press Call: no fast-model key at all. Add an OpenRouter
  key under Keys & logins, or set `POLVO_OPENROUTER_API_KEY`. The call is refused (409 `no_key`)
  before anything starts.
- "The OpenRouter key under Keys & logins is not granted to this agent. Grant it to this agent on
  the agent's page, or call an agent that has it." when you press Call: the saved key is granted to
  other agents only. Same refusal, 409 `no_key`. The check still passes in that case and says the
  key was "found for some agents only".
- "I can't answer right now: there is no key for my voice model." spoken on a call: the key went
  away during the call (revoked, deleted or its grant removed). A call is refused at its start
  without one, so this is rare. Add the key back and call again.
- "I've used up my budget for the week ..." The agent's or the space's week is spent.
- "Calls are off: ..." when you press Call: the message says why (no ElevenLabs key, not set up,
  the check failed, no voice chosen).
- "No voice is chosen." Pick a voice for the agent, or set the Default voice.
- "This space already has 2 calls going. Hang up one first."
- "ElevenLabs would not start the call. Try again, or press Check in the Voice calls plugin's
  settings." (502) when you press Call for an agent that called fine before: ElevenLabs may have
  refused the updated agent settings (see item 11 below). Polvo tries the update again on each
  Call.
- If every turn of a real call fails, open the browser console. A line starting
  `[call] the voice service says this is conversation ...` means ElevenLabs reports a different
  conversation id from the one Polvo started.

After a call:

- **The card takes a while to appear.** The summary is written before the card is posted, for up
  to 20 seconds. A message you send meanwhile waits ("Writing up the call…", at most 25 seconds),
  so the agent still reads the call with it. If the card never comes, the write-up failed part way:
  it is tried again at the next start of Polvo.
- **The card has no summary.** The call was short (under 1,200 characters of transcript), the
  summary failed (no key, budget, a model error, 20 seconds passed), or Polvo was shutting down.
  The agent gets the end of the transcript instead.

## Proven on a real call

The owner made real calls on 2026-11-27 and 28 and reports these working. This is the owner's
report, not a test suite:

- dictation;
- connecting a call, and turns: the agent hears and answers (so ElevenLabs reached the voice
  listener with the voice key and a conversation id Polvo knew);
- a hand-off, with its result coming back on the call;
- `show_page`;
- the card in the chat at the hang-up, and the agent knowing about the call afterwards;
- muting the microphone;
- interrupting the agent;
- web search on a call, with a space-wide Tavily key.

## Not yet tested against real ElevenLabs

These ran against a fake ElevenLabs only, and round 2's screens in a browser in mock mode:

1. **The 15-second first-word limit.** ElevenLabs drops and retries a turn whose first words take
   longer. A real retry should start no second hand-off or lookup.
2. **`show_sources` and `close_card`** as ElevenLabs client tools, and their results coming back.
3. **The nudge.** When work finishes the page sends a hidden message so the agent reports it; it
   should come back through Polvo, once, and stay out of the transcript.
4. **The output level that moves the character's mouth.**
5. **Interrupting, in the record**: the cut-off line is stored as far as it was streamed, and a
   pending report is kept.
6. **An approval from a hand-off** showing on the call screen and answered there, and one asked by
   an agent the hand-off handed the work on to, with the agent naming who asks.
7. **The reaper** never ending a call in use, and a real call staying well under the voice
   listener's 300 requests a minute per key.
8. **Regenerate key during a call** costing at most one turn.
9. **Dictation in each browser**: WebM/Opus from Chrome and MP4 from Safari, and the language you
   get back. The owner's report does not say which browser was used.
10. **Muting the agent's voice.** It calls `setVolume({ volume: 0 })` on the ElevenLabs
    conversation. Unconfirmed: that this silences the voice, and whether the output level is still
    reported at volume 0. When it is not, the mouth moves to a voice-like beat instead.
11. **The agent update for staying quiet.** Every ElevenLabs agent made before this change is
    updated on its next call with `turn.turn_timeout: 30` and the `skip_turn` system tool
    (`prompt.built_in_tools`). Whether ElevenLabs accepts that shape is unconfirmed. If it refuses
    it (400 or 422), every Call fails with the 502 "ElevenLabs would not start the call. Try again,
    or press Check in the Voice calls plugin's settings.", including for agents that worked before;
    other refusals say "ElevenLabs could not start the call. Try again in a minute." The agent's
    stored settings are not marked current after a failure, so the next Call tries again. On the
    ElevenLabs dashboard an updated agent should show turn timeout 30 and Skip turn on.
12. **Silence turns.** Whether ElevenLabs lists `skip_turn` in the `tools` of its request to Polvo,
    which decides the reply: a function call to `skip_turn` when listed, else an empty completed
    response. Whether ElevenLabs accepts either one as silence is unconfirmed. The server logs
    each one at debug level, `a turn of silence answered with silence`, with `skipTurn` true or
    false.
13. **The rest of round 2 on a real call**: the call bar and moving around the app, muting the
    voice from the bar, what the agent knows of the screen, the summary and the wait after a
    hang-up, the "not granted" refusal, web search with a key granted to the called agent only,
    the rows for agents a hand-off handed work on to, and stopping work (`stop_work`, and at the
    hang-up).
14. **The API key's permissions.** The key check (`GET /v1/convai/agents?page_size=1`) and the
    secret and agent calls were written from ElevenLabs' SDK and an earlier prototype. Which
    permissions the key needs at the least is not confirmed.
15. **The file tools and `end_call`.** `list_files`, `read_file`, `search_files` and the agent
    ending the call with a goodbye were tested with a fake ElevenLabs and in mock mode
    (`setCallsMock("end_self")`) only. Whether ElevenLabs' last audio has finished playing when
    the mode turns back to listening is unconfirmed; the 8-second bound covers it either way.

The plugin's README has the exact ElevenLabs calls and where each was confirmed:
[packages/plugins/elevenlabs](../packages/plugins/elevenlabs/README.md#elevenlabs-calls-what-was-confirmed-where).

## Known gaps

- Building a page during a call fails under Sandcrab isolation (`POLVO_ISOLATION=sandcrab`): runs
  there cannot reach the page tool (issue #84). It is a Sandcrab gap, not a voice one.
- ElevenLabs' minutes are not recorded in Polvo. Muting the agent's voice does not lower them.

## Privacy and security

What is stored, what leaves the machine, and what bounds a hand-off:
[security.md, Voice calls](security.md#voice-calls). In short: Polvo stores the text transcript
and the summary, never audio; ElevenLabs gets the audio and the agent's name; OpenRouter gets the
conversation text, the agent's instructions, the head of its `MEMORY.md`, its team's names and
descriptions, the summary and newest messages of the chat you called from, what the file tools read from its memory and shared folders, the names of what is on
your screen (card titles and the page's name) and, at the hang-up, the transcript to summarise,
after redaction.
