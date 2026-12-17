# Plugins: `/plugins` and `/plugins/:pluginId`

The Plugins page is also where the marketplace lives (#624): its catalog of ready-made agents, skills and routines
is the section under Installed. Its design is in `../market/DESIGN.md`.

## Who, and what for

The owner, once or twice a month: "what can my agents do here, is it working, and what does it want from me?" A
plugin is an add-on that ships with the app and is switched on or off per space. There is no install and no remove.
Primary action: none on the list (each card's own gear and switch are its actions). On the page, the one switch.

## The look: direction A

Same look as the landing page (`packages/ui/DESIGN-A.md`). Everything is printed on the page: no fill behind a
status, no tile behind an icon, no shadow. A plugin card is the one box, and it earns it: it is an object you pick
up (open it, or switch it).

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
- **The cards sit in the text column.** They do not bleed past it, the same as every other screen of the app.

## The list

First a section, "Installed" (a full `h2`, a peer of the Marketplace section under it), of one card per plugin the server returns (nothing "coming soon"). A card is an outlined
surface with a hairline, never a card inside a card. On its first line: the icon (28 px, regular weight, in a 40 px
column, no tile), the name, then at the end the two things you can do with it: a gear that opens the plugin's page
(`/plugins/:pluginId`) and a switch that turns it on or off for this space. Under them, one line: the mark (Working,
Needs attention, Off: a dot and the words) then what it adds, or, when it needs attention, the reason ("Claude Code
is installed but not signed in."). The mark starts the line so the words keep the full width on a phone.

Installed has two parts, each under a small mono label: **Harnesses** first, the programs agents think with (every
plugin that provides a `harness`, `isProgramPlugin` in `components/programs/usePrograms.ts`, the same test setup
uses), then **Other** for the rest. The Harnesses label carries _Check again_ at its end while any harness is on: it
checks each one that is on and toasts "Checked again" (or "Couldn't check. Try again."). With none on, one line says
the agents cannot answer yet. A harness whose approvals are on "Approve automatically" says "Works without asking you
first" in flame on its card, ready or not. A harness that is not ready is marked on its card like any plugin; its
gear opens its page, where it is installed and signed in. This replaced the AI connection page (`/settings/ai` now
lands here).

Order, in each part: a plugin that needs attention first, then the ones that are on, then the rest. A banner on top
says so when one needs attention. A switched-off card's icon and name go muted. No version numbers. One column on a
phone; as many as fit (at least 18rem each) on a wider screen: three across from a 960px column. Under the cards comes the second section, **Marketplace**: the
catalog of ready-made agents, skills and routines (`Catalog` from `../market/`, see its DESIGN). There is no other
way in to it: Settings has one row, _Plugins_, for both.

The switch does the same as the page's, with the same consequences: off asks first when agents or automations rely
on it, otherwise it happens at once with Undo; on says what it brought. It sends only `{ enabled }`: settings and
keys are kept (`useSwitch.ts`, shared with the page). The gear is a link drawn as the kit's ghost icon button: it is
an address, not an action.

## The page, in the order of the three questions

1. Header: the plugin's icon (no tile), name, mark as subtitle. One paragraph of what it is.
2. The switch for this space, with the state in words. Switching off something others rely on asks first and lists
   the agents that will not answer and the automations that will be switched off (they stay off on re-enable,
   PLG-3). Nothing relied on: it happens at once, with Undo. Switching on says what was added.
3. **What it adds**: "Your agents can:" plus plain bullets; then what it brought (a program, a place to talk, tools,
   steps for automations, ready-made agents/skills/automations). Ready-made rows link to the thing in the space, or
   to its marketplace listing (`/plugins/catalog/*`) when not added yet; an agent is drawn in its own look.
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
with setup's Connect step.
Secrets: a saved one says "Saved" on the page (a check, the words, no box) with Replace, never the value; an unsaved one is a masked paste box; a required
key not yet saved says so on the field even when the status line already says it. The footer appears only with
unsaved changes (Discard, Save settings); leaving with them asks. Server problems (`validation_error` with
`details.issues[{key,message}]`) land next to their fields, focus goes to the first, and what was typed stays.

## Considered and rejected

- Switches in list rows (as v1), with no word about the consequences: hides them. The card's switch keeps them: the
  same dialog, the same Undo and the same toast as the page, because it is the same code.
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
