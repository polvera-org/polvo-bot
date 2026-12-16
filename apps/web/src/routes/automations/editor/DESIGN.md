# Automation editor: `/automations/new` and `/automations/:automationId/edit`

## Who, and what for

The owner, wanting something to happen without them: "every weekday at 8, ask Researcher for a digest and
send it to me". Most have never used a workflow tool. The screen must get them from that sentence to a
working automation without learning a canvas. Primary action: **Save**, in the footer. "Run it now" is the
second, quieter one; the on/off switch sits in the strip at the top.

## What they see first

- **New:** a sentence, not a canvas. "When…" (at a time / when I press run / when a Slack message arrives,
  when Slack is on), with the schedule builder inline, then "…do this": _Ask_ (agent picker with avatars),
  _To_ (what to ask), and _Send me the answer_ (on). _Make it_ turns that into three steps. Below it:
  "Or start from a ready-made one" (added switched off, then opened here).
- **Edit:** the flow. A strip with the name, On, Undo/Redo, Flow/List and Settings; the steps printed on
  the page (the agent itself, a clock, a hand…) with a one-line summary; the footer saying what is left,
  then Run it now and Save.

## The look: direction A

The flow is drawn the way the landing's team picture is (`packages/ui/DESIGN-A.md`, "No nested cards").

- **A step has no box.** It is a node (the agent, 44 px, or an icon in a ring; `StepGlyph` in
  `../parts.tsx`, shared with the run screens), its name and one line. The selected step is a sky tint
  behind it; hover is an overlay on top, so selected and hovered still reads as selected.
- **Lines are thin and sky**, and run node to node: a step's own line goes from under its node to its
  bottom edge, and the connection takes over from there (`RAIL_X` in `Flow.tsx` is the node's middle,
  `--aed-rail-x` in the CSS). Connections are soft curves. "If yes" and "otherwise" leave from under the
  step a hair apart and fan out. The list is the same line, straight down, with "Add a step" on it.
- **The canvas has no frame and no dots**: two hairlines mark where the part you can move ends.
- **Running** is told by the nodes: an agent wears working, needs you, done or failed; any other step fills
  its ring (sky, lime, ink, flame). The line into the working step thickens.
- **The yes and the no are a consent card** (`Card variant="consent"`), beside the line and clear of the
  step's character, on the step and in its panel. Save is the one ink button; Make it is sky.

## How it grows

"Add" sits on every connection, after every end, and on both paths of an "If… otherwise…". A new step
arrives filled in from the one before it ("Send me Reviewer's answer"; a check on that answer) and opens
its settings. Settings come from the step type's schema with hints (agent, workspace, tool and its inputs,
schedule, long text); **Advanced** holds the workspace, where the conversation goes, the program it thinks
with, the model, how long to wait for an OK, and another conversation to post in: a newcomer can ignore
all of them. Where an agent step's conversation goes is _Its own conversation_, _My main chat with this
agent_ or _Another chat of mine with this agent_; only the last shows a _Chat_ picker, which lists that
agent's open chats (the main one first, no archived or child chats). A chat picked earlier that is older
than the newest hundred still shows; it reads _That chat is gone_ only once it is deleted, archived or
another agent's. Changing the agent, or picking
another place, drops the chosen chat. Text fields hold earlier results as readable chips (`⟨Mila's answer⟩`) via _Insert_; they
are stored as real references. A step that reaches outside polvo says _Asks you first_; any other step
offers _Wait for my OK before this_. Dragging a step onto a connection moves it there, but nothing needs
dragging: the list's "…" menu moves steps up and down.

## States

- **Loading:** skeleton rows under the screen title. **Error:** a banner with _Try again_.
- **First use / empty:** the sentence. No agents yet: a banner that links to _New agent_.
- **Problems:** checked live (the server's own check). Each sits on its step (a count under its name, the
  sentence on the field) or its connection; the footer says "2 things to fix" and lists them. Saving
  with problems works while it is off ("You can save now. It switches on once these are fixed.");
  switching on is refused with a dialog that lists them and _Show me_. While on, saving with problems is
  refused (the real rule) and the dialog offers _Switch off and save_.
- **Running:** steps show their state (working, waiting, done, didn't work) on their node and in words,
  the connection into the working step thickens, a waiting OK shows _Yes, go on_ / _No, stop_ in a consent
  card under the step, the run bar says where it is, and a step's result is one tap away in its panel.
  _See the whole run_ opens the run page.
- **Unsaved:** Undo/Redo (Ctrl/Cmd+Z, Shift+Z), a draft on this device with "Picked up where you left
  off", and a guard when leaving.
- **A lot of content:** the flow fits itself to view and zooms; the list scrolls. At the catalog's step
  limit, Add is off and says why.
- **Ready-made, changed:** "Changed by you" in the strip; Settings lists what changed against the
  original and offers to go back to it.
- **Phone (360 px):** always the list, top to bottom, branches as indented paths. Add, open, move and
  remove are taps; settings open full screen. **Wide:** the flow, settings beside it.

## Words (checked against `ux.md`)

Step, connection (only in screen-reader labels), "If… otherwise…", "Wait for my OK", "Asks you first",
"Run it now", "things to fix", "tips", "Workspace: a folder or code project the agent may work in",
"Program it thinks with: like Claude Code or Cursor". Never "node", "edge", "harness", "session" or
"deploy"; xyflow's own screen-reader words are replaced. Missed times are explained, not offered as a
setting: the real runner has one fixed rule (within 30 minutes it still runs; later it is skipped).

## Two layouts considered

1. **Canvas first with a palette** (the usual workflow tool): rejected. It asks a newcomer to know what
   a "node type" is before anything works, and it fails on a phone.
2. **Sentence, then a flow that lays itself out, with a list twin** (chosen): the first minute is a
   form they already understand, the flow then shows the shape, and the list makes the same thing work
   by tap and keyboard at any width.

## Mock fidelity

The catalog, the bundled automations and the validation goldens are generated from the real packages by
`apps/web/test/automations-gen/`: `pnpm web:fixtures` builds those packages and rewrites the files,
`pnpm web:fixtures --check` only lists the ones that differ. `test/automation-fixtures.test.ts` runs
the same generator in memory and fails when the committed files differ. The mock validator is
checked against the real one in `test/automation-validate.test.ts`.
