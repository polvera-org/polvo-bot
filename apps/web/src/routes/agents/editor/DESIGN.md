# Agent editor: `/agents/new` and `/agents/:agentId/edit`

## Who, and what for

The owner, introducing a new teammate (or tuning one they already talk to). Shortest path: a name and one
sentence about its job, then **Create**. The result is a good agent because the instructions are written
from that sentence. Primary action: _Create <Name>_ / _Save changes_, pinned in the footer. Nothing else is required.

## What they see first

The agent itself, large and alive (`AgentCharacter`, 160 px, 128 on a phone): it blinks, its eyes come forward
as the pointer nears (2.5D), it is sleepy with no name and calm with one, smiles a moment on Randomize, and looks
busy while the helper writes or a save runs. Under it, printed on the page with no bubble, a line in its own voice
("I'm Scribe. Keeps the meeting notes tidy."), then the look:

- six looks to tap (the one it opened with, then five rolls, each a different shape in a different colour) and
  **Randomize**, which deals five new ones and takes the first;
- **Look seed**, a text field with the seed itself, and a Reset button beside it: **Reset to default** on a
  saved agent (its slug, which a rename does not change), **Reset to name** on a new one (the slug of the name
  being typed). The hint says it: the same seed is the same character on every screen, and
  renaming keeps the look. Typing redraws live; "Polvo" or "polvo" is Polvo's lagoon octopus. A seed with no
  letter or digit is refused next to the field.

Then **Name** and **What is it for?**. Only the seed is saved with the agent, normalised (`avatarSeed`); a new
agent starts on a random seed, so naming it never changes how it looks.

## Order of the page (one column)

0. **Engine** and **Model**, first, no heading: the two picker rows side by side (stacked on a phone). Model
   shows once an engine is chosen and lists that engine's models. Both default to "Let polvo choose".
1. Hero: the agent, its look (strip, Randomize, seed, Reset), name, job.
2. **Its style**: three groups of chips (tone, how thorough, check-ins), one choice per group, each with a
   one-line meaning. A chosen chip writes one sentence into a delimited `<!-- polvo:style -->` block in the
   instructions; unchoosing removes exactly that line. Owner edits elsewhere in the text are never touched.
3. **Its voice** (only while the Voice calls plugin is on with an ElevenLabs key; otherwise the section is not
   there at all): one searchable picker of the account's voices, _Default voice (<name>)_ first, then the voices
   by name with their kind (premade, cloned...) as a second line. _Play sample_ / _Stop_ plays the chosen voice's
   ElevenLabs preview straight from its public address; one at a time, and it stops when the voice changes or the
   screen goes. The default saves as no voice of its own (null), so the plugin's default keeps applying. It sits
   beside the style because it is how the agent comes across, not how it runs. The agent's ElevenLabs agent picks
   the change up before its next call. There is no choice of how the agent is drawn: every agent is a silhouette,
   drawn from the hero's seed. The editor never writes `characterStyle` or `characterLook`, so an agent saved with
   the octopus or the removed _Portrait_ style keeps those fields and is drawn from its seed.
4. **What it should know**: instructions, _Write it for me_, _Change it_. Help arrives as a **suggestion**
   card beside the owner's text: line diff when there is text already, _Use this_ / _Edit it first_ / _Not this_,
   then an Undo toast. Mine is never replaced silently.
5. **Skills**: attached ones as rows; a sheet to switch more on; _Write a new skill_ keeps the draft and,
   when the owner comes back, attaches whatever skill appeared meanwhile.
6. **Advanced** (closed): folder it works in; spending limits
   (per run, per week; empty = the space's limit); Long conversations, for a harness that takes a compaction target
   (crabagent, #644): _Compact at_ in % of the context window, the hint saying what empty stands for (the model's
   default and window), _Use the model's default_ to clear it, kept visible on another harness while one is saved; tools; keys & logins; shown in chats; Can lead; the main agent
   (edit only): the main agent shows a _Main agent_ mark; any other saved agent with direct chat has _Make main agent_,
   behind a confirm that says what changes (routines and channels ask it, Can lead turns on, it gets the main agent's
   skills), and the draft takes the new Can lead and skills so a later save does not undo them; pointer to the team screen.
7. Edit only: _Delete <Name>_ as the last row, in the danger colour, behind a confirm that says what is lost.

## Rejected

- **A step-by-step wizard** (name, then look, then style...). More taps for the short path and hides the whole
  picture. Rejected for one page where everything after the two required fields is optional.
- **Avatar in a side column with the form beside it.** Breaks "one column always" and the 360 px layout.

## Edit mode

Same screen. Opens at the top with nothing focused; `?focus=name|instructions|skills|advanced`
scrolls to that section (and focuses the instructions) on purpose. Footer shows _Review N changes_ which opens a sheet of before/after (instructions as a line diff).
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

- First use / empty: blank form, a sleepy character on a random seed, "Hello. What should I be called?".
- Loading (edit): skeleton rows under the real header. Error: banner with _Try again_; frame stays.
- Writing help: loading card with a working character and _Stop_; **off** (503 `not_configured`): quiet info banner,
  hand-writing untouched, _Use an outline_ builds a plain outline from name, job and style; other failure: warning
  banner with _Try again_. A new agent left with empty instructions is still drafted at Create, falling back to the outline.
- Validation: shown only after the first try to save, next to the field, in words that say what to do. Taken name
  (409) lands on the name field.
- Voices: skeleton row while loading; "Couldn't load the voices." with the server's plain words and _Try again_;
  "No voices in this ElevenLabs account." with _Try again_; past 500 voices, the hint says "Showing the first N
  voices". No default set and none chosen: the hint says to pick one or set the plugin's default before calling.
  A saved voice the list no longer has stays chosen, shown by its id as "Not in this account's list".
- A lot of content: instructions grow with the text; proposal and diff scroll inside their own box.
- 360 px: single column, footer stacks with the primary on top, tap targets 44 px+. Wide desktop: 720 px column.

## Words (checked against the glossary in ux.md)

"program it thinks with (Claude Code, Cursor)", "folder or code project", "keys & logins", "hand work to". No
harness, session, segment, node, edge, deploy. No exclamation marks.
