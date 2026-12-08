# Plugins: `/plugins` and `/plugins/:pluginId`

## Who, and what for

The owner, once or twice a month: "what can my agents do here, is it working, and what does it want from me?" A
plugin is an add-on that ships with the app and is switched on or off per space. There is no install and no remove.
Primary action: none on the list (it is a list of things to open). On the page, the one switch.

## The look: direction A

Same look as the landing page (`packages/ui/DESIGN-A.md`); the list is set like its Connections section. Everything
is printed on the page: rows ruled by hairlines, no fill behind a status, no tile behind an icon.

- **Icons are plain Phosphor marks**, one per plugin that ships (`PluginIcon` in `model.tsx`): a terminal window
  for Claude Code, a pointer for Cursor, Phosphor's Slack mark, binoculars for Research, a puzzle piece for any
  other. Never a drawn logo. The list shows exactly the plugins the server returns, nothing "coming soon".
- **No mascot.** A plugin is not an agent, so it has no face: not on its row, not in its header, not in Try it.
  The page is where you connect something and paste keys, and the switch-off dialog is a consent surface: both are
  words, fields and buttons. The one face that may appear is a ready-made agent a plugin brings (Support Triage),
  drawn in that agent's own look like everywhere else.
- **Colour has one job each.** Ink: it works, and the yes of a dialog (_Save settings_, _Switch off_: nothing is
  deleted, so it is not flame). Lime: it half works and wants a look, or the banner that waits on you. Flame: it
  does not work. Switched off is quiet: muted, outlined.
- **Rows sit in the text column.** Row groups do not bleed past it, the same as every other screen of the app.

## The list

Two groups, "Switched on" and "Switched off", each row: the icon (28 px, regular weight, in a 40 px column), the
name with its mark right next to it (Working, Needs attention, Off: a dot and the words), and one line on what it
adds. The mark sits beside the name, not at the end of the row, so the line under it keeps the full width on a
phone. A plugin that needs attention is first in its group, its line is replaced by the reason ("Claude Code is
installed but not signed in."), and a banner on top says so. A switched-off row's icon goes muted. No version
numbers, no switches in rows (switching has consequences and belongs on the page). The last row is the
marketplace, with a line saying that plugins give abilities and ready-made agents, skills and routines live there.

## The page, in the order of the three questions

1. Header: the plugin's icon (no tile), name, mark as subtitle. One paragraph of what it is.
2. The switch for this space, with the state in words. Switching off something others rely on asks first and lists
   the agents that will not answer and the automations that will be switched off (they stay off on re-enable,
   PLG-3). Nothing relied on: it happens at once, with Undo. Switching on says what was added.
3. **What it adds**: "Your agents can:" plus plain bullets; then what it brought (a program, a place to talk, tools,
   steps for automations, ready-made agents/skills/automations). Ready-made rows link to the thing in the space, or
   to its marketplace page when not added yet; an agent is drawn in its own look.
4. **Is it working?**: one status line with a round mark and the reason, the fix under it (commands in backticks
   render as code), what was checked (installed, version, signed in; or each key) as facts ruled by hairlines,
   "Check again", and the plugin's own test labelled "Try it". The mark speaks the grammar of an agent's state
   glyph: an ink check (works), ink on lime (half works), a cross on flame (does not work), a quiet outline (not
   checked, or switched off and not ready). The words always say the same thing. While checking: the marks pulse,
   the button spins, the words say "Checking". Try it: the plugin's icon with typing dots, then a speech bubble with
   the real answer; or a banner with what failed and what to do, plus Try again (a failed try also re-checks the
   status). Off plugins show how they would look if switched on.
5. **What it needs from you**: the needs in words, then the settings form drawn from the plugin's settings schema.
6. Demo data only: "Demo states" (pretend not installed, not signed in, Try it fails, connection lost, a source
   down, forget the saved keys). Gone with the mock.

## Settings form (generic renderer)

`SchemaForm` + `formState.ts` draw text, secret, choice (fixed list, or agents/workspaces from the space), toggle and
number. Required unless marked "optional". Help line under each field says where to find the value. A web address in
help or status text shows as a short link (host and first path segment, full address on hover) that opens in a new tab;
any other long word wraps, so server text never widens the page. Fields marked `advanced` sit under one "Advanced · N
changed" disclosure (the count is of fields with a default that differ from it, never secrets; each such field carries a
"Changed" badge), which opens (and stays open) the first time a problem is inside it. Each program plugin (Claude Code,
Cursor, Codex, Antigravity) tucks its program's path there, and some
more of what an engineer sets; the install and sign-in steps (`components/programs/HarnessInstall`, `HarnessSignIn`) are shared
with Settings › AI connection and setup's Connect step.
Secrets: a saved one says "Saved" on the page (a check, the words, no box) with Replace, never the value; an unsaved one is a masked paste box; a required
key not yet saved says so on the field even when the status line already says it. The footer appears only with
unsaved changes (Discard, Save settings); leaving with them asks. Server problems (`validation_error` with
`details.issues[{key,message}]`) land next to their fields, focus goes to the first, and what was typed stays.

## Considered and rejected

- Switches in list rows (as v1): hides the consequences. The list shows state; the page holds the switch.
- Tabs (About / Status / Settings): the three questions are a story, not three places; one scroll is faster.
- A connect wizard per plugin: the settings schema already says what is needed, in order, with help.
- Showing the saved secret masked (dots): leaks length and suggests it can be revealed. "Saved" is the whole truth.
- Refusing to switch on without keys (v1): the kernel does not refuse, and a refusal hides what is missing. It
  switches on, says "needs attention" and names the key.
- A tinted card around the status, and a tinted tile behind the icon (the look before direction A): boxes on a page
  that prints everything else. One round mark carries the tone.
- A made-up character for each plugin in Try it: a face means an agent, and a plugin is not one.
- The mark at the far end of a list row: at 360 px it leaves the line under the name about 120 px to wrap in.

## States

Loading: skeleton rows (list), skeleton (page). Error: banner with Try again. Unknown id: plain empty state.
Nothing on: a quiet line. Many fields: one column. 360 px: one column, footer stacks with Save on top, controls
at least 44 px (buttons are `md`). Reduced motion: the checking pulse and the typing dots stand still; words carry
it. Light and dark: tokens only.

## Words

"programs your agents think with" is the glossary's gloss for harness; "harness" is never shown. "Keys" for
secrets and tokens. "Try it" for the test action. "Switched on in <space>". No codes, no exclamation marks.
