# Skill editor: `/skills/new` and `/skills/:skillId/edit`

## Who, and what for

The owner, writing down how something should be done so any agent can do it the same way. A newcomer does not
know what a skill is, so the header says it in one line ("a page of instructions an agent can pick up when a
task calls for it") and the screen then gets out of the way. Primary action: _Save skill_ / _Save changes_,
pinned in the footer. The only thing required before it is writing.

## What they see first

The writing surface, focused (not on a phone, where the keyboard would cover it). A roomy plain-text page with
five formatting buttons (heading, bold, list, code, link; Ctrl/Cmd+B and K). While it is empty: four starting
points ("A checklist", "A house style", "A how-to with steps", "Build a small site") and "Help me write it".

"How an agent will read it" (beside the writing on a wide stage, behind a toggle on a phone) shows the two halves
in order under small mono labels: the name and the "use this when" line printed on the page, then the page
itself in the one card on the screen (the kit's `Card`: a preview is an object). Nothing else has a box.

## Order of the page (one column)

1. **Write it here**: the page. Text is stored exactly as typed (it is the SKILL.md body).
2. **Name it, and say when to use it**: after the writing. The name follows the page's title until the owner
   types one. "When should an agent use it?" explains why it matters (it is the only line an agent reads before
   deciding) and has _Suggest one_ (replacing a line the owner wrote offers Undo).
3. **Who uses it**: a switch per agent. Skipped when the owner came from the agent editor (see below).
4. Edit only: _Delete <name>_ in the danger colour, last, behind a confirm that names the agents that lose it.

**How an agent will read it** is the second column on a wide stage (>= 52rem of editor width, sticky) and a
Write / How it reads toggle below that. It shows the two halves of a skill: the name and "use this when" line an
agent sees first, then the rendered page it opens when the task fits. That is how the screen teaches the concept.

## Help me write it

A sheet of four plain questions (do, good result, rules, example); only the first is needed; closing keeps the
answers (they are part of the draft). The result is a **proposal** card (not applied): line diff against the
owner's text when there is some, _Use this_ / _Edit it first_ / _Not this_, then an Undo toast. Name and
"use this when" are filled only if empty. Helper off (503 `not_configured`): quiet banner, nothing touched,
_Use an outline_ gives a plain outline with the answers in it. Other failure: warning banner, _Try again_.

## Rejected

- **Tiptap (rich text).** It would round-trip the owner's markdown through a document model and rewrite it
  (list markers, spacing, escapes); the body is a file an agent reads, so exact text matters more than a toolbar.
  Textarea + formatting buttons + live preview keeps the text byte for byte and works in tests.
- **A name/description form on top.** Asks for metadata before the writing, which the brief forbids.
- **A step-by-step wizard as the default.** Hides the page and slows an experienced owner; kept as an optional sheet.
- **Preview below the writing on a wide screen.** Pushes the writing away from what it produces; side by side is
  the point of a live preview.

## Edit mode

Same screen. Marketplace skills show "From the marketplace", the version, and whether the owner has edited them
(`editedSinceInstall`, set by the server on the first change). Footer shows _Review N changes_: a sheet with the
line diff of the writing, before/after for name and line, and which agents were given or lost it.

## Drafts, guards, return path

Saved to this device per space and skill (debounced, and on `pagehide`); restored with a "Picked up where you
left off / Start over" banner; an edit draft is dropped if the skill changed on the server. Leaving with unsaved
work asks _Keep editing_ / _Leave_ (draft kept) / _Throw the draft away_. Storage may be blocked: all access is guarded.

**From the agent editor's "Write a new skill":** that screen keeps its draft with a `skillsSeen` list and
attaches any skill that appears while the owner is away. This screen only reads that draft (never writes it,
never imports from that folder) to learn where to go back to (`/agents/new` or `/agents/:id/edit`; ignored
after 3 hours), says so in a banner with _Stay here instead_, hides the agent picker, and on save navigates
there. The agent editor then attaches the skill and says so.

## After Save

New skill: a full-screen "<name> is saved" with a tick that pops in (none under reduced motion). Next step is
obvious: _Try it in a chat with <agent>_ if one was chosen, else _Give it to an agent_ (a sheet of switches,
applied at once). Then _See the skill_. Edit: toast and back to the skill.

## States

- Empty / first use: blank page with starting points. Loading (edit): skeleton under the real header. Error: banner, _Try again_.
- Validation (name format, taken name, missing line, empty page) next to the field, after the first Save try or
  once a name has been typed; taken name (409) lands on the name field. A failed save is a toast and keeps the text.
- A lot of content: the page grows; proposal and diff scroll inside their own box.
- 360 px: one column, toggle for the preview, footer stacks with the primary on top, controls 44 px+.

## Words (checked against the glossary in ux.md)

"skill", "agent", "page of instructions", "use this when". No harness, session, segment, node, edge, deploy,
frontmatter or SKILL.md. No exclamation marks.
