# @polvo/character

The Polvo character engine: one grammar that draws Polvo and every agent (one flat body,
round-capped tentacles in the same colour, an ink face of two dots and a line, at most one
accessory). Today it has one style, `polvo`, ported from the moodboard A prototype
(`docs/design/moodboard-a/polvo-engine.js`).

It depends on no workspace package. React is a peer dependency, as in `@polvo/ui`. Its consumer is
`@polvo/ui`, which wraps it in `PolvoCharacter`, `PolvoIcon`, `PolvoWordmark` and `AgentAvatar`
and re-exports the engine, so `apps/web` and `apps/www` keep importing everything from
`@polvo/ui`. Usage and props: [PolvoCharacter USAGE.md](../ui/src/components/PolvoCharacter/USAGE.md).

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/character` | The engine (`polvoStillFrame`, `polvoFrame`, `generatePolvoTeam`, `POLVO_*` tables, ...), the runtime (`createPolvoState`, `advancePolvo`, `createPolvoLive`, ...), the idle scheduler (`createPolvoIdle`), the SVG parts (`PolvoParts`, `collectPolvoNodes`, `paintPolvoParts`) and the motion switch (`PolvoMotion`, `usePolvoMotion`) |

## Layout

| File | What lives there |
| --- | --- |
| `src/engine.ts` | The pure part: a spec, a size tier, an expression and a clock become path data. No DOM, no raw colour |
| `src/runtime.ts` | The part that moves: a character's state, its clock, speech, and the one shared animation loop |
| `src/idle.ts` | What an idle character plays on its own, one thing at a time |
| `src/parts.tsx` | The SVG parts of a character and the painter that writes a frame into them |
| `src/motion.tsx` | `PolvoMotion` and `usePolvoMotion`: the page's motion switch and "reduce motion" |
| `test/` | The engine's tests (jsdom, no browser) |

## Rules

- **No raw colours.** Colours are named by key (`sky`, `coral`, `ink`, ...) and drawn through the
  `--polvo-char-*` tokens in `@polvo/ui`'s `src/theme/tokens.css`. `test/polvoEngine.test.ts`
  checks the engine files; `@polvo/ui`'s `test/polvoTheme.test.ts` checks the tokens' contrast
  and that the engine still draws exactly what the moodboard prototype draws.
- **No workspace imports.** `scripts/package-edges.mjs` fails when this package lists one.

## Commands

```sh
pnpm --filter @polvo/character build
pnpm --filter @polvo/character typecheck
pnpm --filter @polvo/character lint
pnpm --filter @polvo/character test
```
