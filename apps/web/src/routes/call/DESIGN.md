# Calls: `/call/:agentId`

## Who is here and why

The owner, mid-chat, who would rather talk than type: hands busy, walking, or thinking out loud.
They pressed the phone in the chat's header. They want to hear the agent, see that it heard them,
and see what it puts on screen. They may wander off to another chat or Settings mid-call and keep
talking. Then they hang up and are back in the chat, where the call's card holds its summary and
transcript.

**One primary action: Hang up.** The two mute switches (the owner's microphone, the agent's voice)
are the only other controls. Nothing else on the screen asks for a decision.

## What they see first

Top to bottom: the agent, large (its own character style, the look it wears everywhere, alive:
idle, listening, thinking, talking with its mouth moving to its voice); the status word under it
(_Connecting_, _Listening_, _Thinking_, _Speaking_, _Muted_); the notes: the agents at work in the
background, one flat row each (the agent itself for each hand-off, and whoever that work was handed
on to), and any approval that work waits on; the transcript; the
two mute switches and hang-up in the bar at the bottom, where a thumb reaches them.

## Layout

While the call is on, the screen fits the window: the page itself never scrolls, and each part that
can grow scrolls inside itself (`call.css`). The layout answers to the call area's own size (a
container query), not the window's, since the shell's side list takes part of the window.

- **The controls never move.** Mute, the agent's voice and Hang up are the screen's footer
  (`Screen`'s `footer`), pinned under everything, whatever opens above them.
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
  the card on screen gives way first, down to a floor (its title row; lower on a screen under 44rem
  tall), and the transcript keeps at least about 100 px. The approval is compact: its title, its
  summary (the body keeps 4.5rem) and the three buttons always show whole; the facts (To, Subject)
  and "Waits for you until" wait behind a _Details_ button (`aria-expanded`, `aria-controls` the
  facts), closed until pressed, and opening it may push the transcript. A fact the summary does
  not carry (a tool's Input, a command cut short in the summary, the Why: a `details` value that is
  not in the `summary`) is never kept behind it: Details starts open for that approval. Each
  approval has its own state. When the body is held to a height and has more below (a long summary,
  open facts), its bottom edge shows a shadow that goes away at the end of the scroll. The notes are never capped: only what sits
  behind the approval (the work at hand, the list of the other approvals) is, and scrolls inside
  itself; under 44rem tall the work at hand waits too. On a phone on its side (under 32rem tall)
  the card in front, the agent and its status word, the work at hand, the list of the others and
  the transcript step aside: the approval, its summary, Details (still there, open when the summary
  lacks a fact) and its buttons get the height. The approval keeps its title, two lines of its summary
  (3.5rem) and its buttons whole; the notes scroll for the rest (Details, "N more need your OK"), and
  open facts are reached by scrolling inside the card. On a wide call area with a card open (desktop, unchanged: no
  _Details_ button), the approval sits under the card in the main column and the side column keeps
  the agent and the whole height of the transcript. Several waiting: the oldest is shown
  whole, the others one line each under "2 more need your OK"; pressing one shows it whole instead.
- A change of the agent's size redraws it (`resize`, through a `ResizeObserver`). The size eases
  between layouts, except under "reduce motion", where it jumps.
- Once the call is over (the states below) it is an ordinary page again, with no bar at the bottom.

## The look: direction A, the four jobs

Printed on the page (`packages/ui/DESIGN-A.md`). Each colour does its one job and nothing else:

- **Sky is the conversation.** The live status words (_Listening_, _Thinking_, _Speaking_) are sky
  text, and work in motion is a row's sky working dots. "Call again" is sky: it starts a conversation,
  the same job as Send.
- **Ink is words and consent.** The transcript is ink on paper, who said it in the mono label above
  each line. _Connecting_ and _Muted_ are muted ink: nothing is happening in the conversation. Work
  that finished is a row's ink check. "Back to the chat" is the ink button.
- **Flame is "cannot be undone" and "it broke".** _Hang up_ is the solid flame button. That is a
  deliberate step outside the kit's note that solid danger lives in confirm dialogs: hanging up ends
  the conversation for good, it has no confirm (a phone does not ask), and it must be found without
  looking. Work that failed is a row's flame words and cross. The states where the call stopped carry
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
the owner's screen and says so once; it has no way to approve anything itself. An approval asked by
a run the hand-off started in turn (another agent it handed the work on to) shows the same way: the
event carries that agent's name (`agent`), the talker says who asks, and the card's _Always allow_
names that agent, since the rule would be its own. Once answered, run
out or cancelled, the card stays as a printed record of how it ended. While one waits it is never
cut: see "Layout" for how the screen makes room, and how several waiting at once are shown.

## Handed on

The notes list the agents at work on the call as one flat list (`call-rows`), every row the chat's
helper row (`HelperRow`) at the transcript's left edge: no strip, no nesting, no indent (the chat
sets its rows in under the answer; the call does not). Each hand-off is a row for the agent on the
call: its line is its run's last action (`useHelperRun`, in the words the chat uses for a step), else the hand-off's
title; done, the title; failed, "Couldn't finish."; stopped (the agent's `stop_work`, or its Stop
in the app), "Stopped before it finished.", in the quiet tone, and no nudge to the agent. It is a
still row, with no caret: the call's
task does not carry the session its run is in, so there is no run to open and no **Open**.

A row takes the column's width up to 28rem, 92% of it on a phone (767 px and under), never shrunk
to its words; the name keeps its width and the line takes the rest. (A hand-off's run no longer
hands work on to other agents: the `delegate` tool was removed, #666, and with it the rows of the
agents it asked.)

A finished hand-off's row stays in the notes for `HAND_OFF_SEEN_MS` (one minute, `useHandOffs.ts`)
of being seen: the call screen is the page in front and the tab is visible. Time away does not
count, so a row that finished while the owner was elsewhere still shows for a full minute once they
are back. None of this reaches the talker, ElevenLabs or the call's transcript in the chat.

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

## The agent's voice

The second switch in the footer, _Mute <agent>'s voice_ (a speaker, `aria-pressed`), silences the
agent in this page only: the voice's output volume goes to 0. The call goes on: the owner can still
speak, turns still happen, the status word still says _Speaking_, and the agent's words keep
arriving in the transcript, now the captions. While it is silenced the transcript goes back to the
newest line and the agent's latest line is set a size up and heavier (same ink). The mouth keeps
moving while it speaks: from the voice's level when the browser still reports it, else to a
voice-like beat. The choice lasts for the call, not across calls. Mute (the microphone) and the
voice are named apart: _Mute your microphone_, _Mute <agent>'s voice_.

## Leaving, and the call going on elsewhere

The call belongs to the app's frame, not to this screen (`layout/LiveCall.tsx`, mounted by the
shell). The back arrow, a link, a chat, a tab or Settings: the call goes on (voice, microphone,
transcript, cards, work and approvals keep coming in), and coming back to `/call/<agent>` shows it
as it was. One call at a time in a tab: opening the call screen for another agent while one is
going says _You are already on a call_ with _Go to the call_; once that call is over the owner
places the new one (_Call_), it never starts on its own. A call starts only from a press on the
chat's Call button (navigation state `START_CALL`, taken off the history entry once read): reaching
`/call/<agent>` with no call going by its address, Back or forward, or a reload shows _No call
going_ with _Call_, and the microphone stays closed.

Away from this screen the **call bar** shows the call (`layout/CallBar.tsx`): the agent's small
avatar, "On a call with <agent>", the status word (the same words as here) and the time on the
call; the words lead back here. Its controls are the same as the footer's: the microphone, the
agent's voice, and Hang up (flame, outline at that size). When something waits back here it says
so in plain words: _Needs your OK_ (lime) while an approval waits, _New on the call screen_ (sky
words) for a card put on screen since the owner last looked; both announced politely. An approval
is answered here, never in the bar. On a wide window the bar is at the top of the chat list, under
its title bar; on a phone, where the list is not shown, it is the top row of the window, above the
screen's own bar, and takes the status bar's room so that bar does not (a tablet screen that took
the whole width does the same).

What ends it:

- Hang up, here or in the bar. From the bar the owner stays where they are; the chat gets its card
  either way (the chat is read again once Polvo has the hang-up).
- The agent ending it (`end_call`, after you said goodbye): the server sends `ending`; the page
  lets the goodbye be spoken (it hangs up when the agent goes back to listening, when no goodbye
  starts within 2.5 s, or at 8 s at the latest) and then does exactly what Hang up does, once. The
  screen shows nothing new meanwhile.
- The call stopping on its own (dropped, calls switched off): here, the
  screen says how (see "When it stops"); anywhere else a toast says it in the same words with
  _Open the chat_.
- Switching space or signing out: the call is hung up first, while the hang-up still carries its
  space and the session.
- Closing or reloading the tab: hung up with a `keepalive` request (`sendBeacon` cannot carry the
  space header). A call is not resumed after a reload.

The voice is left (the microphone let go) on every one of these. Escape does nothing here: a stray
key must not end a call. The server's reaper ends any call no page follows anyway.

While a call is going the chat composer's microphone waits (`aria-disabled`) and says why when
pressed: two recorders on one microphone would hear each other.

## What the agent knows of the screen

While the call is connected the app tells its agent what the owner sees (`layout/ScreenReport.tsx`,
mounted by the shell beside the call, `PUT /api/calls/:id/screen`): whether this screen is in
front, the area of the app they are in (`areaOf` in `layout/places.ts`) and the name the chrome
shows for it, the cards here in order and the one in front. A chat is named as its tab names it
("Chat with Mila", with the chat's own title after a dot when it is not the main one); any other
screen by the name at its top ("Settings", an agent's name, a published page's title), or its
area's plain name when it shows none. Never a page's contents or an address.

It goes once when the call connects, then on a change: a card shown or closed, another card in
front, the owner moving to another page or back. A change waits 400 ms for the next one, two
reports are at least 2.5 s apart (24 a minute at most, under the server's 30), the latest state
wins, and a state equal to the last one sent is not sent again; nothing goes on a timer. Cards are
cut to the 12 newest, titles to 120 characters and the page's name to 80. A 404 (the call is over)
stops it; a 429 waits the server's `retry-after`; a lost request is sent again once, 5 s later.
None of it shows: no toast, and the call is never held up by it.

## Motion and keyboard

Under "reduce motion" the character holds still poses for each state, the mouth does not follow the
voice, the layout's size changes jump instead of easing, and the status word says everything. The
two mute switches (`aria-pressed`) and Hang up are ordinary buttons in the tab order with their
names, here and in the call bar; pressed, a mute switch has a fill of its own, and its hover and
press fills are a step past it, so a hovered pressed one still reads as pressed; the transcript is a focusable `log` region that announces new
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
