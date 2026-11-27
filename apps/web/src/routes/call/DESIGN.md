# Calls: `/call/:agentId`

## Who is here and why

The owner, mid-chat, who would rather talk than type: hands busy, walking, or thinking out loud.
They pressed the phone in the chat's header. They want to hear the agent, see that it heard them,
and see what it puts on screen. Then they hang up and are back in the chat, where the transcript is.

**One primary action: Hang up.** Mute is the only other control. Nothing else on the screen asks
for a decision.

## What they see first

Top to bottom: the agent, large (its own character style, the look it wears everywhere, alive:
idle, listening, thinking, talking with its mouth moving to its voice); the status word under it
(_Connecting_, _Listening_, _Thinking_, _Speaking_, _Muted_); the work it took on in the background,
one line each with its state; the cards it put on screen; the transcript; mute and hang-up pinned at
the bottom, where a thumb reaches them.

## The look: direction A, the four jobs

Printed on the page (`packages/ui/DESIGN-A.md`). Each colour does its one job and nothing else:

- **Sky is the conversation.** The live status words (_Listening_, _Thinking_, _Speaking_) are sky
  text, and work in motion is the sky _Working_ pill. "Call again" is sky: it starts a conversation,
  the same job as Send.
- **Ink is words and consent.** The transcript is ink on paper, who said it in the mono label above
  each line. _Connecting_ and _Muted_ are muted ink: nothing is happening in the conversation. Work
  that finished is the ink _Done_ pill. "Back to the chat" is the ink button.
- **Flame is "cannot be undone" and "it broke".** _Hang up_ is the solid flame button. That is a
  deliberate step outside the kit's note that solid danger lives in confirm dialogs: hanging up ends
  the conversation for good, it has no confirm (a phone does not ask), and it must be found without
  looking. Work that failed is the flame _Didn't work_ pill. The states where the call stopped carry
  a crossed-out phone and plain words, not a flame block: nothing the owner did was wrong.
- **Lime is unused here.** Lime means "your turn"; in a call, waiting on the owner is the agent
  listening, which is the conversation (sky). Approvals asked during a call come with the hand-off
  step and will be lime there.

Only the agent's cards are framed (`Card`, outlined: an object put on screen). Everything else is
printed. Both themes use the same tokens; nothing here has its own colour.

## The cards

`show_page` (Markdown, through the kit's `Markdown`: nothing the agent sends becomes HTML) and
`show_sources` (up to 6 http/https links with the site's name over each) open a card in front.
More than one: tabs over them, each closable, and _Close all_. `close_card` from the agent closes
the one in front or all of them. Long cards scroll inside themselves.

## When it stops

Each in plain words, each with _Back to the chat_, and _Call again_ where calling again can work:

- refused at the start (calls off, the agent only takes work from agents, paused, the space has its
  calls going): the server's own words;
- the microphone blocked: how to allow it;
- the token or the connection failed at the start, or the connection dropped: try again;
- calls switched off while talking: where to switch them back on (no _Call again_);
- the agent, or Polvo, ended it.

What was said stays under the message, to read.

## Leaving

Hang up, the back arrow, leaving the route any other way, or closing the tab: all end the call on
the server (closing the tab sends a `keepalive` request, since `sendBeacon` cannot carry the space
header). Escape does nothing here: a stray key must not end a call. The server's reaper ends any
call no page follows anyway.

## Motion and keyboard

Under "reduce motion" the character holds still poses for each state, the mouth does not follow the
voice, and the status word says everything. Mute (`aria-pressed`) and Hang up are ordinary buttons
in the tab order with their names; the transcript is a focusable `log` region that announces new
lines politely. It sticks to the newest line unless the owner scrolled up to read.

## Layouts considered

1. **A full-screen dark "phone" with the agent centred and the transcript hidden.** Rejected: a
   second theme for one screen, and the transcript is what tells the owner it heard them right.
2. **The call inside the chat, a strip over the composer.** Rejected for now: the character is the
   point of a call, and a strip makes it a 40 px avatar; the chat would also need to hold two live
   streams at once.
3. **Its own screen in the app's frame, the agent large over the transcript.** Chosen: one column,
   the same bar and back arrow as every screen, works the same on a phone and a desktop.
