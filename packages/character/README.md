# @polvo/character

The Polvo character engine: one grammar that draws Polvo and every agent (one flat body,
round-capped tentacles in the same colour, an ink face of two dots and a line, at most one
accessory). It also holds the contract every character style implements (`CharacterStyle`), and
a registry of styles: `polvo`, ported from the moodboard A prototype
(`docs/design/moodboard-a/polvo-engine.js`), and `dither` (named _Portrait_), a dithered 3D bust
drawn with WebGL, loaded only when an agent uses it.

It depends on no workspace package. React is a peer dependency, as in `@polvo/ui`. Its main
consumer is `@polvo/ui`, which wraps it in `PolvoCharacter`, `PolvoIcon`, `PolvoWordmark` and
`AgentAvatar` and re-exports the engine, so `apps/www` and most of `apps/web` import everything
from `@polvo/ui`. The web app's call screen imports `@polvo/character` directly, to mount the
agent's style and drive its states and mouth (`apps/web/src/routes/call/CallCharacter.tsx`). Usage and props: [PolvoCharacter USAGE.md](../ui/src/components/PolvoCharacter/USAGE.md).

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/character` | The contract (`CharacterStyle`, `CharacterHandle`, `Look`, `AvatarSource`, `CharacterState`, `Emotion`), the registry (`getStyle`, `listStyles`, `registerStyle`, `loadedStyle`, `DEFAULT_STYLE_ID`), the `polvo` style (`polvoStyle`, `polvoSpecOfLook`, `polvoLookOf`), seed to look (`polvoSpecForSeed`, `POLVO_PRESETS`, `avatarPresetOf`), the engine (`polvoStillFrame`, `polvoFrame`, `generatePolvoTeam`, `POLVO_*` tables, ...), the runtime (`createPolvoState`, `advancePolvo`, `levelPolvo`, `createPolvoLive`, ...), the idle scheduler (`createPolvoIdle`), the SVG parts (`PolvoParts`, `collectPolvoNodes`, `paintPolvoParts`, and `polvoSvgMarkup` without React) and the motion switch (`PolvoMotion`, `usePolvoMotion`) |
| `@polvo/character/dither` | The `dither` style: `loadDitherStyle(meshUrl?)` (fetch the mesh, build the style), `createDitherStyle(mesh)`, its looks and poses. Apps reach it through the registry (`getStyle("dither")`), which imports it dynamically |
| `@polvo/character/testing` | `styleConformance(style)`: the checks every style must pass, and `installFakeWebGL()`, a WebGL stand-in for jsdom. For tests only |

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

The `dither` style:

- A bust from a MakeHuman-derived mesh (`assets/dither-mesh.json`, about 2.1 MB), shaded and then
  dithered to two colours: the agent's crayon (the paper) and ink, read from the `--polvo-char-*`
  tokens when it mounts, so the tile is the same in light and dark. Avatars are cut to a disc.
- Lazy: the registry's only way in is `import("./dither/index.js")`, so a bundler gives it a chunk
  of its own, and the mesh is fetched from `new URL("../../assets/dither-mesh.json",
  import.meta.url)`, a file of its own, never inlined. `test/lazyStyle.test.ts` holds the main
  entry's static imports clear of `src/dither/`.
- `defaultLook(seed)` picks the face, skin, hair, beard and glasses from the seed, and the crayon
  `polvo` gives the same seed. A stored look is checked when read, like `polvo`'s.
- `avatar(look, size)` draws one frame offscreen and returns it as a PNG data URL, kept per look
  and size. `mount` runs one animation frame loop per character and loses its GL context on
  `dispose`. Under "reduce motion" every change is drawn once, as a still, and `setLevel` is
  ignored.
- Where there is no WebGL, it draws the `polvo` octopus for the same seed instead.
- States and emotions map to poses (`src/dither/expressions.ts`): `hello`, `needs`, `done` and
  `sleeping` have poses written for them rather than ported.
- `tools/build_mesh.py` rebuilds the mesh from MakeHuman sources (not in the repository; see
  `tools/README.md`).

Every style passes `styleConformance` (`test/styleConformance.test.ts` runs it on `polvo`,
`test/ditherConformance.test.ts` on `dither`, on a fake WebGL).

## Layout

| File | What lives there |
| --- | --- |
| `src/contract.ts` | The style contract: `CharacterStyle`, `CharacterHandle`, `Look` and the state and emotion lists |
| `src/registry.ts` | The styles an app can pick from, eager or loaded on first use |
| `src/style.ts` | The `polvo` style: the engine behind the contract, and a stored look read back into a spec |
| `src/looks.ts` | Seed to look: the bundled team's presets and the seeded generator's use for agents |
| `src/svg.ts` | A frame as SVG markup, the same parts as `parts.tsx`, without React |
| `src/dither/` | The `dither` style: mesh unpacking, controls, geometry and hair, poses, shaders, the WebGL renderer, looks, and the style |
| `src/testing/` | `styleConformance`, the checks every style must pass, and `installFakeWebGL` |
| `src/engine.ts` | The pure part: a spec, a size tier, an expression and a clock become path data. No DOM, no raw colour |
| `src/runtime.ts` | The part that moves: a character's state, its clock, speech, and the one shared animation loop |
| `src/idle.ts` | What an idle character plays on its own, one thing at a time |
| `src/parts.tsx` | The SVG parts of a character and the painter that writes a frame into them |
| `src/motion.tsx` | `PolvoMotion` and `usePolvoMotion`: the page's motion switch and "reduce motion" |
| `assets/` | `dither-mesh.json`, the `dither` style's mesh, and its credit |
| `tools/` | `build_mesh.py`, which rebuilds the mesh from MakeHuman sources (Python, not part of the build) |
| `test/` | The engine's tests (jsdom, no browser) |

## Rules

- **No raw colours.** Colours are named by key (`sky`, `coral`, `ink`, ...) and drawn through the
  `--polvo-char-*` tokens in `@polvo/ui`'s `src/theme/tokens.css`. The `dither` style reads the
  tokens' computed values when it mounts and hands them to its shaders as numbers.
  `test/polvoEngine.test.ts` checks the engine files and `src/dither/`; `@polvo/ui`'s `test/polvoTheme.test.ts` checks the tokens' contrast
  and that the engine still draws exactly what the moodboard prototype draws.
- **No workspace imports.** `scripts/package-edges.mjs` fails when this package lists one.

## Commands

```sh
pnpm --filter @polvo/character build
pnpm --filter @polvo/character typecheck
pnpm --filter @polvo/character lint
pnpm --filter @polvo/character test
```
