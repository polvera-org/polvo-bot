# Chat: home, thread, handed-off work

## Who is here and why

The owner, talking to one of their agents. They came to ask for something, see that it is being
done, answer when the agent needs an OK, and decide what to do with the result. Most of them have
never seen a tool call. They see what the agent did as plain lines in its turn ("Running the
tests", "Writing Home.tsx"); the command, the diff and the tool's own name are one tap away.

**The one primary action:** send a message. On every thread the message box is the largest,
lowest, always-reachable thing. When the agent is waiting for an answer, the primary action moves
to the card that asks (Approve), and the box stays usable.

## The look: direction A

The rules are in `packages/ui/DESIGN-A.md`. What they mean here:

- **Printed first.** What an agent says and shows is printed on the paper, beside its face. No
  bubble around the agent's words, no box around a hand-off, a failure, a link or a run report.
- **Two things earn a box.** What the owner wrote (a sunken bubble on the right, tail at the
  corner nearest them) and what waits on a yes or a no (the kit's consent card: an ink edge).
- **No card inside a card.** Facts are hairline rows with a small mono label, not a filled panel.
- **Four colours, one job each.** Ink is consent (Approve, Keep, Publish). Sky is conversation and
  work in motion (Send, Run now, Try again, Resume, "Working", links). Lime is your turn (the
  "Needs your OK" pill, the top bar's status, the row of the call it stopped at). Flame is
  "it broke" ("Couldn't finish" in flame words with a cross, Stop). No lime on screen means
  nothing waits on you. Every status is the kit's `StatusPill`, the same in every screen.
- **Never colour alone.** Every status is words with a small glyph; links are underlined.

## Status through expressions

The agent's face is the status, and one mapping feeds every place it shows:

| Face | When | Where the data comes from |
| --- | --- | --- |
| thinking | your message landed, the run has not started | the live run is queued |
| working | a run is going | live run, else the thread's state |
| talking | it is writing its answer to you | the live run's last part is unfinished text |
| needs-you | it stopped at a question | a pending approval, else `waiting_approval` |
| done | it just finished while you watched (phone header), or left something unread (lists, tabs) | run ended; `unreadCount` |
| failed | the last task could not finish | the thread's `error` state |
| sleeping | the owner paused it | agent status |
| idle | nothing to report | everything else |

- **The chat's tab and the top bar:** the face (`faceOfThread`) on the tab with its mark, and at
  the end of the bar the status in words (`statusTone`, the kit's `StatusPill`): sky "Working",
  lime "Needs your OK", flame "Couldn't finish", plain words for Paused, Reconnecting and Deleted,
  nothing while idle. On a phone the header keeps the live face (`faceOf`) and says the same in
  its sub-line.
- **Beside a turn:** the face at the top of the turn, staying in view through a long answer.
- **Chat list, Home, jump sheet:** `faceOfThread` in `layout/status.ts`, so they never disagree.
- **Who needs me:** a lime pill at the top of the chat list names the chat that waits on a yes or
  a no ("Lesson Writer needs you", or "2 chats need you") and opens it. It does not count the
  chat on screen. Home says the same in one lime line. The dock badge and the back arrow's count
  are unchanged.
- **Not on consent surfaces.** The approval card and every confirm sheet carry no character. The face stays
  beside the turn; the card is plain so the owner reads the question, not the mascot.
- The owner's pick of how an agent looks comes from its saved seed. Nothing here forces a look on
  an agent.

## The open chats: tabs in the top bar

The full design, with every transition, is `docs/plans/chat-shell.design.md`. What it means here:

- **One bar at the top of the stage, owned by the shell** (`layout/TopBar.tsx`), in the rail's
  sunken tone and at the chat list's bar's height, so the top of the window is one band. It holds
  the open chats as window tabs (the kit's `WindowTabs`), then `+` and `⌄`, and at the far right
  the controls of the chat on screen.
- **A tab is a chat**, any agent's: main chats, other chats, children's chats and routine threads
  alike. One tab per chat, in the order they were opened, at most 12 (the 13th closes the one
  looked at longest ago, never the one on screen). The selected tab is paper with no line under
  it, joined to the conversation.
- **Label:** the agent's face (20px) and name; another chat adds its title, dim, after " · "; a
  routine shows its bolt and its title. **Marks** at the end, one shape each, from `faceOfThread`:
  sky dots while it works, a lime disc with a raised hand when it needs you, a flame cross when it
  failed, the unread count (not on the selected tab). Hover or keyboard focus swaps the mark for
  the close cross. The tab's accessible name says it all in words.
- **Going to a chat opens or focuses its tab** and never replaces the one you were on: a sidebar
  row, a link, a notification, Back and a reload all do the same. Switching pushes a history
  entry; closing replaces it, so Back does not bring a closed tab straight back.
- **Closing only takes the tab off the strip**; it never archives, stops or deletes. Closing the
  selected tab goes to the tab on its right, else its left, else home. An archived chat keeps its
  tab while it is on screen and loses it once you leave; a deleted one loses it at once.
- **`+`** is a menu of the agents you can talk to (the selected tab's first) and starts a chat in a
  new tab. **`⌄`** lists the open chats with their state in words, "Close this tab", "Close the
  other tabs", "Close all tabs", and the agent's "All chats" page.
- **Per browser, per space:** the set and its order are kept in `localStorage`
  (`polvo.tabs.v1.<spaceId>`, `layout/tabs.ts`), shared by the browser's windows. The tab on
  screen is the URL. A chat's scroll place is kept for the visit (`scrollMemory.ts`), unless
  something new arrived.
- **Keys:** the strip is one tab stop; arrows move, Enter opens, Delete closes. Alt+. and Alt+,
  go to the next and previous tab (from a screen that is not a chat, to the chat looked at last);
  Alt+W closes the selected one. Untested on real browsers and non-US layouts.
- **Other screens** (Review, Settings, …) keep the bar with no tab selected, and their own bar
  under it.
- **Phone:** no strip. The chat keeps one header row: back, the face, the agent's name, a sub-line
  (the chat's title and its status, never the description), "Open chats" with the count, and "…".

**The sidebar is slimmer for it.** An agent is one row that opens its main chat. No caret, no
folded list of other chats, no "New chat" or "All chats" under it. A small count on the row ("3
chats", hidden when there are none) says how many other chats it has that are not archived. The
row stays lit on any of the agent's chats, not only the main one. The row still shows when one of
them works or needs you ("Working in Cover ideas…", lime "Needs your OK in …"), so nothing busy
hides in a tab you are not looking at.

## What they see first

- **Thread:** the newest messages, already at the bottom, right under the top bar: the agent's
  face on its tab and what it is doing at the bar's end ("Working"). Where it works is said once,
  in the line under the message box. No spinner in the middle: a skeleton, then the conversation.
- **A short or just-cleared thread:** as tall as its messages, from the top: no empty band above
  the first row, and it scrolls only as far as what it holds. After `/clear`, "Earlier messages
  hidden" is at the top with the hello under it, and nothing before the clear is loaded. A thread
  cleared on another device opens at its end.
- **A thread never used:** the agent, looking pleased, says hello in one line and offers two or
  three first messages made from its job, its skills and where it works. A tap puts one in the box.
- **Home** (wide screens only; on a phone the chat list is home): the space's name, one line, and
  the team standing by, the ones that need the owner first. No stats, no feed.
- **Handed-off work:** what the helper did, read-only, and one button back to the agent that asked.

## How work is shown

Each tool call is a row of the turn, printed in order with the agent's words, never under a
dropdown (`ToolCalls.tsx`; the order and the folding in `toolRows.ts`; the row is the kit's
`ToolRow`). A row is the kind's icon (terminal, edit, read, search, web, skill, app tool, other;
planning has its own), plain words on one line (`steps.ts`), and one quiet fact on the right: how
long it took, or `+4 −3` for an edit. The kind comes from the server; a run stored before kinds is
worded by its tool's name, as it always was.

- **States.** Running: sky words, moving dots and the time so far ("0:42"), ticking. Failed: flame
  words, a "Didn't work" pill, and the first line of what went wrong under it, without a tap.
  Stopped at a question for the owner: ink words and the lime "Needs your OK" pill, on the call
  that asked. A call left open when its run ended says "Stopped".
- **Details open on a tap**, on a finished turn as on a running one. Nothing closes by itself.
  - A terminal call: the real command, laid out one statement per line (`command.ts`: cut after a
    top-level `;`, `&&` or `||`, with `do … done` and `then … fi` set in; a command it cannot be
    sure of is shown as it is). Copy gives the command exactly as it ran. Then the last 4 KB of its
    output, opened at its end ("Output · last 4 KB" and "… earlier output not shown" when earlier
    output was cut). Then one line of facts: Done or Didn't work, how long, where it worked,
    "Allowed without asking" when the host allowed it, and the tool's own name. "Exit N" takes the
    place of Done or Didn't work only when a transport reports an exit code; none does yet.
  - An edit: one diff box per file, with its path and its counts. No line numbers: an edit's lines
    are numbered within its fragment, not the file. A file whose text is not kept says why
    ("Contents not shown: a sensitive file", "… a binary file", "… too large to show").
  - Anything else: what it was about (the file, what it looked for, the page, the skill), else
    what it was asked, as it was asked; a longer result under "Came back"; the same line of facts.
- **Pictures the agent read** are shown, open at first, never folded. One alone: "Looked at
  home.png", the picture (a tap opens it full size), and under it its name, its time and the
  tool's name. Several in a row: "Looked at 5 pictures" and a grid of thumbnails, each named. A
  picture is named by its file name; a path relative to the run's folder ("shots/home.png") is
  shown as given in the facts. Never the absolute path, whose folders are the server's own
  (`pictureLabel` in `toolRows.ts`, #376); it is the name's hover text.
- **Folding.** Four or more finished calls in a row, with nothing said or shown between them, fold
  into one line: "Read 5 files, searched twice, ran 2 commands" with "10 steps · 21s" on the right
  (on a phone, the count alone). It opens to the same rows. While the agent works, the newest three
  calls of the list it is adding to stay rows, and the finished ones before them fold above. A
  failure, a question for the owner and a running call never fold. The order never changes.
- **Allowed without asking.** A request the host allowed on its own, that names its call, is said
  on that call's row, in its facts: no second row. One that names no call (a stored run, or a
  harness that does not say) is matched to a call by its text. Only a request that matches no
  call is a row of its own.
- **The foot of the turn.** No line while the agent works: its running row says what it is doing.
  A run still waiting for a slot has no row yet, so the foot says its place ("Queued, 2 ahead",
  "Getting ready…"). When the run ends, the receipt: "✓ Worked 11s · 00:56" ("Stopped after …" or
  "Ended by a restart after …" for a run that was cancelled; the check only when it succeeded). It
  opens what the run took (how long, how many rounds, what it cost) and where its network went. The
  "About this run" mark stays last on the line. For a screen reader, a running run keeps one
  unseen live line (polite) at its foot with what it does now ("Thinking…", "Needs your OK",
  "Waiting for" its helper, its place in the queue), read once per change, never with
  a running time. The visible queue line is hidden from it, so the place is not read twice.
- **A helper's run**, opened from its hand-off line, has the same rows.

The message box's last button is Stop for as long as anything runs and the box is empty.

**Sending while the agent works:** allowed. The message shows with a dashed edge as "Waiting its
turn" with Remove, and starts when the current run ends. Nothing is refused, nothing interrupts.

## What an agent shows

| Thing | How it is drawn |
| --- | --- |
| Approval, waiting | Consent card. Lime "Needs your OK" pill, the action as the title, facts as hairline rows, Approve in ink |
| Approval, answered | Printed note with a left rule and a check or a cross |
| Files a turn changed | A plain record: "Changed 3 files" and the files in plain words. No buttons, no question. A child's newest one also says where its work went (merged into its lead, or proposed there) with a link |
| The folder's state | The status line under the message box (below). Never a card |
| Page built | Outlined card with a flush preview band; "Live", "Waiting for your OK" or "Draft 3" as status words. It becomes the consent card while a publish waits |
| Handed-off work | One plain line, set in from the answer, closed by default: the helper's face (working, done, failed), its name and one line of status (its last action while it works, how it ended after). The caret opens its whole run under it, read-only, with "Open" to its own screen. No box, no strip |
| A link, an automation's run | Sky underlined words |
| Stopped at the spending limit | Consent card when the owner can act, else a printed note |
| Not signed in | Printed note with a lime rule; Try again in sky |
| Failure | Printed note with a flame rule and flame status words; Try again in sky |
| A routine's run | An entry in a log: mono stamp, status words, what it said, ruled by a hairline |

Money is mentioned only when it stopped something.

## Dividers

"New conversation", "Context tidied up", "Moved to another folder" and "Earlier messages hidden",
and the hand-over after a switch from the setup panel: "Ori continues on Codex · Auto, from a
summary" or "Ori continues in docs-site, from a summary" (both when both changed). The server
marks the hand-over and names only what moved; a note with nothing moved (a new target that kept
the work on the old branch) reads "New conversation". Each is a hairline with a small mono label in the middle; a tap opens one sentence that says what
the agent still remembers.

## Under "more", and why

Nothing on this screen is labelled Advanced; the less common things are one tap away instead.

- **"+" in the composer:** attach a picture, and every slash command with its plain name. Slash is
  a shortcut for people who type; nobody has to know it exists.
- **"…" at the end of the top bar** (in the header on a phone): New chat, All chats, Rename,
  Archive, Clear this chat, Compact, the agent's profile. These change the conversation, not the
  message. What it thinks with and where it works are not here: the setup is reached from the
  status line under the message box (and `/model`).
- **A tool call's row:** plain words first; the command, the diff, the output and the tool's own
  name only once it is opened. A folded line opens to its rows, and each of those opens again.

## States

| State | What shows |
| --- | --- |
| First use | Hello, suggested first messages, the box focused on wide screens |
| Loading | A skeleton; older pages load upward under "Show earlier messages" without moving what is read |
| Error | A banner that says what happened and offers Try again; a lost live connection, or newest messages that could not be read, say the chat may be behind, keep what is on screen and offer Reload |
| Normal | Your bubbles on the right, the agent's words printed beside its face with its tool calls as rows between them, day labels, a receipt at the foot of each turn |
| A lot | Read in pages of 40, newest first; long messages fold with "Show all"; "Jump to latest" once scrolled away, "New messages" when something arrived |
| Running | The running call's row in sky with its time so far, streamed answer, Stop; new messages wait their turn |
| Waiting for the owner | Consent card in the turn, lime in the top bar, on the tab and on the row of the call that asked; an approval the owner started (a pull request) waits at the end of the conversation; a pull request an agent proposed waits in the Changes sheet, and the status line says so |
| Paused | A printed line above the box says so, with Resume; the face sleeps |
| Automation thread | Run entries, no message box: "Run now" (sky) and "Open the automation" |
| Phone, 360 px | Bubbles up to the full width less a gutter; the Send button sends, Enter makes a line; targets 44 px |
| Wide desktop | The conversation keeps a readable column in the stage; Enter sends, Shift+Enter makes a line |

`/clear` always asks, because it hides messages, and asks about uncommitted files when there are
some (keep them, discard them, or cancel). Drafts are kept per thread on this device.

## Turns this screen did not start

Most turns in a chat are not started from it: a child's report wakes its lead, a routine posts,
a message comes from another tab or a channel, a queued message starts later (#474). The open
chat learns of them from the chat list, which the app reads every few seconds anyway
(`useKeepThreadsFresh`), not from a socket of its own.

- **The signal.** The list's row for this chat (`useListedThread`) carries its state, its last
  message and its activity time. When those differ from what the open chat's newest page says,
  and the list's are not older, the page is read again, once per change (`useThreadHistory`). A
  chat the list does not carry is read on its own as often.
- **Attaching.** The page read again has the run in flight (`activeRun`): the live view attaches
  and streams it from its first event (`useLiveRun`), so a run started elsewhere looks the same
  as one sent from here. A run that started and ended between two readings is folded in with its
  answer.
- **Letting the live turn go.** When the stream ends the page is read again, and the live turn
  stays until a page read after the end has the run finished (or no longer holds it). A turn
  never goes back to an older state than the stream had reached ("Getting ready…" after the
  answer was on screen).
- **When the server lags at the end.** If the page read after the end still has the run going
  (the server has not written its end yet), the page is read once more 1.5 s later
  (`RE_READ_AFTER_END_MS`), so the turn folds in even when the chat list does not move. Once per
  run, not a poll: if that read lags too, the next move of the chat list catches it up.
- **When it cannot catch up.** A page that fails after one was read keeps the chat on screen with
  a banner: "Couldn't load the newest messages. What you see may be behind.", with Reload. The
  page is asked for again at each reading of the list, and the banner goes once one comes.

## The message box

One edged field (`Composer.tsx`, the styles in `chat.css`), one form at every size: a rounded
rectangle (the `xl` radius, never a pill). The words take the whole width of the field; under them
a row with "+" on the left, and the microphone and one last button (Send, or Stop) on the right.
Pictures and the open slash list sit above the words. Nothing switches: the same elements are
mounted whatever the box holds, so focus, the caret and a half-typed character stay.

- **Height.** The box grows with the words up to 40% of the window's height, then scrolls by
  wheel, touch and keys. No scrollbar is drawn, at any height.
- **Controls.** "+", the microphone and the last button are the kit's `IconButton` at one size
  (44px). "+" and the microphone are ghosts.
- **Send and Stop are one button.** With no run going it is Send, in sky, dimmed while there is
  nothing to send. With a run going and the box empty (no words but blank space, no pictures) it
  is Stop: the kit's danger button, a flame circle outline of Send's size with the stop glyph,
  filled with the subtle flame under the pointer. With a run going and something to send it is
  Send, and the message waits its turn. It is one element whose name and look change once, when
  the box fills or empties, so focus stays in the box and nothing is announced per key. To stop
  with words in the box: the `/stop` command, or Stop in the "+" menu. There is no key for it.
  For 600 ms after a send the button ignores being pressed as Stop (`STOP_GUARD_MS`), so a double
  press on Send sends once and stops nothing; it looks like Stop throughout, and `/stop` and the
  "+" menu do not wait.
- **The microphone** is dictation: speak, and the words land in the box as if typed. It never
  sends: the owner still presses Send. Pressed, it asks the browser for the microphone and records
  (`MediaRecorder`; WebM/Opus where the browser has it, else Ogg or MP4, at 64 kbit/s). While it
  records it is the kit's sky button with the filled glyph and `aria-pressed`, and one line under
  the field says "Listening", the time so far (`m:ss`, in mono) and two buttons: "Add to message"
  and "Cancel". Sky because recording is work in motion, as Send is; not flame (nothing failed, and
  Cancel takes it back) and not lime (nothing waits on a decision). The dot before "Listening"
  pulses, and stops under "reduce motion". Pressing the microphone again is "Add to message": the
  recording is sent once (`POST /api/dictation`) and the microphone shows the kit's spinner while
  the box's placeholder says "Writing out what you said. You can keep typing." The box stays
  editable. The words
  go where the caret is (over a selection), with a space on each side where the text there has
  none; the caret goes after them, focus returns to the box, and the draft is saved as for typed
  words. "Cancel" drops the recording, uploads nothing and gives the microphone back. A recording
  stops by itself at five minutes (`MAX_DICTATION_MS`). Leaving the chat, or switching to another
  chat or tab, drops one in progress and lets the microphone go; words still being written out
  land nowhere. While a voice call is going the microphone waits (`aria-disabled`) and, pressed,
  says "Your call is using the microphone. Voice input works again once you hang up."; a recording
  already going when a call starts is dropped the same way.
  Whether it can work is read when the chat opens (`GET /api/dictation`). With the Voice calls
  plugin off or without its ElevenLabs key, pressing it asks for no microphone and shows a toast
  ("Voice input needs the Voice calls plugin." or "... an ElevenLabs API key.") with "Open
  settings", which goes to `/plugins/elevenlabs`. The same toast comes when the upload finds it
  off, and the chat asks again. A refused or missing microphone, a failed upload and a recording
  with no words ("Nothing was heard. ...") are toasts in plain words; the box keeps what it had.
- **Right after a call from this chat is hung up**, Polvo is still writing it up (the summary, then
  the card). A message sent then is held, shown under the field with "Writing up the call…", and
  goes once the hang-up is answered or after 25 s (`WRITE_UP_WAIT_MS`), so the agent reads the call
  with it. The draft is already cleared, so the held message lives only in memory: closing or
  reloading the tab meanwhile brings up the browser's own leave prompt (`beforeunload`).
- **The box's short statuses are its placeholder**, in place of "Message Polvo", never a line
  under the field. One sentence at a time, the first that applies (`composerStatus.ts`): why
  sending is locked ("Compacting. Send when done."), what replaced `/new` ("New chat, or /clear to
  reset."), "Writing out what you said. You can keep typing.", then "Polvo is working. What you
  send now waits its turn." A new status is a new line in that function, not a new line under the
  field. The placeholder is one line cut with an ellipsis, so a status that tells the owner what
  to do has a short version that is read whole at phone width (about 30 characters, no agent
  name). All but the last are also read out (a visually hidden `role="status"`), since a
  placeholder that changes is not, and what is read out is the whole sentence ("Polvo is
  compacting the conversation. You can send again when it is done.", "Use New chat to start
  another conversation. /clear resets this one."). A placeholder is out of sight once the box
  holds words, so while sending is locked the Send button, which is off, carries the whole reason
  as its title.
- **Under the field** stand only the two things that are more than a sentence: the recording's
  line (it has buttons) and a held message (it shows the message's words). While a message is
  held the placeholder stays "Message Polvo", unless a recording is being written out (the
  microphone is free again once the call is over): then it says so, and aloud, as it would
  otherwise.
- **The slash list** opens on top inside the field, which takes the rounded rectangle while it is
  open. A long name in the placeholder is cut with an ellipsis.

## The status line

Every chat has one quiet line under the message box (`StatusLine.tsx`; the setup's words in
`setup.ts`, the changes' in `workState.ts`). It says the round's setup in the order you would say
it, then what the last message left: `Opus 4.5 · polvo-bot +2 · 2 folders behind`, then
`3 uncommitted files +12 −4`. Nothing about the setup or the folders stands in the top bar or above
the message box. It states and asks nothing. Nothing in the conversation asks whether to keep or
discard changes or suggests a pull request: the only card about a pull request is the approval
card, when an agent proposed one or the owner asked for one.

Left to right, each part only when it applies:

| Part | What it reads |
| --- | --- |
| Model | `Opus 4.5`; Auto reads with its program, `Codex · Auto`. The button's name and tooltip say the program too |
| Folders | `polvo-bot +2` after a folder icon: the start folder first, then how many more. `No folder` for a chat that only chats (`Opus 4.5 · No folder`). A long name is cut with an ellipsis |
| Behind | `2 folders behind`: how many of the chat's folders are behind their base. Nothing when none is |
| Uncommitted files | `3 uncommitted files +12 −4`, in ink and semibold; the two counts in the diff colours (below). `Uncommitted files` with no number when no finished turn is on screen; `Uncommitted files in docs` for another folder of the chat |
| A pull request on its way | `Pull request waits for your OK` (ink and semibold), `Pull request is being opened`, `Pull request could not be opened`, `Pull request waits on another one`. A lead whose helpers proposed some: `2 pull requests wait for your OK` |
| The open pull request | `Pull request #53 open` (or `draft`), a link to GitHub. One that was merged or closed is not said, and nothing is counted |

No branch, no base branch and no commit counts on the line: the panel's folder rows and the
Changes sheet say them. A child its lead merged reads `Merged into <lead chat>` after its setup.
On a phone the same parts stay on one line with shorter words (`2 behind`, `3 files +12 −4`); the
folders part gives way first.

- **The setup is one button, and opens one panel** (`SetupPanel.tsx`): the kit's `Popover`,
  anchored above the line, 440 px, on a wide screen; the kit's `Sheet` from the bottom on a phone.
  Two sections under the two questions the app asks: **Thinks with** (the programs as a
  `SegmentedControl`, then the models as chips, **Auto** first: the agent picks per task; another
  program lands on Auto) and **Works in** (every folder of the space as a row with a `Checkbox`;
  checked ones in bold). A checked git folder has one more line: its branch (`new branch` before
  the first message), `→` its base as a small pill that opens the folder's branches under the row
  (the 50 newest, with "Find a branch" above them for any other by the start of its name; opening
  it fetches the folder once, so a branch pushed since shows too), and how far behind it is with **Sync** (the same action as "Fetch and sync"), or "Up to date",
  or "Starts from the latest main". When the line is too narrow, that state wraps under it; a
  long branch name ends in an ellipsis and its tooltip gives it whole. A folder that is not git says "Not a git folder". With two or
  more ticked, the start folder says **Starts here**; the others offer a quiet "Start here".
  Nothing ticked is "No folder: just chat."
- **Changes are staged; Apply is one click.** The footer says "Applies from your next message."
  with Cancel and Apply; with nothing changed it is only Done. Ticking or unticking a folder and
  another base apply without a question. Sync acts at once.
- **The calm step, for the changes that hand over:** another program or another model (Auto to a
  model and back included: the server starts a new conversation for each), or another start
  folder (once something was said; from no folder to one, or from one to none, asks nothing).
  Apply turns the footer into "Ori will continue on Claude Code · Sonnet. We'll carry the conversation over as a summary,
  so some detail may not make it." with **Switch** (solid ink) and Cancel. The choices above dim
  and cannot be touched; Cancel or Escape goes back to them. No icon, no lime, no flame. Nothing
  starts a new conversation: the same chat continues, and the divider above says so. When changes
  are not settled the server asks, and the "First, the changes" dialog answers.
- **The changes open the Changes sheet** (one button). With nothing uncommitted and the changes
  kept or sent, it reads `Changes`. There the owner acts by hand: Discard…, Open a pull request…
  and Keep changes while files are uncommitted; Open a pull request… once they are kept; a link to
  the pull request once it is open. The same actions are the `/diff`, `/commit`, `/discard` and
  `/pr` commands behind the composer's plus button. Asking for a pull request closes the sheet and
  shows the approval card.
- **The branch is said in the sheet**, first: `agent/fix-title → dev. 2 commits ahead of dev.
  1 commit not pushed yet.` Behind: commits the base gained since this conversation's copy was made
  or last synced. Ahead: commits on the conversation's branch that the base does not have (kept
  changes, and the merge commit a sync makes); both from `GET /sessions/:id/freshness`. "Not
  pushed" only once the branch is on GitHub and only while it is ahead of its base (before that,
  "ahead" counts the same commits; at 0 ahead there is nothing to push); `New
  commits not sent yet` on an open proposal. A count the server could not tell is left out.
- **What else the sheet holds:**
  - first, while a folder is behind its base: "shop-site is 2 commits behind dev" with **Fetch and
    sync** (`FolderSync.tsx`), the same action as Sync on each folder's row in the setup panel. Not drawn when level. A sync is a plain merge, tried without
    touching the copy; when it would conflict nothing moves, the files are named under the
    folder, and one sky button, "Ask Shop Assistant to resolve", sends an ordinary message into
    the conversation (as if typed) asking the agent to merge the base in and resolve those
    files, then closes the sheet. It waits while a run is going. There are no merge or rebase
    controls;
  - last, under a hairline and a small label, **Pull requests**: the chat's proposals, the stack
    bottom first with Approve, Edit, Reject…, Retry, "Approve stack", then the ones that ended with
    their links (`ProposalStack.tsx`). A child's chat links here with `?prs=open`, which opens the
    sheet once (the parameter is then dropped from the address, so a `/clear`, a reload or a way
    back does not open it again);
  - then **On GitHub**: one row per folder with pushed or unpushed work, the chat's own and its
    helpers', with the pull request, the checks and "View changes" (`WorkRows.tsx`). Read-only.
- **Colour.** Muted words; what is the owner's to settle in ink. No lime and no flame. The one
  exception is the pair of counts: lines added in `--polvo-diff-add` (a muted green), lines
  removed in `--polvo-diff-del` (a muted red), the same two tokens the Changes sheet's file rows
  use. Each number keeps its sign, so the colour is never the only signal. Every colour
  is a theme token, so light and dark both hold. The open menu's button is a fill and hover is an
  overlay on top, so a hovered open button still reads as open.
- **Read-only.** An archived chat and a deleted agent's chat show the same words with no buttons.
- **Phone.** The line wraps onto a second line; a long branch name is cut with an ellipsis; a part
  with no space breaks anywhere. It never scrolls sideways.

## Width

The conversation scrolls up and down only (`overflow-x: hidden` on the thread's scroll). What is
wide wraps or scrolls inside its own box with the kit's `polvo-scroll` scrollbar. Code blocks and
tables in an answer scroll sideways in their box. An edit's lines never wrap: a long one scrolls
sideways inside its diff box, also on a phone. A command, an output, "Asked for" and "What went
wrong" (the kit's `CodeBlock`) keep their lines, wrap breaking anywhere, and scroll up and down in
their box. A row's words are one line cut with an ellipsis while it is closed and wrap, breaking
anywhere, once it is open. The rows are one column that takes the width it is given
(`minmax(0, 1fr)`), so a long command with no spaces cannot widen it.

## Controls

Every control is a kit component. The inline ones (the receipt, a divider's label, "Show all",
"Remove", a changed file's row) are the kit's ghost `Button` with the `chat-plain` class, which
gives up the pill so it can sit in running text or head a row. A tool call's row is the kit's
`ToolRow`, whose head is the same ghost `Button`. Open is a fill and hover is an overlay laid on
top, so a hovered open row still reads as open, in both themes. Icons are Phosphor, drawn through
the kit's `Icon`.

## Words

Checked against the glossary in `ux.md`: conversation (never session or segment), program (never
harness), workspace, changes, Keep and Discard (never commit and revert, except the `/commit`
shortcut, glossed "Keep the changes"), pull request, automation, approval, "tidied up" (never
compacted), "Thinks with" and "Works in" (the setup panel's two headings), "Starts here",
"Switch", "Auto", helper. No exclamation marks. Errors say what happened and
what to do next.

## Layouts considered

1. **All the work behind one line under the turn**, the steps opened by a tap and closed again when
   the run ended. The first design. Replaced on the owner's decision (2026-11-30): the work is now
   rows in the turn.
2. **A side panel for work and changes** on wide screens. Rejected: a second place to look, no
   room at 360 px, and it reads like an IDE rather than a chat.
3. **Chosen: one conversation column, each tool call a quiet row in order with the agent's words,
   everything else printed in the turn or in a sheet.** The rows are one line each and say what
   was done in plain words; the command, the diff and the output wait behind a tap. A long run of
   finished calls with nothing between them folds into one line, so an answer does not read as
   twenty rows of noise. A sheet works the same on a phone and on a desk.

## Not checked

Nobody has looked at this in a browser since the restyle. Light and dark, hover against open, and
360 px are right by the rules above and by reading the CSS, not by eye. That includes the single
status line (its wrap at 360 px, the sheet's two quiet sections). The setup panel was looked at in
a browser on the mock (light and dark, 1280 and 390 px, the panel open and the calm step); see the
branch's hand-over for what was and was not checked.

The tool rows were approved by the owner as a mockup, not as built. The tests cover the order, the
folding, the words, a terminal call's and an edit's details, the command's layout and Copy, and
the receipt; the kit's contrast test covers the diff tints in both themes. That a long line stays
in its box at 360 px is CSS, which jsdom cannot lay out.

The message box's two forms are also unseen: that the row holds "+", the words, the microphone
and the last button at 360 px, that a line switches form exactly when it
wraps and does not flicker at the edge, that no scrollbar shows in any browser, that Stop's circle
is Send's size and the swap between the two does not flash, and hover, pressed and disabled on each control in light and dark. The tests cover
the form for a line break and for pictures, the controls' classes and order, and the toast; the
rest is CSS.
