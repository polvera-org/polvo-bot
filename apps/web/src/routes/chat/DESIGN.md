# Chat: home, thread, handed-off work

## Who is here and why

The owner, talking to one of their agents. They came to ask for something, see that it is being
done, answer when the agent needs an OK, and decide what to do with the result. Most of them have
never seen a tool call and should not have to.

**The one primary action:** send a message. On every thread the message box is the largest,
lowest, always-reachable thing. When the agent is waiting for an answer, the primary action moves
to the card that asks (Approve), and the box stays usable.

## What they see first

- **Thread:** the newest messages, already at the bottom, with the agent's face and what it is
  doing in the header ("Reading the brief · in shop-site"). No spinner in the middle: a skeleton,
  then the conversation.
- **A thread never used:** the agent says hello in one line and offers two or three first
  messages made from its job, its skills and where it works. A tap puts one in the box.
- **Home** (wide screens only; on a phone the chat list is home): the team standing by, the ones
  that need the owner first. No stats, no feed.
- **Handed-off work:** what the helper did, read-only, and one button back to the agent that asked.

## How work is shown

One line at the foot of the agent's turn. While it runs: three dots and what it is doing right
now, replaced in place, never a growing list. When it ends the same line becomes
"Worked 42s · 6 steps" next to the time. Tapping either opens the steps; each step opens once more
to the tool, what it was asked and what came back. The steps close by themselves when the run
ends, so history stays calm. Stop sits in the composer for as long as anything runs.

**Sending while the agent works:** allowed. The message shows as "Waiting its turn" with Remove,
and starts when the current run ends. Nothing is refused, nothing interrupts.

## Cards

Approval (waiting, approved, denied, expired, with the expiry said in words), changes ready (files
in plain words, View changes, Keep, Discard, and "Open a pull request" only where the workspace
allows it), page built (preview; Publish asks first), handed-off work (opens the helper's work),
picture, a stop at the spending limit, a failure with what happened and Try again, and a run card
in an automation's thread. Money is mentioned only when it stopped something.

## Dividers

"New conversation", "Context tidied up", "Moved to another folder" and "Earlier messages hidden".
Each is a quiet centred line; a tap opens one sentence that says what the agent still remembers.

## Under "more", and why

Nothing on this screen is labelled Advanced; the less common things are one tap away instead.

- **"+" in the composer:** attach a picture, and every slash command with its plain name. Slash is
  a shortcut for people who type; nobody has to know it exists.
- **"…" in the header:** New conversation, Clear this chat, Thinks with (program and model), Works
  in (workspace), the agent's profile. These change the conversation, not the message.
- **The work line:** steps, then tool names and raw inputs. Tool names appear only at the second
  tap.
- **A quiet line on the first answer of a conversation** says which model was picked and where it
  works. `ux.md` says no model names "unless asked"; the delegation asked for the pick as a quiet
  one-liner. It is one line, once per conversation. Flagged in the report.

## States

| State | What shows |
| --- | --- |
| First use | Hello, suggested first messages, the box focused on wide screens |
| Loading | A skeleton; older pages load upward under "Show earlier messages" without moving what is read |
| Error | A banner that says what happened and offers Try again; a lost live connection says so, keeps the history and offers Reload |
| Normal | Grouped bubbles, day lines, turns with one work line |
| A lot | Read in pages of 40, newest first; long messages fold with "Show all"; "Jump to latest" once scrolled away, "New messages" when something arrived |
| Running | Live line, streamed answer, Stop; new messages wait their turn |
| Waiting for the owner | Approval card in the turn; an approval the owner started (a pull request) waits at the end of the conversation |
| Automation thread | Run cards, no message box: "Run now" and "Open the automation" |
| Phone, 360 px | Bubbles up to the full width less a gutter; the Send button sends, Enter makes a line; targets 44 px |
| Wide desktop | The conversation keeps a readable column in the stage; Enter sends, Shift+Enter makes a line |

`/new` asks only when changes are waiting (keep them, discard them, or cancel). `/clear` always
asks, because it hides messages. Drafts are kept per thread on this device.

## Words

Checked against the glossary in `ux.md`: conversation (never session or segment), program (never
harness), workspace, changes, Keep and Discard (never commit and revert, except the `/commit`
shortcut, glossed "Keep the changes"), pull request, automation, approval, "tidied up" (never
compacted), "Thinks with", "Works in", helper. No exclamation marks. Errors say what happened and
what to do next.

## Layouts considered

1. **Work as its own messages** (each tool call a small row in the scroll, as coding tools do).
   Rejected: twenty rows of noise per answer, and the conversation jumps while they collapse.
2. **A side panel for work and changes** on wide screens. Rejected: a second place to look, no
   room at 360 px, and it reads like an IDE rather than a chat.
3. **Chosen: one conversation column, work as a single line under the turn, everything else in
   cards and sheets.** The line sits in the same place while running and when done, so nothing
   moves when a run ends; a sheet works the same on a phone and on a desk; it is what a messenger
   would do.

## The small delight

The agent's face in the header and beside its turn changes with what it is doing (working,
waiting for you, something went wrong), and the live line reads like someone telling you what
they are up to rather than a log.
