# Overview mockups: the ocean office

Two standalone HTML mockups of the Overview scene, for the owner to choose between. Open
`http://localhost:4400/mockups/` (Vite serves this folder) or the files directly.

- `overview-a.html`: isometric reef office (2.5D diorama).
- `overview-b.html`: side-view living diorama (four parallax layers).

Each file is self-contained: inline CSS and JS, no CDN, no build step. URL parameters for
reviewing: `?scen=calm|needs|failed|night`, `?theme=light|dark`, `?still=1` (same as "reduce
motion").

## What both share

- **The cast is the real drawing.** The octopuses are not re-drawn by hand: their paths were
  exported from `packages/ui` (`polvoStillFrame`, tier `full`) for Polvo, Scout, Pixel, Quill and
  Juno in five states, and embedded as JSON. Head shapes, eyes, mouths, colours, accessories and
  the state glyphs (lime alert, flame cross, zz) are the engine's.
  Two additions for the scene: a soft highlight and underside shade over the body, and a shadow
  on the floor. One deviation: the "working" state uses the engine's typing pose with the resting
  face (dot eyes, smile). The engine's own working face (narrowed eyes, tight mouth) read as
  dozing at 90 px in a scene; work is said by the lit screen, the bubbles and the typing motion.
- **Reading order**, and the weight that carries it:
  1. Who needs me: lime glow, lime ring on the floor, a waving octopus, and a lime object at the
     surface next to the boat. Nothing else in the scene is lime.
  2. Who is working, where: lit sky screen, bubbles, typing motion; lit rooms.
  3. Structure: height. Boat, then Polvo on the highest point, then the team, then Quill one
     floor under Pixel.
  4. Context: kelp on the seabed, the lowest and quietest thing.
- **Details on demand.** Hover, focus or click an octopus, a place, a kelp stand or the boat:
  one small tooltip (name, role, state, one line, who it is under, which folder). Hovering an
  agent dims the kelp it cannot reach; hovering a kelp stand dims the agents that cannot reach
  it; hovering a place dims who is not there. Click pins and makes the octopus hop with a burst
  of bubbles; Escape clears.
- **UI inside the scene:** one status chip (top left). Pressing it walks through whoever needs
  you or failed. Folder names are written small on the wall or sign, as part of the world.
- **Light and dark:** day water and night water, from `prefers-color-scheme` and the toggle.
- **Motion:** CSS transforms and opacity, plus a few Web Animations. Everything pauses when the
  tab is hidden. Under "reduce motion" nothing moves and every state still shows (pose, glyph,
  glow, ring, buoy or lantern, screen colour).
- **Keyboard:** 13 tab stops (5 octopuses, 4 places, 3 kelp stands, the boat), each a button
  with an accessible name that carries the tooltip's facts. Focus draws a dashed white ring.
- **390 px:** under 560 px of frame width the scene is rebuilt in a portrait layout (440 x 760
  units) instead of being scaled down: same structure, three team places across, Quill below,
  kelp along the bottom. Octopuses are about 55 to 75 px on a phone.
- **Scenarios** (mock controls under the dashed line): calm, two things need you (Pixel and
  Juno), one failed (Quill), night and idle.

## A. Isometric reef office

**Idea.** A cutaway office built on rock pillars, seen from three quarters like a management
game. Height is rank and every folder is a room with a paper floor and a folder-tab wall.

| Requirement | How |
| --- | --- |
| Hierarchy | Your boat at the surface; a rope down to Polvo on the tallest rock, in a shell seat; stepping stones down to three team ledges; Quill on a lower floor cut into Pixel's rock. No org lines. |
| State | Needs you: lime glow and ring, waving, and a lime buoy with a flag at the surface tied to that octopus by a dotted lime line. Working: sky screen, bubbles. Failed: flame glow, ring and screen, ink puffs, the engine's worried face. Asleep: zz, slumped, lantern off. |
| Folders | Rooms with paper floor, two back walls, a folder tab with the name, a poster that hints at the work. `studio-site` is one room on two floors: Pixel above, Quill below. Scout's ledge is bare rock with a crate: no folder. |
| Kelp | Three stands on the seabed (Memory 5 blades, Skills 3, Connections 3), each blade carrying a tag. A fish carries a note from each stand to the agents that reach it. Hover dims what is out of reach. |
| Reveal | Tooltip on hover, focus, click. |
| Fun | Bobbing, typing, waving, swaying kelp, light shafts, bubbles, a passing school, courier fish, hop and bubble burst on click. |

**Brand rules bent (inside the scene only):** gradients (water, rock faces, sand), soft floor
shadows, glow around lime and flame, a volume highlight on the flat character. Sky's job is
stretched: water is in the sky family, so "working" never rests on colour alone. Folder names
on walls are small permanent text. The page chrome, chip and tooltip stay flat.

**Cost to build for real.** About 600 to 800 lines of React and SVG plus a layout function.
The geometry is generated (a pillar, a room and a desk are functions), so a new agent or folder
needs no drawing: the character comes from `PolvoCharacter`. Risks: isometric placement needs a
real layout algorithm for arbitrary teams (painter's order, overlaps); 12 agents means roughly
8 to 10 pillars, which crowds 1100 px and does not fit a phone without scrolling or zoom; a
third level works (another step down) but each level costs about 110 px of height. Accessibility
is straightforward (real buttons over SVG). Performance is not a concern at this size.

## B. Side-view living diorama

**Idea.** One reef seen from the side, in four depth layers that shift with the pointer, with
blurred far and near layers. Folders are caves that are lit when someone is awake inside, and
octopuses move: Polvo swims down to the team and back, Quill climbs the ladder to Pixel.

| Requirement | How |
| --- | --- |
| Hierarchy | Altitude on one mountain: boat, anchor chain, Polvo on the peak, team one level down (Scout on an open ledge, two caves), Quill on the floor under Pixel joined by a ladder. Pebble trails run from the peak to the team. |
| State | Needs you: lime glow and ring, waving, lime notes floating up to the boat, and one lime lantern under the hull per thing waiting, so the count sits beside you. Working: sky screen, bubbles, a lit cave. Failed: flame glow, ring, screen, ink puffs. Asleep: the cave goes dark, zz. |
| Folders | Caves with a hanging wooden sign cut like a folder tab. `studio-site` is one cave on two floors. Scout has a ledge and a crate: no folder. |
| Kelp | Same three stands and courier fish as A, in front of the reef; hover dims what is out of reach. |
| Reveal | Tooltip on hover, focus, click. |
| Fun | Camera parallax, depth of field, Polvo's rounds, Quill's climb, lanterns, light shafts, bubbles, school of fish, hop and burst on click. |

**Brand rules bent (inside the scene only):** everything A bends, plus blur (far and near
layers) and warm lamplight in the caves, which is a new tone next to paper. The dark coral fan
behind Polvo exists only to give the sky body contrast against blue water.

**Cost to build for real.** About 700 to 900 lines. The reef outline and caves are generated
from a list of points and rectangles, so the hard part is a layout that grows the mountain:
with 12 agents the reef becomes a cliff of 6 to 8 caves, which a side view handles better than
A (caves tile, and the scene can pan sideways, which parallax makes natural). Three levels are
natural (deeper floors). Risks: two blurred full-frame layers cost GPU memory on weak laptops
(drop the blur under a budget); moving characters need care so a tooltip or a focus ring follows
them; parallax does nothing on touch, so a phone gets a still camera; lamplight needs a contrast
check against every crayon colour.

## Verdict

**B is stronger.** In the two-second test on "two things need you" both pass on lime, but B
answers the other two questions faster: lit versus dark caves say who is working before you
look at any octopus, and one mountain with a ladder says "under" more plainly than separate
pillars. B also feels like a place; A still has some of the diagram about it, because equal
blocks at different heights are, in the end, a bar chart with furniture.

Weaknesses, candidly:

- **A:** the pillars are blocky and repetitive; "working" is quiet in daylight (a small screen
  and bubbles); the lime line from Pixel's buoy crosses Polvo's rock; it scales worst.
- **B:** Polvo's backdrop fan reads a little like a doorway; the lower half of the reef is
  plain rock, more so in portrait; lime notes drift across Polvo on their way up; while Polvo
  is on his rounds the hierarchy is briefly less clear; the foreground blur is heavy in the
  corners at night.
- **Both:** kelp-to-agent reach is only clear on hover; the fish are a hint, not an answer.
  Night with a sleeping team looks alike in both. Neither was tried with more than five agents.

## Checked, and not

Checked in a real browser with `agent-browser` at 1180 x 880 and 390 x 844: both mockups, day
and night, all four scenarios (not every combination at 390), hover on agents, places, kelp and
the boat, click to pin, the chip, programmatic focus and accessible names, `?still=1`, no
console errors, no horizontal scroll at 390.

Not checked: frame rate (no measurement was taken), a real `prefers-reduced-motion` setting
(only the `?still=1` path, which uses the same switch), tab-hidden pausing, Tab-key order by
hand, touch devices, Safari and Firefox, a screen reader, and contrast ratios by measurement.
No person has looked at these yet.
