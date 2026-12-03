# @polvo/character

The Polvo character engine: one grammar that draws Polvo and every agent (a flat, seeded blob
body, sometimes two-toned, with small nubs for tentacles in the same colour, an ink face of two
dots and a line inside a face-safe zone, now and then a quirk, at most one accessory). It also
holds the contract every character style implements (`CharacterStyle`), and a registry of styles
with one in it: `polvo`, which started as a port of the moodboard A prototype
(`docs/design/moodboard-a/polvo-engine.js`).

It depends on no workspace package. React is a peer dependency, as in `@polvo/ui`. Its main
consumer is `@polvo/ui`, which wraps it in `PolvoCharacter`, `PolvoIcon`, `PolvoWordmark` and
`AgentAvatar` and re-exports the engine, so `apps/www` and most of `apps/web` import everything
from `@polvo/ui`. The web app's call screen imports `@polvo/character` directly, to mount the
agent's style and drive its states and mouth (`apps/web/src/routes/call/CallCharacter.tsx`). Usage and props: [PolvoCharacter USAGE.md](../ui/src/components/PolvoCharacter/USAGE.md).

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/character` | The contract (`CharacterStyle`, `CharacterHandle`, `Look`, `AvatarSource`, `CharacterState`, `Emotion`), the registry (`getStyle`, `listStyles`, `registerStyle`, `loadedStyle`, `DEFAULT_STYLE_ID`), the `polvo` style (`polvoStyle`, `polvoSpecOfLook`, `polvoLookOf`), seed to look (`polvoSpecForSeed`, `POLVO_PRESETS`, `avatarPresetOf`), the engine (`polvoStillFrame`, `polvoFrame`, `generatePolvoTeam`, `POLVO_*` tables, ...), the runtime (`createPolvoState`, `advancePolvo`, `levelPolvo`, `createPolvoLive`, ...), the idle scheduler (`createPolvoIdle`), the SVG parts (`PolvoParts`, `collectPolvoNodes`, `paintPolvoParts`, and `polvoSvgMarkup` without React) and the motion switch (`PolvoMotion`, `usePolvoMotion`) |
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

Every style passes `styleConformance` (`test/styleConformance.test.ts` runs it on `polvo`).

An agent saved with a style this build does not have is drawn as `polvo`: `getStyle` falls back,
and a stored look of another style is not read, so the seed's look draws. Agents saved with the
`dither` style (_Portrait_, a 3D bust, since removed) keep that id in
`agents.character_style` and are drawn this way.

## Layout

| File | What lives there |
| --- | --- |
| `src/contract.ts` | The style contract: `CharacterStyle`, `CharacterHandle`, `Look` and the state and emotion lists |
| `src/registry.ts` | The styles an app can pick from, eager or loaded on first use |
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

- **No raw colours.** Colours are named by key (`sky`, `coral`, `ink`, ...) and drawn through the
  `--polvo-char-*` tokens in `@polvo/ui`'s `src/theme/tokens.css`.
  `test/polvoEngine.test.ts` checks the engine files; `@polvo/ui`'s `test/polvoTheme.test.ts`
  checks the tokens' contrast and that they are still the moodboard prototype's palette.
- **No workspace imports.** `scripts/package-edges.mjs` fails when this package lists one.

## Commands

```sh
pnpm --filter @polvo/character build
pnpm --filter @polvo/character typecheck
pnpm --filter @polvo/character lint
pnpm --filter @polvo/character test
```
