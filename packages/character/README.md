# @polvo/character

The Polvo character engine: one grammar that draws Polvo and every agent (a flat, seeded blob
body, sometimes two-toned, with small nubs for tentacles in the same colour, an ink face of two
dots and a line inside a face-safe zone, now and then a quirk, at most one accessory). It also
holds the contract every character style implements (`CharacterStyle`), and a registry of styles
with two in it: `polvo`, which started as a port of the moodboard A prototype
(`docs/design/moodboard-a/polvo-engine.js`), and `silhouette`, each agent as a familiar flat shape
in one muted colour with the same ink face.

It depends on no workspace package. React is a peer dependency, as in `@polvo/ui`. Its main
consumer is `@polvo/ui`, which wraps it in `PolvoCharacter`, `PolvoIcon`, `PolvoWordmark` and
`AgentAvatar` and re-exports the engine, so `apps/www` and most of `apps/web` import everything
from `@polvo/ui`. The web app's call screen imports `@polvo/character` directly, to mount the
agent's style and drive its states and mouth (`apps/web/src/routes/call/CallCharacter.tsx`). Usage and props: [PolvoCharacter USAGE.md](../ui/src/components/PolvoCharacter/USAGE.md).

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/character` | The contract (`CharacterStyle`, `CharacterHandle`, `Look`, `AvatarSource`, `CharacterState`, `Emotion`), the registry (`getStyle`, `listStyles`, `registerStyle`, `loadedStyle`, `DEFAULT_STYLE_ID`), the `polvo` style (`polvoStyle`, `polvoSpecOfLook`, `polvoLookOf`), seed to look (`polvoSpecForSeed`, `POLVO_PRESETS`, `avatarPresetOf`), the engine (`polvoStillFrame`, `polvoFrame`, `generatePolvoTeam`, `POLVO_*` tables, ...), the runtime (`createPolvoState`, `advancePolvo`, `levelPolvo`, `createPolvoLive`, ...), the idle scheduler (`createPolvoIdle`), the SVG parts (`PolvoParts`, `collectPolvoNodes`, `paintPolvoParts`, and `polvoSvgMarkup` without React) and the motion switch (`PolvoMotion`, `usePolvoMotion`) |
| `@polvo/character` (silhouette) | The `silhouette` style (`silhouetteStyle`), its shapes (`SILHOUETTE_SHAPES`, `SILHOUETTE_SHAPE_TABLE`), colours (`SILHOUETTE_COLORS`) and team presets (`SILHOUETTE_PRESETS`), seed to look (`silhouetteSpecForSeed`, `silhouetteLookOf`, `silhouetteSpecOfLook`), a frame (`silhouetteParts`, `silhouetteSvgMarkup`) and the mover without a DOM (`createSilhouetteMover`) |
| `@polvo/character` (pointer) | `followPointer(el, attend)`: the pointer as a point in a drawing's 100 x 100 space, for `CharacterHandle.attend` and `PolvoLive.attend` |
| `@polvo/character/testing` | `styleConformance(style)`: the checks every style must pass. For tests only |

## Styles

A style draws an agent from a `Look`, the JSON stored per agent (`{ style, version, data }`;
`data` belongs to the style).

```ts
import { getStyle, type Look } from "@polvo/character";

const style = await getStyle(agent.characterStyle ?? undefined); // unknown or absent: `polvo`
const stored = agent.characterLook as Look | null; // the JSON column, as saved
const look = stored ?? style.defaultLook(agent.avatarSeed ?? agent.name);

const picture = style.avatar(look, 40); // { kind: "svg", markup } or { kind: "image", url }

const handle = style.mount(element, look); // draws into `element`, sized to it
handle.setState("listening"); // idle | listening | thinking | talking
handle.express("happy", 1); // over the state until express(..., 0)
handle.setLevel(loudness); // 0..1, each audio frame: the mouth follows it
handle.attend?.([x, y]); // the pointer in the drawing's 100 x 100 space; null lets go
handle.resize(); // after the element changes size
handle.dispose(); // no timer, frame or GL context left
```

`svg` markup draws with the `--polvo-char-*` tokens, so put it into the page; it does not work as
an `<img>` source. A heavy style registers a loader (`registerStyle({ id, name, load })`) and is
fetched the first time `getStyle` asks for it.

The `polvo` style:

- `defaultLook(seed)` is the face `AgentAvatar` draws for that seed (one implementation,
  `src/looks.ts`). A stored look is checked when read: a colour must be one of the crayons, the
  seeded numbers stay in the generator's ranges, and anything missing or wrong comes from the
  seed.
- `mount` needs no React. It follows the system's "reduce motion": then every state is a still
  pose and `setLevel` is ignored.
- The mouth opens with the level quickly, closes more slowly, and gives the mouth back to the
  expression once the level has been 0 for a moment. `say(text)` (`PolvoCharacter`) still works.

The `silhouette` style:

- Sixteen shapes (`SILHOUETTE_SHAPES`): ghost, egg, mug, cloud, bunny, sprout, speech bubble,
  octopus, cat, bear, mushroom, acorn, star, drop, cactus, heart. Each is a few loops of points
  drawn as rounded polygons after a small seeded wobble, so outlines look a little hand-drawn and
  differ per agent. Each has a face spot and a face-safe zone the eyes never leave
  (`src/silhouette/shapes.ts`).
- Twelve muted colours (`SILHOUETTE_COLORS`), drawn through the `--polvo-char-sil-*` tokens, the
  same in both themes. The face is always ink: two upright pills, no mouth at rest.
- `defaultLook(seed)` picks shape, colour, a tilt of at most 4 degrees, the wobble and the eye size
  from the seed. The bundled team's saved seeds have fixed shapes and colours
  (`SILHOUETTE_PRESETS`): Ori an octopus, Mila a bunny, Vero a cat, Pixel a star, Pena a speech
  bubble, Iza an acorn, Ayan a mug. A stored look is read field by field like `polvo`'s.
- `avatar` draws chunkier eyes when small, so a 24 px avatar keeps its face.
- `mount` blinks, bobs and glances; `thinking` looks up to one side and the other, `listening`
  widens the eyes, `talking` opens a small mouth with `setLevel`, and each emotion has its eyes
  (`happy`, `hello` and `done` are `^ ^` with a small hop). `attend` adds depth: the eyes are a
  nearer layer than the body, so as the pointer comes close they move toward it and the body leans
  and slides away, on springs, back to rest when the pointer leaves. No depth under "reduce
  motion" or below 48 px (`SILHOUETTE_DEPTH_FROM`); under "reduce motion" every state is a still
  pose and `setLevel` is ignored.

Every style passes `styleConformance` (`test/styleConformance.test.ts` runs it on `polvo`,
`test/silhouetteConformance.test.ts` on `silhouette`).

An agent saved with a style this build does not have is drawn as `polvo`: `getStyle` falls back,
and a stored look of another style is not read, so the seed's look draws. Agents saved with the
`dither` style (_Portrait_, a 3D bust, since removed) keep that id in
`agents.character_style` and are drawn this way.

## Layout

| File | What lives there |
| --- | --- |
| `src/contract.ts` | The style contract: `CharacterStyle`, `CharacterHandle`, `Look` and the state and emotion lists |
| `src/registry.ts` | The styles an app can pick from, eager or loaded on first use |
| `src/pointer.ts` | `followPointer`: the pointer as something a character attends to |
| `src/silhouette/` | The `silhouette` style: `shapes.ts` (outlines and faces), `look.ts` (seed to look, stored looks), `frame.ts` (a frame as attributes and markup), `style.ts` (the mover, `mount`, the style) |
| `src/style.ts` | The `polvo` style: the engine behind the contract, and a stored look read back into a spec |
| `src/looks.ts` | Seed to look: the bundled team's presets and the seeded generator's use for agents |
| `src/svg.ts` | A frame as SVG markup, the same parts as `parts.tsx`, without React |
| `src/testing/` | `styleConformance`, the checks every style must pass |
| `src/engine.ts` | The pure part: a spec, a size tier, an expression and a clock become path data. No DOM, no raw colour |
| `src/runtime.ts` | The part that moves: a character's state, its clock, speech, and the one shared animation loop |
| `src/idle.ts` | What an idle character plays on its own, one thing at a time |
| `src/parts.tsx` | The SVG parts of a character and the painter that writes a frame into them |
| `src/motion.tsx` | `PolvoMotion` and `usePolvoMotion`: the page's motion switch and "reduce motion" |
| `test/` | The engine's tests (jsdom, no browser) |

## Rules

- **No raw colours.** Colours are named by key (`sky`, `coral`, `ink`, `sage`, ...) and drawn
  through the `--polvo-char-*` tokens in `@polvo/ui`'s `src/theme/tokens.css` (`--polvo-char-sil-*`
  for the silhouette bodies). `test/polvoEngine.test.ts` checks the engine files; `@polvo/ui`'s
  `test/polvoTheme.test.ts` checks the tokens' contrast and that the `polvo` ones are still the
  moodboard prototype's palette.
- **No workspace imports.** `scripts/package-edges.mjs` fails when this package lists one.

## Commands

```sh
pnpm --filter @polvo/character build
pnpm --filter @polvo/character typecheck
pnpm --filter @polvo/character lint
pnpm --filter @polvo/character test
```
