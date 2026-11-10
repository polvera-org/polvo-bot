# Plugins: `/plugins` and `/plugins/:pluginId`

## Who, and what for

The owner, once or twice a month: "what can my agents do here, is it working, and what does it want from me?" A
plugin is an add-on that ships with the app and is switched on or off per space. There is no install and no remove.
Primary action: none on the list (it is a list of things to open). On the page, the one switch.

## The list

Two groups, "Switched on" and "Switched off", each row: icon, name, one line on what it adds, and a mark (Working,
Needs attention, Off). A plugin that needs attention is first in its group, its line is replaced by the reason
("Claude Code is installed but not signed in."), and a banner on top says so. No version numbers, no switches in
rows (switching has consequences and belongs on the page). The last row is the marketplace, with a line saying
that plugins give abilities and ready-made agents, skills and routines live there.

## The page, in the order of the three questions

1. Header: the plugin's tile (colour follows the mark), name, mark as subtitle. One paragraph of what it is.
2. The switch for this space, with the state in words. Switching off something others rely on asks first and lists
   the agents that will not answer and the automations that will be switched off (they stay off on re-enable,
   PLG-3). Nothing relied on: it happens at once, with Undo. Switching on says what was added.
3. **What it adds**: "Your agents can:" plus plain bullets; then what it brought (a program, a place to talk, tools,
   steps for automations, ready-made agents/skills/automations). Ready-made rows link to the thing in the space, or
   to its marketplace page when not added yet.
4. **Is it working?**: one status line with the reason, the fix under it (commands in backticks render as code),
   what was checked (installed, version, signed in; or each key), "Check again", and the plugin's own test labelled
   "Try it". While checking: the same list pulses, the button spins, the words say "Checking". Try it: the plugin's
   avatar works, then a speech bubble with the real answer; or a banner with what failed and what to do, plus
   Try again (a failed try also re-checks the status). Off plugins show how they would look if switched on.
5. **What it needs from you**: the needs in words, then the settings form drawn from the plugin's settings schema.
6. Demo data only: "Demo states" (pretend not installed, not signed in, Try it fails, connection lost, a source
   down, forget the saved keys). Gone with the mock.

## Settings form (generic renderer)

`SchemaForm` + `formState.ts` draw text, secret, choice (fixed list, or agents/workspaces from the space), toggle and
number. Required unless marked "optional". Help line under each field says where to find the value. Fields marked
`advanced` sit under one "Advanced" disclosure, which opens (and stays open) the first time a problem is inside it.
Secrets: a saved one shows "Saved" and Replace, never the value; an unsaved one is a masked paste box; a required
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

## States

Loading: skeleton rows (list), skeleton (page). Error: banner with Try again. Unknown id: plain empty state.
Nothing on: a quiet line. Many fields: one column. 360 px: one column, footer stacks with Save on top, controls
at least 44 px (buttons are `md`). Reduced motion: the checking pulse and avatars stand still; words carry it.

## Words

"programs your agents think with" is the glossary's gloss for harness; "harness" is never shown. "Keys" for
secrets and tokens. "Try it" for the test action. "Switched on in <space>". No codes, no exclamation marks.
