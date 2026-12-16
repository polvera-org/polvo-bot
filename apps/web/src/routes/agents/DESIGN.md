# Agents and the agent profile: `/agents` and `/agents/:agentId`

## Who, and what for

The owner. They reach `/agents` from Settings › Agents (or "Your team"), and the profile from the
top of any chat (the thread header is one button) or from a tile here. Three kinds of visit:

1. "Who works for me?": see everyone, including helpers that have no chat row.
2. "What can this one do, and is it allowed to do X?": read the profile, never edit.
3. "Change it / add another": one tap to the editor, to the marketplace.

**Primary action of the list:** _New agent_ (floating on a phone, in the bar otherwise).
**Primary action of the profile:** _Message_ (opens its chat). _Edit_ is secondary. Everything
else is a row you read; the destructive things live in a quiet "…" menu.

## `/agents`: people, not rows

A grid of agents printed on the page (direction A: no tile behind them, no border), two across at
360 px, up to four on a wide desktop. Each one is the whole target: its engine-drawn octopus
(`AgentAvatar`, 84 px, wearing its live state: working, needs you, failed, sleeping), the name,
one line on what it is for (the agent's `job`). A small mono word under the name only when
something is true that the owner should know, in the state's colour: "Working…" in sky words,
"Needs your OK" on a lime fill, "Can't start" in flame, "Paused" quiet. Nothing else: no last
message, no time, no unread count (that is the chat list). Hover is an overlay; there is no fill
at rest.

Two groups, because they behave differently:

- **Your agents**: those you talk to in your chats (`directChat`).
- **Helpers**: agents only other agents ask ("Only other agents ask these"). They have no chat
  row, so this is where an owner finds them. The group heading says so in one line.

Adding is obvious twice: the primary action (_New agent_ → `/agents/new`) and, below the grid,
a quiet row _Add a ready-made agent_ → the marketplace on the Plugins page (`/plugins?show=agents`). The empty state (a space with no agents) offers
both as buttons.

**Delight:** the octopuses wear their real state; only the ones with something to report move
(working, needs you, failed), so the eye goes to them. Nothing else moves.

Rejected: a table (the brief forbids it and it repeats the chat list); a grid of cards, with
borders or with a soft fill (direction A prints on the page); one long list with the avatar left, the
way the chat list does it (reads as the chat list, which is exactly what we must not repeat).

## `/agents/:agentId`: a person's page

One column, 720 px. Top to bottom:

1. **Hero** (above the fold): large octopus with presence (`state` from the agent's thread, so it
   moves while it works), name as `h1` in the bar, a presence line as a small mono word in the
   state's colour ("Working…", "Needs your OK", "Ready", "Paused"), the "what it is for" sentence
   as the largest line, then two buttons: **Message** (sky: talking to an agent is the
   conversation, not a consent) and **Edit** (secondary). A delegate-only agent has no Message:
   the primary becomes Edit (ink) and the line says "Only other agents ask it".

Everything under the hero is printed on the page: groups are a small mono label (the same one a
`RowGroup` has), rows ruled by hairlines, and a few plain lines in line with the rows. No block
has a fill or a box. Other agents are edged pills; the spend bar is sky and turns lime (your turn)
near the limit; each piece of recent work carries a mark of how it ended.
2. **Banner, only when needed**: "Can't start right now. Its program, Cursor, isn't signed in."
   with the fix as a button (to the plugin's screen) or "Resume" when paused.
3. **What it knows how to do**: its skills, one row each (name, one line), each leads to
   `/skills/:id`. None: one muted line and a row "Give it a skill" → the editor's skills section.
4. **What it may touch**: sentences, not ids. "Can read and write files in polvera-site." "Can run
   commands, after your OK." "Can post in Slack, after your OK." "Can use the login Slack (shop
   team)." The server sends raw facts (workspace, tools with a label and whether they ask first,
   logins); the screen turns them into sentences. No access at all: "It can only think and answer.
   It can't touch files or other tools."
5. **Working with others**: _Can ask_ (avatars + names) and _Can be asked by_; each row leads to
   `/team?agent=<id>`. One row, "Change who it can ask", closes the group.
6. **Spending this week**: "$3.40 of $10" with a quiet bar, or "$3.40 this week, no limit of its
   own". Words only for colour: near the limit says "Close to its limit".
7. **What it did lately**: up to five pieces of work, each "Wrote lesson outline · Done · 2 h ago",
   leading into its chat. Empty: "Nothing yet. Say hello." (Message).
8. **How it is set up** (quiet): "Thinks with Claude Code · Sonnet" (or "Polvo picks for each
   task"). Where it came from: "From the marketplace · version 1.0.0" with **Update available**
   and a link to the listing when the data says so; "Edited by you" when true. _Read its
   instructions_ opens a sheet with the instructions rendered as a document and a button to edit.
9. **"…" menu** in the bar: _Duplicate_, _Pause_ / _Resume_, _Delete…_. Delete asks first and says
   what is lost (its instructions, its skills and permissions, its lines on the team) and what
   stays (its chat, still readable, marked as an agent that was deleted).

Bar: back (to `/agents`), name, at most two icon buttons: the "…" menu is the only one. Message
and Edit are in the hero because the bar's job here is orientation. (Phone: same.)

Rejected: tabs (Overview / Skills / Access): hides what is the point of the page, and every tab
is a mini-form; a two-column profile on desktop (one-column-always rule, and 360 px).

## Pause, not archive

The brief says "pause or archive". Archive and delete overlap (a deleted agent's chat stays
readable). Two verbs is one too many, so the menu has **Pause** (it stops taking work and says
so; Resume brings it back; its chat stays) and **Delete**. Reported as a decision.

## Data (own domain `agentProfile`)

One read, `GET /agents/:id/profile`, plus `POST /agents/:id/pause` `{ paused }`. Duplicate is
done with the existing `createAgent` (a copy named "X copy"). Everything the agents hooks already
give (name, job, instructions, skills ids, `isBundled`, `updateAvailable`, `directChat`) is read
through `useAgent`; the profile adds what needs joins: skill names, workspace name, tool labels,
helpers both ways, readiness of the program, this week's spend and limit, recent work, source.

## States

| State | List | Profile |
| --- | --- | --- |
| Loading | skeleton rows | skeleton rows under the real bar |
| Error | banner + Try again | banner + Try again (frame stays) |
| First use / empty | empty state, two buttons | n/a |
| Normal | grid | as above |
| A lot of content | the grid grows; helpers group below | skills and recent work show five, "Show all (n)" |
| Cannot work | tile word "Can't start" | banner with the reason and the fix |
| Paused | tile word "Paused" | banner "Paused. It won't take work until you resume it." |
| 360 px | two tiles across | single column, 44 px targets |
| Wide desktop | four across | 720 px column |

## Words (checked against the glossary in ux.md)

"The program it thinks with (Claude Code, Cursor)", "folder or code project", "keys & logins",
"ask for help". No harness, session, segment, node, edge, deploy. No exclamation marks.
