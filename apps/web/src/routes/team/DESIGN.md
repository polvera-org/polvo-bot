# Who can ask whom: `/team`

## Who, and what for

The owner, a few times in the life of a space: "which of my agents may hand work to which?" They come from
Settings › Who can ask whom, from an agent's editor ("Who it can hand work to"), or from a link with
`?agent=<id>`, which opens that agent at once. Most visits are one change: let Iza ask Mila, or stop it.

**Primary action:** "Add a helper" (a floating button on a phone, in the bar otherwise). It opens the same sheet
as tapping an agent, starting with "Who needs a helper?". The real gesture is the tap on an agent.

## What they see first

The org diagram from the landing page (`apps/www/src/diagrams/OrgDiagram.tsx`, `OrgDiagram`), drawn from the real team and
printed on the page: no boxes. You sit on top as a small ink disc ("You"), with a dotted line to every agent you
talk to in your chats. Each agent is its engine-drawn octopus (`AgentAvatar`) with its name, placed **below
everyone who can ask it**: direction reads from position, so there are no arrowheads to squint at. Sky curves fan
out from one point under an agent to each helper it can ask. One agent alone on top is the lead and is drawn
large, like Polvo on the landing page. The layout is automatic (`placeTeam`: rows by the longest chain of askers
above each agent, ordered so lines cross as little as they can) and the same team always draws the same way.
Nobody drags anything into place.

Each octopus wears what it is doing right now, when the app knows (its chat's state and whether it can work):
working, needs you, failed, paused. The same is a word under its name, in the state's colour: sky words for
work in motion, a lime fill for "Needs you", flame words for a failure. A helper at work for another agent says
"for Iza", its curve is the thickest and a small ink packet travels down it (no packet under reduced motion; the
thick line stays). An agent that is not in the owner's chats says "helper only", quietly.

Hover or focus an agent and its curves thicken; the agent whose sheet is open is filled (sky tint), and hover
stays an overlay on top of that fill.

Under the picture, "How handing work over works" in three rows, using the team's own names for the first one:
you see every hand-off in the asking agent's chat; a helper never gets more access than the agent that asked;
one helper at a time, no circles, at most three hand-offs in a row.

## The one gesture

Tap an agent → a sheet: its octopus, "Iza can ask Noor and Mila for help.", "No other agent asks Iza. You talk to it in your chats.", then
"Iza can ask" (each helper with its job line and a remove button) with "Add a helper" last, then "Who can ask
Iza" (also removable). "Add a helper" swaps the sheet's content for the picker (a sheet never opens a sheet):
every other agent with its avatar and job line; a tap adds (it turns selected, the octopus smiles), a second tap
removes. What the engine would refuse is shown before anyone tries: the row is disabled and its job line is
replaced by the reason, "Mila can already ask Iza. That would let them pass work in a circle." or "That would
make a chain of four hand-offs: … Work can be handed on at most 3 times in a row, so the last one could never be
asked." Removing a line in use is refused with "Mila is working on something Iza handed over. You can change
this once it's done."

Every change applies at once (optimistic, `PUT /team/edges`), says so in a toast ("Iza can now ask Mila.") with
**Undo**, and puts the picture back if the API refuses. **Accelerator:** on a wide screen with a mouse, drag from
one agent onto another; the target lights up, and dropping is the same "add" with the same refusals.

**Delight:** the two octopuses just joined smile for a moment and their new curve is drawn thick.

## Starting points (the bar's "…" menu)

- **Use the suggested team…** when the bundled agents (Iza, Noor, Mila…) are in the space and their catalog
  lines are not all set. Also offered by a banner. The sheet shows the shape agent by agent with the catalog's
  reason for each helper ("The main agent asks the researcher to look something up or check a fact."), marks what is already set, says how
  many helpers it adds and that the owner's own lines stay. If it would clash with the owner's lines (a circle),
  it says so and does nothing.
- **Clear all…** asks first (`ConfirmDialog`), keeps any line in use, and still offers Undo.
- "Everyone can ask everyone" is deliberately not offered: it is a circle by construction.

## States

| State                    | What shows                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Loading                  | Skeleton rows, no spinner                                                                                      |
| Error                    | A banner with Try again, the frame stays                                                                       |
| No agents                | "No agents yet", one line on what this screen is for, New agent                                                |
| One agent                | Its octopus: "Iza is on its own for now. Add another agent and Iza can hand it work…", New agent             |
| Several, no lines        | Everyone on one row under you; banner "Nobody hands work to anyone yet" with Add a helper                      |
| Suggested team available | Banner "Your ready-made agents come with a suggested team", See it                                             |
| Helper only              | "helper only" under the name; the sheet says it is not in the chats; with no askers, that it has nothing to do |
| In use                   | Working face, "for Iza", the thickest curve with a packet travelling down; removal refused with the reason     |
| Needs you / failed       | The octopus's face and glyph, and a word under its name: "Needs you" on lime, "Can't start" in flame           |
| One agent on top         | It is the lead: drawn large in the middle, a straight dotted line from you                                     |
| Many agents              | A row that does not fit wraps onto a second row of the same tier                                               |
| Phone (360 px)           | The same picture, smaller: 54 px octopuses, four across, names on up to two lines, no horizontal scroll        |
| Every width              | Picture by default, "Picture / List" switch remembered per browser. The list: each agent with "Can ask" + names |

Keyboard: every agent in the picture is a button in reading order (top row first); Enter opens it; the picker and
every remove are buttons; the sheet traps focus and gives it back. Screen readers hear each agent's full sentence
as its name, and a hidden list "Who can ask whom, in words" carries the picture's content.

## Words

"can ask", "hand work to", "helper", "hand-off", "in a circle", "helper only", "chat". Never edge, node, graph,
delegation or depth. No exclamation marks.

## Layouts considered

1. **A node editor** (`@xyflow/react`, free placement, handles to draw wires). Rejected: it is the "basic SaaS"
   look the owner dislikes, it makes the owner do layout work, and it has no answer at 360 px.
2. **A matrix** (agents × agents, tick who may ask whom). Exact but unreadable past five agents and cold.
3. **Chosen: the org diagram** with automatic layout, plus the same data as a list. Direction comes from
   position, one tap opens one sentence and one picker. The phone used to get only the list; since the landing
   page's diagram reads at 280 px, the phone now gets the picture too, and the list is one tap away.

## Demo data only

"Demo states" at the bottom: add the eight ready-made agents (so the suggested team can be tried), pretend a
helper is working for the agent that asked (two minutes), stop pretending. A real hand-off also works: in polvera,
ask Lesson Writer to "research" something; its line to Researcher shows in use while the helper works.
