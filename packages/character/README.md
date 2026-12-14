# @polvo/character

The Polvo character engine: the contract every character style implements (`CharacterStyle`), and
a registry of styles with two in it. `silhouette`, the default, draws every agent as a familiar
flat shape in one muted colour with an ink face. `polvo` is the octopus engine (a flat, seeded
blob body, sometimes two-toned, with small nubs for tentacles in the same colour, an ink face of
two dots and a line inside a face-safe zone, now and then a quirk, at most one accessory); it
started as a port of the moodboard A prototype (`docs/design/moodboard-a/polvo-engine.js`) and
still draws the kit's `PolvoCharacter`, but no agent is drawn in it.

**One seed, one character.** An agent's `avatarSeed` is the one source of how it looks: every view
(avatars, chat, call screen, editor, landing page) draws it with `silhouetteSpecForSeed(seed)`.
Seeds are normalised first (`normalizeSeed`: accents dropped, lowercase, runs of anything but
letters and digits one dash), so "Polvo" and "polvo" are one character; `@polvo/shared`'s
`normalizeAvatarSeed` is the same function for what the API saves. The seed `polvo` (and an empty
one) is Polvo itself, the lagoon octopus of the app icon, and so is Ori, the main agent the
bundles ship (`otto-lead`). Hashed seeds never draw the octopus or the brain. A new agent saved
without a seed gets `polvo` when it is the space's first, else a random one. Renaming never
changes it.

It depends on no workspace package. React is a peer dependency, as in `@polvo/ui`. Its main
consumer is `@polvo/ui`, which wraps it in `PolvoCharacter`, `PolvoIcon`, `PolvoWordmark` and
`AgentAvatar` and re-exports the engine, so `apps/www` and most of `apps/web` import everything
from `@polvo/ui`. The web app's call screen imports `@polvo/character` directly, to mount the
agent's style and drive its states and mouth (`apps/web/src/routes/call/CallCharacter.tsx`). Usage and props: [PolvoCharacter USAGE.md](../ui/src/components/PolvoCharacter/USAGE.md).

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/character` | The contract (`CharacterStyle`, `CharacterHandle`, `Look`, `AvatarSource`, `CharacterState`, `Emotion`), the registry (`getStyle`, `listStyles`, `registerStyle`, `loadedStyle`, `DEFAULT_STYLE_ID`, `styleIdFor`, `LEGACY_STYLE_IDS`), the `polvo` style (`polvoStyle`, `polvoSpecOfLook`, `polvoLookOf`), seed to look (`polvoSpecForSeed`, `POLVO_PRESETS`, `avatarPresetOf`), the engine (`polvoStillFrame`, `polvoFrame`, `generatePolvoTeam`, `POLVO_*` tables, ...), the runtime (`createPolvoState`, `advancePolvo`, `levelPolvo`, `createPolvoLive`, ...), the idle scheduler (`createPolvoIdle`), the SVG parts (`PolvoParts`, `collectPolvoNodes`, `paintPolvoParts`, and `polvoSvgMarkup` without React) and the motion switch (`PolvoMotion`, `usePolvoMotion`) |
| `@polvo/character` (silhouette) | The `silhouette` style (`silhouetteStyle`), its shapes (`SILHOUETTE_SHAPES`, `SILHOUETTE_SHAPE_TABLE`), colours (`SILHOUETTE_COLORS`) and team presets (`SILHOUETTE_PRESETS`), seeds (`normalizeSeed`, `POLVO_SEED`), seed to look (`silhouetteSpecForSeed`, `silhouetteLookOf`, `silhouetteSpecOfLook`), a frame (`silhouetteParts`, `silhouetteSvgMarkup`, `silhouettePartsMarkup`, `silhouetteStill`) and the mover without a DOM (`createSilhouetteMover`) |
| `@polvo/character` (pointer) | `followPointer(el, attend)`: the pointer as a point in a drawing's 100 x 100 space, for `CharacterHandle.attend` and `PolvoLive.attend` |
| `@polvo/character/testing` | `styleConformance(style)`: the checks every style must pass. For tests only |

## Styles

A style draws an agent from a `Look`, the JSON stored per agent (`{ style, version, data }`;
`data` belongs to the style).

```ts
import { getStyle, styleIdFor, type Look } from "@polvo/character";

const style = await getStyle(styleIdFor(agent.characterStyle)); // unknown or absent: silhouette
const stored = agent.characterLook as Look | null; // the JSON column, as saved
// a look saved for another style (a legacy `polvo` or `dither` row) is not read
const look =
  stored?.style === style.id ? stored : style.defaultLook(agentSeed(agent));

const picture = style.avatar(look, 40); // { kind: "svg", markup } or { kind: "image", url }

const handle = style.mount(element, look); // draws into `element`, sized to it
handle.setState("listening"); // idle | listening | thinking | talking
handle.express("happy", 1); // over the state until express(..., 0)
handle.setLevel(loudness); // 0..1, each audio frame: the mouth follows it
handle.attend?.([x, y]); // the pointer in the drawing's 100 x 100 space; null lets go
handle.resize(); // after the element changes size
handle.dispose(); // no timer, frame or GL context left
```

`agentSeed` is the web app's helper (`apps/web/src/lib/agents.ts`, built on `avatarSeedOf` from
`@polvo/shared`): the trimmed `avatarSeed`, else the slug. Draw every agent from it, never from
`avatarSeed ?? name`, so one agent has one face on every screen.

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

- Seventeen shapes (`SILHOUETTE_SHAPES`): ghost, egg, mug, cloud, bunny, sprout, speech bubble,
  octopus, cat, bear, mushroom, acorn, star, drop, cactus, heart, brain. Each is a few loops of
  points drawn as rounded polygons after a small seeded wobble, so outlines look hand-drawn
  and differ per agent. Each has a face spot and a face-safe zone the eyes never leave
  (`src/silhouette/shapes.ts`).
- Twelve muted colours (`SILHOUETTE_COLORS`), drawn through the `--polvo-char-sil-*` tokens, the
  same in both themes. The face is always ink: two upright pills, no mouth at rest.
- `defaultLook(seed)` picks shape, colour, a tilt of at most 4 degrees, the wobble and the eye size
  from the normalised seed. A few seeds are fixed (`SILHOUETTE_PRESETS`): `polvo` and Ori (by
  name and by its saved `otto-lead`) the lagoon octopus, Mila a sage bunny, Vero a slate cat,
  Pixel an ochre star, Pena a mauve speech bubble, Iza a clay acorn, Ayan a moss mug, Noor a lilac
  ghost, Sweep an oat cloud (each by name and by the seed older builds saved). The seed `brain`
  draws a rose brain. A stored look is read field by field like `polvo`'s, but the app never reads
  one for `silhouette`. The seed decides.
- The mapping is part of the product: changing the generator (the shape or colour lists, their
  order, the hash, `HASHED_SHAPES`) redraws every saved agent, since a row saves only the seed.
  `SILHOUETTE_LOOK_VERSION` versions a stored look's data, not the seed's mapping; to change the
  mapping, add a new version and keep the old one drawing the seeds saved before it.
- `avatar(look, size, { state, emotion })` draws a still picture of a state or feeling, with
  chunkier eyes when small, so a 24 px avatar keeps its face.
- `mount` blinks, bobs and glances; `thinking` looks up to one side and the other, `listening`
  widens the eyes, `talking` opens a small mouth with `setLevel`, and each emotion has its eyes
  (`happy`, `hello` and `done` are `^ ^` with a small hop). `attend` adds depth: the eyes are a
  nearer layer than the body, so as the pointer comes close they move toward it and the body leans
  and slides away, on springs, back to rest when the pointer leaves. No depth under "reduce
  motion" or below 48 px (`SILHOUETTE_DEPTH_FROM`); under "reduce motion" every state is a still
  pose and `setLevel` is ignored.

Every style passes `styleConformance` (`test/styleConformance.test.ts` runs it on `polvo`,
`test/silhouetteConformance.test.ts` on `silhouette`).

`styleIdFor(agent.characterStyle)` is the style an agent is drawn in: none, `polvo`, the removed
`dither` (_Portrait_, a 3D bust) or a style this build does not have are all `silhouette`
(`LEGACY_STYLE_IDS`); their rows keep the stored id and look, unread. `getStyle` falls back to the
default the same way.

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
