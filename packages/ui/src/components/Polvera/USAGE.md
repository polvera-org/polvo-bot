# Polvera

polvera, the teacher octopus in a wizard hat and round glasses: the brand's host character. The
landing page's hero and the first-run guide. Only polvera wears the hat and glasses; agents are
`AgentAvatar`.

The character is the brand's own engine (`vendor/polvera.js`, a verbatim copy of
a private polvera-org repository's `packages/engine/polvera.js`; see `vendor/polvera.d.ts` for the
commit and hash; change it at the source and copy it again). It draws on a transparent canvas,
so it reads as printed on the page: flat ink, no box, no shadow. The engine is loaded with a
dynamic import after first paint; until then, and wherever there is no 2D canvas (jsdom, old
browsers), `PolveraMark` stands in.

## Import

```tsx
import { Polvera, PolveraMark } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                 | Default                  | Notes                                                             |
| --------- | -------------------- | ------------------------ | ----------------------------------------------------------------- |
| `theme`   | `"light" \| "dark"`  | follows the document     | `data-theme` on `<html>`, then the OS. Always the white (`paper`) variant; the theme only matters for the still mark |
| `motion`  | `boolean`            | off under reduced motion | `false` draws one settled still frame                             |
| `cue`     | `PolveraCue \| null` | -                        | `{ key, reaction?, say? }`; a new `key` plays it                  |
| `label`   | `string`             | `POLVERA_LABEL`          | accessible name (`role="img"`)                                    |
| `onReady` | `() => void`         | -                        | the engine drew its first frame                                   |
| `...rest` | `<div>` attributes   | -                        | size it with a width; the height follows (`aspect-ratio: 1/0.86`) |

Reactions: `wave` (hello), `nod` (tips the hat, smiles: a step done), `celebrate` (the end),
`think` (looping until the next cue, e.g. `rest`), `shrug` (nothing found), `rest` (back to idle).
`say` moves the mouth over a text, silently, as if reading it out. With motion off, a reaction
only changes the face.

## Examples

```tsx
<Polvera style={{ width: 240 }} cue={{ key: step, reaction: "wave", say: "Hi, I'm polvera." }} />

<PolveraMark title="polvera" />
```
