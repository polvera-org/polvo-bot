# Automations: `/automations`, `/automations/:id`, `/automations/:id/runs/:runId`

Next to `editor/` (its own DESIGN.md). The editor builds an automation; these three screens are
where the owner lives with one: is it on, did it work, what do I answer.

## Who, and what for

The owner, glancing in between chats. Three questions, one per screen:

1. **List:** what runs by itself, is it on, did the last one work, when is the next?
2. **One automation:** what does it do, as a sentence; run it now; where do its runs go?
3. **One run:** what happened, step by step; if it stopped, why and what do I do; if it waits, answer.

Primary action: list = _New automation_ (bar / floating button); detail = _Run it now_ (one button
under the sentence); run = the answer to the question when one is waiting (_Yes, go on_), else none.

## The look: direction A

Everything is printed on the page (`packages/ui/DESIGN-A.md`): no tiles, no tinted boxes.

- **A flow is a thin sky line between nodes.** A node is the agent itself (`AgentAvatar`, 44 px) or
  an icon in a ring; a step that waits for your OK is a lime gate. `StepGlyph` in `parts.tsx` draws
  it for these screens and for the editor, so an automation looks the same everywhere.
- **Status is an expression.** An agent wears `working`, `needs-you`, `done`, `failed` or
  `sleeping`; a step with no agent fills its ring in the same colour (sky, lime, ink, flame). The
  words always sit beside it.
- **Lime is your turn**, and only that: "Needs your OK to go on", "Needs Slack turned on", "Waiting
  for your OK". Flame is "it failed". A run you said no to is neither.
- **The one card is the question.** `Approval` is `Card variant="consent"`: the ink edge, the words,
  _Yes, go on_ in ink. No character on it. The agent that needs you is in the hero above, not on
  the card.
- _Run it now_ is sky (it starts work); ink is kept for consent.

## What they see first

- **List:** two groups, _On_ and _Off_ (a waiting one first). A row is the agent that does the work
  (the first one the automation asks; a bolt when it asks none), the name, "Every weekday at 07:00 ·
  next tomorrow at 07:00" in mono, and how the last run went ("Ran today at 07:04 · 5 kept, 13
  dropped"; "Didn't work…" in flame; "Needs your OK to go on" on lime). The agent's face says the
  same: needs you, failed, working, or asleep when the automation is off. The switch is at the end.
  An automation that cannot run says so on the last line ("Needs Slack turned on", "2 things to
  fix") and has a button to fix it. Steps are not shown. Ready-made ones: one row to the editor's
  start screen.
- **Detail:** banners only when something needs attention (waiting for you, cannot run, update
  available), then the flow: **When** _Every weekday at 07:00_ at the top, and each step under it on
  one line (an agent step is the agent). _Run it now_ (and _Run with a note_ in a sheet). _State_:
  switch, next run, its chat, ready-made origin. _Recent runs_, each with a mark printed on its row.
  Last group: _Make a copy_, _Delete_ (danger, last).
- **Run:** the agent of the run, large, saying in one line how it went (working, needs you, done,
  failed, asleep for a run that was missed); the waiting question (if any) as the consent card with
  _Yes, go on_ / _No, stop_; the "what to do next" banner (if it broke); then _What happened_: the
  same flow, one line per step with its agent's state, time and cost, opening to the result in words
  (text, then a few facts, then "Show the full result"). The line is sky as far as the work got.

## Two layouts considered

1. **Table of runs with a status column** (the usual workflow tool): rejected. It reads as a SaaS
   admin page, fails at 360 px, and answers "what ran" before "did it work".
2. **A sentence, then a timeline of rows** (chosen): the same grammar as the rest of the app (rows
   printed on the page), one column at every width, the outcome first and the detail on tap.

## Choices

- **A row has a link and a switch side by side** (list). `ux.md` says a row is a link or holds a
  control, never both; the brief asks for switching from the list. They are two separate targets
  (neither inside the other), each 44 px or more. Cannot-run rows disable the switch and carry the
  fix beside it instead of letting the tap fail.
- **A run you said no to is not a failure.** "You said no", neutral tone, no "what to do next".
- **A missed run** (polvo was closed; more than 30 minutes late, so skipped) shows as _Missed_ with
  the reason. It is `status: canceled` + `missedReason`; nothing is offered but _Run it again_.
- **Stopping asks first** (it ends work that is under way); **deleting** says what goes with it
  (its chat and its runs).
- The run page **polls once a second while it is going** (the mock has no stream for automation
  runs); the detail page refreshes every two seconds while a run is going.

## Advanced

Nothing. Settings of steps, limits and the ready-made diff are the editor's. The only tucked-away
thing is "Show the full result" (the raw JSON of a step), a quiet button inside an opened step.

## States

- **List:** loading skeleton rows; error banner with _Try again_; empty = icon, "Nothing runs by
  itself yet", one sentence, _New automation_; only-off = a line saying nothing is on.
- **Detail:** skeleton; error banner; "Automation not found" if deleted. No runs: "No runs yet. Press
  Run it now to try it."; more than 6 runs: _Show all N runs_; more than 5 steps: _Show all N steps_.
- **Run:** skeleton; error banner; going (hero + Stop), waiting (question on top), done, broke,
  declined, stopped, missed. A step is pending, running, waiting, done, failed or skipped, each with
  words. A step the automation no longer has is "A step that has since been removed".
- **Phone (360 px):** one column, the hero wraps, the switch and fix button stay 44 px. A step's
  result stays beside the line, so the line is never drawn over words. **Wide:** the 720 px reading
  column.
- **Motion:** the agent of a run that is going, the one step that is working, and the "running"
  mark. Everything else is still, and all of it stops under reduced motion.

## Words (checked against `ux.md`)

_Switched on / off, run, step, Run it now, things to fix, Yes, go on, No, stop, Make a copy._ Never
node, edge, trigger (the owner sees "When"), harness, session, deploy. "Routine" appears nowhere
here: a switched-on automation "reports in your chats" (gloss in the list description). The
sentence and the schedule come from the editor's own helpers (`humanSchedule`, `stepSummary`,
`referenceNamer`) so list, detail and editor say the same thing.

## Pieces that should move to the kit

`StepItem`'s head (an expandable row: icon, title, meta lines, chevron, `aria-expanded`) and the
list row with link + switch. Both live here for now (`RunSteps.tsx`, `AutomationsPage.tsx`).
