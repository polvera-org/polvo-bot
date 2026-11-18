# Overview as an ocean office: scene and interaction design

Status: plan. Scope: the Overview place of the hero mock in `apps/www`, written so that the real
app's `/office` can grow into the same picture later. Nothing here is built yet.

The owner's brief, in short: a mini office under the sea where the octopuses work together in
your folders; who is under whom reads at a glance; who needs you and who is working is obvious;
kelp forests stand for the institutional context agents can reach. A boss's view of a company.

Every component, prop, token, route and file named below exists today unless it is marked NEW.

---

## 0. What exists, and what it already decides

- The hero mock: `AppDemo` in `apps/www/src/demos.tsx` draws `PlaceStrip`, `Roster` and a main
  pane (`apps/www/src/shell.tsx`). Overview is `OverviewStage` (rows: "Waiting for you", "Your
  team"), reached only after the visitor presses something (`taken`). While the job plays, the
  pane always shows Chats. Both files are being changed by another agent right now; this plan
  plugs into `OverviewStage` and nothing else in them.
- Pane size: `.demo__app` is `56px 264px 1fr`, max 1000px wide, `--demo-h: 596px`. The main pane
  is at most about **678 x 538** below `MockHead` (`.m-head`, 58px). Under 800px viewport the app
  is `52px 1fr` with `--demo-h: 566px`: the pane is about **274-300 x 508** on a phone, and about
  430px wide on an 800px window.
- The landing already has a hierarchy picture: `OrgDiagram` in `apps/www/src/diagrams.tsx`
  (`orgLayout`, `curve`, `.packet` with `offset-path`), copied from the app's
  `apps/web/src/routes/team/TeamPicture.tsx`. Its grammar is law here: you on top as an ink disc,
  a dotted line to Polvo, soft S-curves down to helpers, direction read from position, no
  arrowheads, an ink packet travelling down a line in use.
- Characters: `PolvoCharacter` (`spec`, `size`, `expression`, `animated`, `glyph`, `label`), via
  `Face` in `apps/www/src/mocks.tsx`. Expressions used here: `idle`, `working`, `needs`, `done`,
  `failed`, `sleeping`. Tiers by size: 45-79px draws every glyph (spinner for working); 29-44px
  only needs/done/failed; 28px and under no glyph. The engine animates on screen only and stops
  under reduced motion. Nothing new is needed from the engine.
- `StatusPill` tones: `needs`, `working`, `failed`, `done`, `quiet`; `icon={null}` under an
  avatar that already wears the glyph.
- Cast (`apps/www/src/cast.ts`): Polvo (sky), Scout (sun, glasses), Pixel (rose, beret), Quill
  (lilac, pencil), Juno (leaf, cap). Roles from `TEAM.agents` in `content.ts`: Research, Pages,
  Writing, Planning.
- The reference image (another product) is used for one idea only: a calm dark frame where the
  lead's picture says who hands what to whom. Nothing of its look is taken.

## 1. Composition

### Model

One water column. **Depth is rank.** You stand above the water. Polvo, the lead, swims in the
shallows. The agents Polvo hands work to are one band down. Their helpers are a band below that.
The seabed at the bottom is the space's shared ground, and the kelp grows out of it. Folders
are pockets in the reef (caves) that span the depths where their agents sit.

The scene is two layers in one box, as `OrgDiagram` does it:

- **SVG backdrop** (`aria-hidden`): air, waterline, water, depth contours, caves, seabed, kelp,
  lines, bubbles, lime tethers.
- **HTML layer**, absolutely placed from one pure layout function: octopuses (`Face`), their
  labels, the "waiting for you" chips, cave tabs, kelp labels. Everything you can press is HTML.

Under the scene, one ruled row: the **readout** (one or two lines of words about whatever is
hovered, focused or pinned) and the `SegmentedControl` "Picture / List".

### Desktop (pane about 678 wide; body 538 high)

```
 y   0 ┌────────────────────────────────────────────────────────────────────────┐
       │ AIR  bg            (●) You      [✋ Polvo · Publish page  ›]             │  48
  44   │~~~~~~~~~~~~~~~~~~~~~~┆~~~~~~~~~~~~~~┆~~~~~~~~~ waterline ~~~~~~~~~~~~~~~~│
       │ WATER  surface-2      ┆              ┆ (lime tether)                      │
       │                    ( POLVO 72 )    Polvo                               │  tier 1
       │                      ╱   │   ╲     LEAD                                │  120
       │                     ╱    │    ╲    [Needs you]                         │
 168   │ - - - - - - - - - -╱- - - │- - - -╲- - - - - - - - - - - - - - - - - - │  contour
       │                   ╱  ┌─▣ studio-site ─┐  ┌─▣ class-plans ──────┐      │
       │   ( SCOUT 52 )       │  ( PIXEL 52 )  │  │  ( JUNO 52 )        │      │  tier 2
       │   Scout  RESEARCH    │  Pixel  PAGES  │  │  Juno  PLANNING     │      │  132
       │   ✓ Done             │  ◌ Working     │  │  Plans the next     │      │
       │   Three prices found │  For Polvo:    │  │  steps.             │      │
 300   │ - - - - - - - - - - -│ - - - -│- - - │- └─────────────────────┘- - - │  contour
       │    ⌇        ⌇         │  ( QUILL 52 )  │              ⌇               │  tier 3
       │    ⌇kelp    ⌇kelp     │  Quill WRITING │              ⌇kelp           │  112
       │    ⌇        ⌇         └────────────────┘              ⌇               │
 412   │▁▁▁▁⌇▁▁▁▁▁▁▁▁⌇▁▁▁▁▁▁▁▁▁ SEABED surface ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁⌇▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁│
       │  MEMORY 5    SKILLS 3                           CONNECTIONS 5          │  80
       │  ○○○○○       ○○○                                 ○○○○○                  │
 492   ├─────────────────────────────────────────────────────────────────────────┤
       │ readout: Pixel works in studio-site for Polvo: build a one-page …  [Picture|List] │  46
 538   └─────────────────────────────────────────────────────────────────────────┘
```

Regions, top to bottom (heights at 538): air 48 (waterline at 44), tier 1 120, tier 2 132,
tier 3 112, seabed 80, readout 46. Horizontal anchors as fractions of the pane width W:

| Thing | x (centre) | Size |
| --- | --- | --- |
| You (ink disc, `you` icon) | 0.50 W | 32px |
| "Waiting for you" chips | start at 0.50 W + 32, run right | `--polvo-control-h-sm` (34px) |
| Polvo | 0.50 W | 72px, label to its right |
| Scout (open water, no folder) | 0.16 W | 52px, label under |
| Cave `studio-site` (Pixel, Quill) | 0.36-0.64 W, tier 2 top to tier 3 bottom | radius 24 |
| Cave `class-plans` (Juno) | 0.68-0.97 W, tier 2 only | radius 24 |
| Kelp: Memory, Skills | 0.09 W, 0.27 W | fronds 150px tall |
| Kelp: Connections | 0.82 W | fronds 150px tall |

Labels under a tier 2/3 octopus are at most 150px wide: name (Figtree 700, 14px) and role
(mono label, `.polvo-label` style) on one line, then the pill, then one line of what it does
(13px, `--polvo-text-muted`, clamped to 2 lines).

### Compact (pane under 560px wide: phones and narrow windows)

```
┌──────────────────────────────────┐
│ (●) You   [✋ Publish page ›]     │ air 44
│~~~~~~~~~~~┆~~~~~┆~~~~~~~~~~~~~~~~│
│           ( POLVO 56 )           │ tier 1 96
│        Polvo  [Needs you]        │
│- - - - ╱- - - -│- - - -╲- - - - -│
│ (SC 46) ┌▣ studio┐ ┌▣ plans─┐    │ tier 2 124
│ Scout   │(PX 46) │ │(JU 46) │    │
│ ✓ Done  │Pixel   │ │Juno    │    │
│         │◌ Work  │ └────────┘    │
│- - - - -│- - - - │- - - - - - - -│
│   ⌇  ⌇  │(QU 46) │       ⌇       │ tier 3 104
│   ⌇  ⌇  └────────┘       ⌇       │
│▁▁▁⌇▁▁⌇▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁⌇▁▁▁▁▁▁▁│ seabed 60
│ Memory 5 · Skills 3 · Conn. 5    │
├──────────────────────────────────┤
│ readout (2 lines)   [Pic|List]   │ 52
└──────────────────────────────────┘
```

Total 480 of about 508. Changes from desktop: avatars 56 (Polvo) and 46 (team; 46 keeps the
mid tier, so "working" keeps its spinner); the one line of what an agent does is dropped from
the picture (it is in the readout and in List); Polvo's label sits under it; chips show the
action only ("Publish page"), the agent is in the accessible name; cave tabs show the folder name
truncated with an ellipsis at 10 characters; kelp reach faces become a count. If the measured
height still does not fit, `.demo__body` scrolls (it already is `polvo-scroll`); nothing is cut.

Two layouts, chosen by measured pane width (`useWidth`): **wide** at 560px and up, **compact**
below. Same pattern as `orgLayout` (`narrow = width < 560`).

## 2. Hierarchy: depth bands with lines

**Chosen:** rank is depth. Each tier sits in its own band of the water column, divided by a
dashed contour. Lines are `OrgDiagram`'s: a dotted ink line from You to Polvo, and S-curves
(`curve()` from `diagrams.tsx`) from one fan point under each agent to the helpers it can ask.
Tiers come from the same rule the app uses (`arrange` in `apps/web/src/routes/team/model.ts`:
the longest chain of askers above each agent), so the real app gets the same picture from its
real data.

**Rejected: desks grouped by lead** (pods: Polvo's desk cluster, Pixel's cluster). Groups say who
sits together, not who answers to whom; an agent that two leads can ask has no single pod; and
the folders want to be the grouping (section 4). Using space for rank and caves for folders keeps
one meaning per dimension: up and down is rank, a cave is a folder.

**The cast's team in this scene** (NEW data for the page; the lines are real catalog lines from
`apps/web/src/mock/fixtures/team.ts`, "Pixel asks Quill for page copy"):

```
                You                       above the water
                 ┆
               Polvo                      tier 1: the lead
         ╱       │        ╲
     Scout     Pixel      Juno           tier 2: asked by Polvo
                 │
               Quill                      tier 3: asked by Pixel
```

Edges: `polvo>scout`, `polvo>pixel`, `polvo>juno`, `pixel>quill`. Open question 3 covers whether
Polvo also keeps a line to Quill (the Team section's picture draws four under Polvo).

Owner-to-agent lines: only You to Polvo is drawn. Every agent is in your chats, and five dotted
lines from the surface would bury the rank lines. "You can also chat with any of them" is said in
the readout for each agent and in List.

## 3. State at a glance

The colour jobs, strictly. Each state has four signals: the engine's face and glyph, a pill or
words, a place in the scene, and (for two of them) a mark in the water.

| State | Source in the mock | Face (`expression`) | Words | Water mark |
| --- | --- | --- | --- | --- |
| Working | `HelperState` / `DemoView` | `working` (spinner) | `StatusPill tone="working"` "Working", then "For Polvo: <task>" | sky bubbles rise from it; the line from its asker is thick sky with an ink packet on hand-off |
| Needs you | `DemoView.polvo === "needs"` | `needs` (lime alert) | `StatusPill tone="needs" icon={null}` "Needs you" | a dotted lime tether straight up to the waterline, ending at its chip in the air: the thing it waits for |
| Failed | not in the default story | `failed` (flame cross) | `StatusPill tone="failed"` "Couldn't finish its last task" (the app's words, `presenceOf`) | none; nothing moves near it |
| Done | `HelperState "done"` | `done` (check) | `StatusPill tone="done"` "Done", then the result line ("Three prices found, each with its source.") | the packet goes back up its line once |
| Idle | default | `idle` | no pill; its job line, muted ("Plans the next steps.") | none |
| Paused | not in the default story | `sleeping` | `StatusPill tone="quiet"` "Paused" | none |

What waits on the owner is said exactly, in the air above the water: one chip per pending ask,
lime fill with the rim (`box-shadow: 0 0 0 1.5px var(--polvo-lime-line)`), hand icon (`hand`),
"<Agent> · <action>" ("Polvo · Publish page"). Its accessible name carries the summary
(`DEMO.approval.summary`). More than two asks: the first two and a "+N" chip that opens List.

Text next to each octopus: name, role (mono), the pill, one line of what it does now. Colour is
never alone: the glyph, the word, the bubble or tether, and the chip in the air all say it.

## 4. Folders: caves in the reef

A folder is a **cave**: a flat pocket in the water (fill `--polvo-bg`, radius 24, no edge) with
a tab on its top-left corner, like a folder's tab, holding the `folder` icon (NEW in `icons.tsx`:
`FolderIcon`) and the name in mono. The tab is the cave's button.

- **Placement.** An agent sits in the cave of its default folder (`defaultWorkspaceId` in the
  app). An agent with no folder swims in open water: in the app a chat with no folder runs in a
  scratch copy, and the readout says so ("Scout works in a scratch copy, not in a folder").
  Polvo has no default folder in this cast and stays in the shallows.
- **Working in it.** A working agent in a cave shows bubbles rising inside the cave, and its line
  says "in studio-site" in the readout. The cave itself never turns sky: the work is the
  octopus's, not the folder's.
- **Two in one folder.** Both sit in the same cave; the cave spans their tiers (Pixel tier 2,
  Quill tier 3). The tab says how many are in it now when more than one works: "studio-site · 2
  at work" (mono, `--polvo-text-subtle`).
- **Hand-off.** The asker's curve to the helper turns thick sky (3px); an ink `.packet` travels
  down it once (1.1s, the existing `travel` keyframes); the helper turns `working` with "For
  Pixel: <task>". When the helper finishes, the packet travels back up and the line returns to
  its idle stroke. Inside one cave the curve stays inside the cave; it is the only line drawn
  over a cave.

Folders of the cast (NEW, made up like the rest of the job): `studio-site` (the studio's
website; Pixel and Quill work here; Polvo can use it) and `class-plans` (Juno). Each cave's
readout lists who works there now and who may use it.

## 5. Kelp: what the team can reach

Three stands, one per kind of context the app really has. Each grows from the seabed; its label
sits at the root; under the label, the faces of the agents that can reach it (20px `Face`,
decorative) or, in compact, a count.

| Stand | Icon | Blades (shown in the readout and List) | Reach | Real source |
| --- | --- | --- | --- | --- |
| Memory | `learn` (Notebook) | "Each agent's own notes" | all five, each its own part | engine: one directory per agent in the space's memory repo (`ensureMemory` in `packages/workspaces/src/workspaces.ts`); no API or screen yet |
| Skills | `skill` (NEW, `PuzzlePieceIcon`) | "Build a page", "Find sources", "House voice" | Pixel, Scout, Quill | `AgentDto.skills` and `skillSchema` (`packages/shared/src/skills.ts`) |
| Connections | `plug` (NEW, `PlugIcon`) | "Web search", "GitHub", "Slack" | all five (web search), GitHub: Pixel, Slack: Quill | `AgentDto.credentialIds` and the credentials list; web search is built in |

Folders are context too, but they are the caves, not kelp.

Legibility rules:

- A stand is a few long blades (3-5, one per item, up to 5 drawn), so a stand's size says how
  much is in it. No decorative kelp: every stand on screen is a real source with a label.
- Hover or focus an octopus: stands it cannot reach drop to `opacity: 0.32`. Hover or focus a
  stand: octopuses that cannot reach it drop to `opacity: 0.32`, and the readout names who can.
  A pinned stand (click) keeps that until it is pressed again or Escape.
- Kelp never connects to agents with lines. Reach is the face row at the root and the dimming.

## 6. An ocean in direction A

Flat fills, line work and pattern only. No gradient, no shadow, no blur, no opacity on fills for
"depth". Every value is an existing token:

| What | Token | Light | Dark |
| --- | --- | --- | --- |
| Air above the water | `--polvo-bg` | `#f1faee` | `#252422` |
| Water (one flat fill for all tiers) | `--polvo-surface-2` | `#e4efe0` | `#1b1a19` |
| Waterline (a wave path, 1.5px) | `--polvo-border-strong` | `#7f8a7c` | `#7a7872` |
| Depth contours (dashed 4 6, 1px) | `--polvo-border` | `#cfdacb` | `#44423e` |
| Caves (folders) | `--polvo-bg` | `#f1faee` | `#252422` |
| Seabed | `--polvo-surface` | `#fbfef9` | `#302f2c` |
| Sand (dot pattern, `<pattern>` of 1.5px dots every 10px) | `--polvo-border` | | |
| Kelp blades: fill / edge (2px) | `--polvo-surface` / `--polvo-border-strong` | | |
| Idle lines (1.5px) | `--polvo-border-strong` | | |
| You to Polvo (dotted 1.5px) and the You disc | `--polvo-solid`, `--polvo-on-solid` | | |
| Line in use (3px) | `--polvo-sky` | | |
| Packet | `--polvo-solid` (existing `.packet`) | | |
| Bubbles (circles, 1.5px stroke, no fill) | `--polvo-sky-text` | `#0a6f84` | `#48cae4` |
| Needs-you tether (dotted 2px) | `--polvo-lime-line` | | |
| Ask chip | `--polvo-lime` + `--polvo-on-lime`, rim `--polvo-lime-line` | | |
| Words | `--polvo-text`, `--polvo-text-muted`, labels `--polvo-text-subtle` | | |

Why this reads as depth in both themes: `surface-2` "sinks under the page" in both, so the
water is darker than the air in light and in dark, and caves and seabed (bg, surface) lift out of
it the same way. Contrast of every ink on `surface-2` is already asserted (`test/contrast.test.ts`
in `packages/ui`).

How the four colours keep their jobs:

- The water is **not** sky. Sky in the scene is only Polvo's body, lines in use, bubbles and
  "Working" words, and bubbles rise only from an agent that works. A still sea has no sky in it
  except Polvo.
- Lime appears only where something waits on you: chip, tether, glyph, pill.
- Flame appears only on a failed agent.
- Kelp is not green. A green kelp would also collide with Juno's leaf crayon and read as an
  agent.

New token: **none.** The risk is that a pale sage water reads as a panel, not a sea; the shapes
(waterline, kelp, bubbles, sand, caves) carry the ocean. Open question 1 names the one token to
add if the owner disagrees after seeing it.

Rejected: light shafts (would need gradients or translucent fills), fish (decoration that says
nothing), a coloured water band per tier (four new tokens for one meaning lines already give).

## 7. Motion

| What | How | Duration, easing | When |
| --- | --- | --- | --- |
| Kelp sway | `transform: rotate(±2.5deg)` on each stand's `<g>`, `transform-origin` at the root | 7s, `ease-in-out`, `alternate infinite`, stands offset by 1.3s | always (motion on) |
| Bubbles | 3 circles per working agent: `translateY(-36px)` and `opacity 1 → 0` | 2.4s, `linear`, infinite, 0.8s apart | only while that agent works |
| Packet | existing `.packet` / `travel` on `offset-path` | 1.1s, `cubic-bezier(0.45, 0, 0.3, 1)` | once per hand-off and per return |
| Waterline | `translateX(-wavelength)` of a path twice as wide as the pane | 14s, `linear`, infinite | always (motion on) |
| Octopuses | the engine's own (breathing, working) | engine | engine rules |
| Dimming for reach | `opacity` | 160ms, `ease-out` | on hover, focus, pin |

Budget: transforms and opacity only (plus the existing `offset-distance`); about 3 + 9 + 1 CSS
animations at most; no canvas, no animation library, no JS frame loop besides the engine's. The
SVG backdrop has no filters and no masks. Everything pauses when the scene is off screen:
`useInView` sets `data-paused`, and CSS sets `animation-play-state: paused`.

Reduced motion (`usePolvoMotion()` false, which follows the page's motion control and
`prefers-reduced-motion`): no sway, no waterline drift, no packets; each working agent keeps two
**still** bubbles above its head so the mark stays; lines in use stay thick sky. The engine holds
each face still with its state.

## 8. Interaction

| Target | Hover / focus | Press (click, Enter, Space) |
| --- | --- | --- |
| Ask chip in the air | readout: "Polvo asks you: Version 1 of class-prices goes live …" | opens Polvo's chat, where the `AskCard` waits (`onOpen("polvo")`) |
| An octopus | its lines thicken (1.5 → 2.5px), stands it cannot reach dim, readout gives its sentence | opens its chat (`onOpen(who)`), as a tap does on the app's `/office` |
| A cave tab | the cave gets `--polvo-hover-overlay`; readout: who works there now, who may use it | pins the readout and the cave gets a 1.5px `--polvo-text` edge; press again or Escape to unpin |
| A kelp label | octopuses that cannot reach it dim; readout lists the blades and who can reach | pins, as a cave |
| Picture / List | | swaps the scene for the List (the current `OverviewStage` rows) |

No detail card, popover or tooltip: the readout is printed on the page under a hairline, and it
is `aria-live="polite"`. A pinned cave or stand and a hovered one must still look different in
both themes (edge vs overlay; check it in the browser).

Keyboard: the scene is **one tab stop** with a roving `tabIndex`, as `PlaceStrip` does: arrow keys
move in reading order, Home and End jump to the ends. Order: ask chips, Polvo, tier 2 left to
right, tier 3, cave tabs left to right, kelp left to right. Focus shows `--polvo-focus-ring`. Tab
then goes to the Picture / List switch.

Accessible names (each item is a `<button>` with `aria-label`):

- Octopus: "Pixel, pages. Working in studio-site for Polvo: build a one-page price comparison.
  Polvo asks Pixel; Pixel can ask Quill. Open the chat."
- Chip: "Polvo needs your OK: publish page. Version 1 of class-prices goes live …"
- Cave: "Folder studio-site. Working here now: Pixel and Quill. Pixel, Quill and Polvo can use it."
- Kelp: "Skills: Build a page, Find sources, House voice. Pixel, Scout and Quill can use them."

The scene's wrapper is `role="group"` with `aria-label="Your office, as a picture"` and starts
with a visually hidden sentence of the hierarchy: "You lead Polvo. Polvo asks Scout, Pixel and
Juno. Pixel asks Quill." The SVG is `aria-hidden`. **List** is the full text alternative, always
one press away: the existing "Waiting for you" and "Your team" rows, plus two NEW groups,
"Folders" and "What they can reach", as plain rows (`demo__lines`). The choice is remembered for
the page session only (React state), not stored.

## 9. The scripted story

The scene draws from `DemoView` only, through one pure function (section 11), so it can never
say something the chat does not.

**If the visitor opens Overview** (today's only way in): the job is held at "ask". In five
seconds they see: a lime chip in the air, "Polvo · Publish page", with a tether down to Polvo
(the boss sees what waits on them, on top); bubbles in `studio-site` from Pixel at work; Scout
"Done" in open water; Juno idle in `class-plans`; Quill under Pixel; kelp swaying on the seabed.
After an Allow, Polvo is `done`, Pixel `done`, the chip is gone and the air says "Nothing waits on
you." (`OVERVIEW.nothing`).

**Recommended timed beats** (open question 2), inside the existing "The team works" beat:

| Step (`DEMO_STEPS`) | Pane | What the scene does |
| --- | --- | --- |
| `handoff` (1.9s → 2.4s) | the script opens Overview; the strip marks it | packets go down Polvo→Scout and Polvo→Pixel; both turn `working`, bubbles start |
| `scout` (2.0s → 2.6s) | Overview | Scout `done`, its packet goes back up; Pixel hands to Quill: packet down Pixel→Quill, Quill `working` "For Pixel: two lines for the page" (open question 3) |
| `ask` | back to Chats | the approval appears in Polvo's chat, as today |

Both new lengths stay under the 6s limit `apps/www/test/script.test.ts` asserts.

## 10. What this means for the real app

The scene may only show facts the app has or plausibly will. Each fact and its source:

| Fact | Source today | Status |
| --- | --- | --- |
| Name, job, look | `AgentDto.name`, `job`, `agentSeed()` (`apps/web/src/lib/agents.ts`) | exists |
| Who can ask whom, tiers | `DelegationEdgeDto` (`useEdges`), `buildTeam().tiers`, `helpersOf` | exists |
| The lead | `AgentDto.canLead`; one agent alone on top (team `DESIGN.md`) | exists |
| You talk to it directly | `AgentDto.directChat` | exists |
| Working / needs you / failed / paused / idle | `presenceOf(thread.state, readiness.status)` via `useLiveOf` | exists |
| Working for whom, runs, queue | `OfficeAgentDto.workingFor`, `running`, `waiting` (`GET /api/office`) | exists |
| Line in use | `DelegationEdgeDto.inUse`, `buildTeam().inUse` | exists |
| "2 of 4 running" | `OfficeDto.capacity`, `slotWords` | exists |
| What waits on you, exactly | `GET /approvals?status=pending` (`apps/web/src/api/chat.ts`): `action`, `summary`, `threadId` → agent | exists |
| One line of the current task | a child chat's `title`; not in `OfficeAgentDto` | **NEW** field, e.g. `task: string \| null` |
| Folders an agent may use | `AgentDto.defaultWorkspaceId`, `workspaceIds`; `WorkspaceDto.name` | exists |
| Folder a run is in now | `SessionDto.workspaceId`; not in `OfficeAgentDto` | **NEW** field, e.g. `workspaceIds: string[]` |
| Skills each agent has | `AgentDto.skills`, skills list | exists |
| Connections each agent has | `AgentDto.credentialIds`, credentials list | exists |
| Memory | per-agent directory in the engine; no API | **NEW** (say it exists, and how many notes) |

Staged path for `/office` (`apps/web/src/routes/office/OfficePage.tsx`, which today draws
`TeamPicture readOnly` and `TeamSentences`):

1. **Static water column.** The same scene drawn from `buildTeam` (tiers, lines), with the
   states `useLiveOf` already gives. No folders, no kelp. Replaces `TeamPicture` on `/office`
   only; `/team` keeps the editor.
2. **Live work.** Bubbles, packets and "for <asker>" from `GET /api/office`; ask chips from
   pending approvals; the NEW `task` line.
3. **Folders.** Caves from `defaultWorkspaceId`; "in <folder> now" from the NEW `workspaceIds`.
4. **Kelp.** Skills and Connections from the agents; Memory once the engine reports it.

The scene component should therefore take plain data (section 11's types), not `DemoView`, so
the app can feed it later. It stays in `apps/www` until stage 1; moving it to `@polvo/ui` is that
stage's job, not this one.

## 11. Implementation in `apps/www`

### Files

| File | Change |
| --- | --- |
| `apps/www/src/office.tsx` | NEW. `OfficeScene` (backdrop SVG + HTML layer + readout + switch), `officeLayout(width, scene)` pure, `Kelp`, `Cave`, `Bubbles`. Reuses `curve` and the `.packet` from `diagrams.tsx`, `Face` from `mocks.tsx`, `useWidth`/`useInView` from `hooks.ts` |
| `apps/www/src/script.ts` | add `officeView(view: DemoView): OfficeView` (pure), and the Quill state if question 3 is yes |
| `apps/www/src/content.ts` | add `OFFICE`: edges, folders, kelp, words (readout sentences, list group titles, "Picture", "List", "Your office, as a picture") |
| `apps/www/src/shell.tsx` | `OverviewStage` renders `OfficeScene`, with its current rows as the List view |
| `apps/www/src/demos.tsx` | only if question 2 is yes: the script picks the place per step |
| `apps/www/src/icons.tsx` | add `folder` (`FolderIcon`), `skill` (`PuzzlePieceIcon`), `plug` (`PlugIcon`) |
| `apps/www/src/www.css` | NEW section `/* Overview: the office under the water */`, classes `.office*`; tokens only (`apps/www/test/tokens.test.ts`) |
| `apps/www/test/office.test.tsx` | NEW: layout and view tests (below) |

`shell.tsx`, `demos.tsx`, `content.ts`, `icons.tsx` and `www.css` have uncommitted work by
another agent. Start after that work is committed; then all steps below are serial (they share
`content.ts` and `www.css`).

### Data

```ts
// content.ts (static: who, where, what they reach)
export type FolderId = "studio-site" | "class-plans";
export type KelpId = "memory" | "skills" | "connections";

export interface OfficeFolder { id: FolderId; name: string; uses: readonly CastId[] }
export interface OfficeKelp {
  id: KelpId;
  name: string;
  icon: IconName;
  blades: readonly { name: string; reach: readonly CastId[] }[];
}
export interface OfficeMember {
  who: CastId;
  role: string;                 // TEAM.agents role; "Lead" for Polvo
  folder: FolderId | null;      // default folder; null: open water (scratch copy)
}

// script.ts (dynamic: what the job is doing)
export type OfficeState = "idle" | "working" | "needs" | "done" | "failed" | "paused";
export interface OfficeAgentView extends OfficeMember {
  state: OfficeState;
  line: string;                 // one line of what it does now
  forWhom: CastId | null;       // asker while working
}
export interface OfficeView {
  agents: readonly OfficeAgentView[];
  lines: readonly { from: CastId; to: CastId; inUse: boolean; packet: "none" | "down" | "up" }[];
  asks: readonly { who: CastId; action: string; summary: string }[];
}
export function officeView(view: DemoView): OfficeView;
```

`OfficeState` maps to `PolvoExpression` (`paused` → `sleeping`) and to `StatusPill` tone in one
table in `office.tsx`. Tiers are computed from `lines` by the same rule as the app's `arrange`;
with this cast that is a three-line function, not a port.

SVG: air, water, waterline, contours, caves, seabed and sand, kelp, lines, bubbles, tethers.
HTML: octopuses, labels, pills, chips, cave tabs, kelp labels and reach faces, readout, switch.

Size estimate: `office.tsx` about 350 lines, `officeView` about 60, CSS about 180, content
about 70, tests about 150. No new dependency. Gzipped JS cost under 4 KB.

### Build order, each with its checks

Every step is checked in `agent-browser` at `http://localhost:4400`, light and dark, at 1280px
and at 375px wide, with the keyboard, and with reduced motion on, unless the step says otherwise.
`pnpm --filter @polvo/www test`, `typecheck` and `build` pass after each.

1. **Data and view.** `OFFICE` in `content.ts`, `officeView` in `script.ts`, unit tests: at `ask`
   exactly one ask (Polvo) and Pixel working; at `result` no asks; a working agent always has a
   `forWhom`; tiers are Polvo 1, Scout/Pixel/Juno 2, Quill 3. No browser check.
2. **Layout function.** `officeLayout(width, view)`: tests that nothing overlaps at 274, 430 and
   678px (label boxes, caves, kelp roots, chips), and that wide/compact switch at 560.
3. **Still water.** Backdrop SVG and HTML layer, no motion, no interaction: air, water,
   contours, caves, seabed, kelp, octopuses, labels, lines. Check both themes and both widths
   by eye against the sketches; check no colour value outside `tokens.css`.
4. **States.** Pills, tethers, ask chips, still bubbles; a test fixture renders every
   `OfficeState` once (including failed and paused) so each is seen, though the story uses four.
5. **Motion.** Sway, bubbles, waterline, packets; paused off screen; reduced motion leaves the
   still bubbles and thick lines. Check CPU in the browser's performance panel: no layout or
   paint per frame outside the animated groups.
6. **Interaction.** Roving focus, readout, pinning, dimming, chips and octopuses open chats,
   Picture / List. Tests in `App.demo.test.tsx`: arrow keys move focus in order; Enter on Pixel
   opens Pixel's chat; Enter on the chip opens Polvo's chat with `demo-approval` present; List
   shows every fact the picture shows.
7. **Story beats** (if question 2 is yes). Script tests: Overview is open only at `handoff` and
   `scout`; step lengths stay at or under 6s; the strip's `aria-current` follows.

### Where it is most likely to look bad, and how to judge

1. **Light water reads as a grey-green panel.** Judge at 100% zoom in light: does the top third
   read as "surface", the bottom as "seabed", without the labels? If not, the waterline and
   sand pattern are too faint before the water colour is wrong; thicken those first. Only then
   consider question 1.
2. **Compact tier 2.** Three 46px octopuses, two caves and labels in about 274px. Judge at 360
   and 375px: no label touches a cave edge, no name breaks inside a word, the cave tab is
   legible. If it fails, Juno moves into tier 2's right edge without a cave and the readout
   names its folder.
3. **Too much going on at once.** Bubbles, sway, waterline, packets and the engine together.
   Judge by watching for ten seconds at `handoff`: the eye should land on the lime chip first
   and the moving lines second. If kelp pulls the eye, halve its sway before cutting anything
   else.

## 12. Open questions for the owner

1. **Should the water have its own colour?** Recommended: **no new token**; water is
   `--polvo-surface-2`. If, after seeing it, it does not read as sea: add NEW `--polvo-water`,
   light `#dcebe6`, dark `#1d2426` (a cool tone near the paper family, not sky, so "sky = work"
   holds), with its AA check added to `packages/ui/test/contrast.test.ts`.
2. **Should the playing job visit Overview on its own** during "The team works" (section 9)?
   Recommended: **yes**. Otherwise a visitor who never clicks never sees the office.
3. **Quill under Pixel only?** Recommended: **yes**, lines `pixel>quill` and no `polvo>quill`,
   plus a short beat where Pixel hands copy to Quill. It is the only way the page shows a sub-team.
   The Team section's picture (four under Polvo) should get the same line later for consistency;
   that is outside this plan.
4. **Show a failure in the default story?** Recommended: **no.** The hero shows a job that goes
   right; the failed state is built and checked through a fixture, and the caption can say
   "failed work shows in flame".
