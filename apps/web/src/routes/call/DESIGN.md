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
(_Connecting_, _Listening_, _Thinking_, _Speaking_, _Muted_); the notes: the work it took on in the
background, one line each with its state, and any approval that work waits on; the transcript; mute
and hang-up in the bar at the bottom, where a thumb reaches them.

## Layout

While the call is on, the screen fits the window: the page itself never scrolls, and each part that
can grow scrolls inside itself (`call.css`). The layout answers to the call area's own size (a
container query), not the window's, since the shell's side list takes part of the window.

- **The controls never move.** Mute and Hang up are the screen's footer (`Screen`'s `footer`),
  pinned under everything, whatever opens above them.
- **Nothing on screen.** The agent large and centred (up to 280 px, smaller on a short window) with
  its status word; the notes under it; the transcript takes the rest, never less than about three
  lines, and sticks to the newest line. Its divider and the space under it do not scroll: a line
  half scrolled out is cut a space below the divider, not against it (flat: no fade).
- **A card open, call area 56rem (about 900 px) or wider.** The card takes the main room on the
  left; a side column on the right holds a small agent (up to 128 px), its status, the notes and
  the transcript.
- **A card open, narrower (a phone, 360 px).** The agent shrinks to a 48 px header row with the
  status word beside it; the card, the notes and the transcript stack under it, each scrolling
  inside itself.
- The notes (tasks and approval cards) live with the transcript, never between the agent and the
  card, and scroll inside themselves past a share of the height so the transcript keeps its lines.
- **An approval waiting.** It is the one thing on the screen that asks for a decision, so it is
  shown whole, buttons included: the notes lose their share and grow to fit it, and the transcript
  gives way down to its three lines. The agent steps back (up to 128 px; on a short call area,
  under 40rem, the 48 px header row with the status word beside it). If the card and three lines
  still do not fit, the card's details (what it will do, the "To" and "Subject" rows) scroll inside
  the card, while its heading and its buttons stay in view. With a card open on a narrow call area,
  the card on screen gives way first, down to its title row. Several waiting: the oldest is shown
  whole, the others one line each under "2 more need your OK"; pressing one shows it whole instead.
- A change of the agent's size redraws it (`resize`, through a `ResizeObserver`). The size eases
  between layouts, except under "reduce motion", where it jumps.
- Once the call is over (the states below) it is an ordinary page again, with no bar at the bottom.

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
- **Lime waits on the owner.** An approval that work handed off from the call asks for is the app's
  own approval card, _Needs your OK_ (lime, the same card as in the chat). The agent listening is
  not lime: that is the conversation (sky).

Only the agent's cards (`Card`, outlined: an object put on screen) and the approval's consent card
are framed. Everything else is printed. Both themes use the same tokens; nothing here has its own
colour.

## Approvals

Work handed off from the call can ask for the owner's OK. The page hears it (`approval` event) and
shows the app's approval card (`components/ApprovalCard.tsx`, shared with the chat, not a copy) in
the notes: the exact words of what will happen, _Allow_, _Not now_ and, for a tool, _Always allow_,
answered through the approval routes. No character on it. The agent is told that something waits on
the owner's screen and says so once; it has no way to approve anything itself. Once answered, run
out or cancelled, the card stays as a printed record of how it ended. While one waits it is never
cut: see "Layout" for how the screen makes room, and how several waiting at once are shown.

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
voice, the layout's size changes jump instead of easing, and the status word says everything. Mute
(`aria-pressed`) and Hang up are ordinary buttons in the tab order with their names; pressed, Mute
has a fill of its own, and its hover and press fills are a step past it, so a hovered pressed Mute
still reads as pressed; the transcript is a focusable `log` region that announces new
lines politely. It sticks to the newest line unless the owner scrolled up to read.

## Layouts considered

1. **A full-screen dark "phone" with the agent centred and the transcript hidden.** Rejected: a
   second theme for one screen, and the transcript is what tells the owner it heard them right.
2. **The call inside the chat, a strip over the composer.** Rejected for now: the character is the
   point of a call, and a strip makes it a 40 px avatar; the chat would also need to hold two live
   streams at once.
3. **Its own screen in the app's frame, the agent large over the transcript.** Chosen: the same bar
   and back arrow as every screen. At first one scrolling column; it left the transcript below the
   fold once a card opened, so the screen now fits the window and the agent steps aside for a card
   (see "Layout").
