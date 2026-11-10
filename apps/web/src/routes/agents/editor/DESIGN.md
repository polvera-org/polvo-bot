# Agent editor: `/agents/new` and `/agents/:agentId/edit`

## Who, and what for

The owner, introducing a new teammate (or tuning one they already talk to). Shortest path: a name and one
sentence about its job, then **Create**. The result is a good agent because the instructions are written
from that sentence. Primary action: _Create <Name>_ / _Save changes_, pinned in the footer. Nothing else is required.

## What they see first

A large octopus that reacts as they type (sleepy with no name, calm with a name, happy once it has a job; a
short startle on Shuffle; busy while the helper writes or a save runs). Under it, printed on the page with no
bubble, a line in its own voice ("I'm Scribe. Keeps the meeting notes tidy."), six looks to tap plus Shuffle,
then **Name** and **What is it for?**. The looks are the character engine's (`AgentAvatar`): each roll gives
five in different crayons, so the strip shows the range; the chosen one sits on a sky tint inside an ink edge
and smiles. The look follows the name until the owner picks or shuffles; only the seed is saved with the agent.

## Order of the page (one column)

1. Hero: look, name, job.
2. **Its style**: three groups of chips (tone, how thorough, check-ins), one choice per group, each with a
   one-line meaning. A chosen chip writes one sentence into a delimited `<!-- polvo:style -->` block in the
   instructions; unchoosing removes exactly that line. Owner edits elsewhere in the text are never touched.
3. **What it should know**: instructions, _Write it for me_, _Change it_. Help arrives as a **suggestion**
   card beside the owner's text: line diff when there is text already, _Use this_ / _Edit it first_ / _Not this_,
   then an Undo toast. Mine is never replaced silently.
4. **Skills**: attached ones as rows; a sheet to switch more on; _Write a new skill_ keeps the draft and,
   when the owner comes back, attaches whatever skill appeared meanwhile.
5. **Advanced** (closed): folder it works in; program and model ("Let polvo choose"); spending limits
   (per run, per week; empty = the space's limit); tools; keys & logins; shown in chats; pointer to the team screen.
6. Edit only: _Delete <Name>_ as the last row, in the danger colour, behind a confirm that says what is lost.

## Rejected

- **A step-by-step wizard** (name, then look, then style...). More taps for the short path and hides the whole
  picture. Rejected for one page where everything after the two required fields is optional.
- **Avatar in a side column with the form beside it.** Breaks "one column always" and the 360 px layout.

## Edit mode

Same screen. Opens scrolled to _What it should know_ (what people most often change); `?focus=name|instructions|skills|advanced`
overrides it. Footer shows _Review N changes_ which opens a sheet of before/after (instructions as a line diff).
Marketplace agents show "From the marketplace", the version and whether the owner has edited it.

## Drafts and guards

The form is saved to this device (debounced, and on `pagehide`) per space and agent. Coming back restores it
with a "Picked up where you left off / Start over" banner; an edit draft is dropped if the agent changed on
the server. Leaving with unsaved work asks: _Keep editing_ / _Leave_ (draft kept) / _Throw the draft away_.
Storage may be blocked: every access is guarded and the editor works without it.

## After Create

A full-screen "Meet <Name>" moment (pop-in, none under reduced motion), _Say hello_ button, auto-advance after
3 s; lands in the agent's thread (or its profile if it is delegate-only).

## States

- First use / empty: blank form, sleepy octopus, "Hello. What should I be called?".
- Loading (edit): skeleton rows under the real header. Error: banner with _Try again_; frame stays.
- Writing help: loading card with a working octopus and _Stop_; **off** (503 `not_configured`): quiet info banner,
  hand-writing untouched, _Use an outline_ builds a plain outline from name, job and style; other failure: warning
  banner with _Try again_. A new agent left with empty instructions is still drafted at Create, falling back to the outline.
- Validation: shown only after the first try to save, next to the field, in words that say what to do. Taken name
  (409) lands on the name field.
- A lot of content: instructions grow with the text; proposal and diff scroll inside their own box.
- 360 px: single column, footer stacks with the primary on top, tap targets 44 px+. Wide desktop: 720 px column.

## Words (checked against the glossary in ux.md)

"program it thinks with (Claude Code, Cursor)", "folder or code project", "keys & logins", "hand work to". No
harness, session, segment, node, edge, deploy. No exclamation marks.
