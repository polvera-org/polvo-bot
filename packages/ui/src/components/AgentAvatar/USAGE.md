# AgentAvatar

Seeded, deterministic octopus for an agent: same seed → same octopus. Every agent is a plain, small relative of polvera. It never wears the wizard hat or the round glasses, which belong to polvera alone. Use it for agents. For people and spaces use `Avatar`.

Flat solid ink only: no gradients, partial opacity, dots or shadows, and no tile behind it. The octopus sits on the page directly.

## Import

```tsx
import { AgentAvatar, agentAvatarTraits } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                                                                     | Default   | Notes                                                                                     |
| ---------- | ------------------------------------------------------------------------ | --------- | ----------------------------------------------------------------------------------------- |
| `seed`     | `string`                                                                 | required  | drives every trait; pass `avatarSeed ?? name`; empty → fixed fallback seed                |
| `name`     | `string`                                                                 | -         | accessible name (`role="img"`); omit → decorative, `aria-hidden`                          |
| `size`     | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "2xl" \| number`                | `"md"`    | 20 / 24 / 32 / 40 / 96 / 128 px, or a pixel number (square, set inline). Chat list: 40–48 |
| `animated` | `boolean`                                                                | `false`   | idle life: an occasional blink and a slow arm sway. Leave off in dense lists              |
| `state`    | `"idle" \| "working" \| "waiting" \| "error"`                            | `"idle"`  | what the agent is doing; changes the face and pose (below). Animates with `animated` off  |
| `mood`     | `"neutral" \| "calm" \| "happy" \| "sleepy" \| "surprised" \| "playful"` | -         | resting-face override while `idle`; any other state wins over it                          |
| `detail`   | `"tiny" \| "small" \| "full"`                                            | from size | override the level of detail when CSS, not `size`, decides the rendered size              |
| `...rest`  | native `<span>` attributes                                               | -         | `ref` forwarded; `className` merged last; `style` merged after the palette vars           |

All motion is CSS only (no timers) and stops under `prefers-reduced-motion: reduce`; the state's face and pose stay, and they carry the meaning. Each seed has its own animation phase, so a list never blinks in unison. No state changes the octopus's colour.

### States

Each state swaps in an eye shape no resting face uses, plus a pose, so it reads at 32px from shape and silhouette alone.

| State     | Face                                   | Pose                             | Motion (off under reduced motion) |
| --------- | -------------------------------------- | -------------------------------- | --------------------------------- |
| `idle`    | the seeded face (or `mood`)            | rest                             | blink + sway if `animated`        |
| `working` | eyes narrowed to dashes, resting mouth | rest                             | busy arms and a small bob         |
| `waiting` | tall eyes looking up, small `o` mouth  | one front arm raised (on `side`) | the raised hand waves slowly      |
| `error`   | crossed eyes, frown                    | the whole octopus leans 9°       | one short shudder, then still     |

`waiting` means waiting for the owner's approval. Still say it in text next to the avatar ("needs your approval"): the face is a cue, not the only signal.

### Moods

`mood` picks a resting face from the same set the seeds draw from: `neutral` (round eyes, flat mouth), `calm` (round, smile), `happy` (closed arcs, grin), `sleepy` (half-lids, flat), `surprised` (round, `o`), `playful` (wink, smile).

### Level of detail

The octopus is designed at the sizes it lives at (24, 32, 40, 48px), not shrunk from 128px. Lines are at least 2px and shapes at least 3px across at each tier's smallest size; `geometry.ts` has the full pixel budget and the tests enforce it.

| Detail  | Picked for | Draws                                                                                                                     |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `tiny`  | ≤ 28px     | bigger head and face (eyes 4.4px, 2px lines, a 7px mouth at 24px), four short thick front arms. No back arms, no marking  |
| `small` | ≤ 52px     | big face (eyes 5px at 32px, 7.5px at 48px), four front arms and two back arms as legs, marking only if it clears the face |
| `full`  | larger     | everything: four back arms, marking, an eye glint                                                                         |

`xs` (20px) uses the tiny drawing slightly under its design size (lines 1.7px). Prefer `sm` where it fits.

## Traits

`agentAvatarTraits(seed)` is pure (seed → traits; geometry and colour come after). Every value comes from one seeded PRNG. `agentAvatarFace(traits, state, mood)` resolves the face actually drawn.

| Trait     | Values                             | What changes                                                           |
| --------- | ---------------------------------- | ---------------------------------------------------------------------- |
| `palette` | 1–8                                | body tone (teal, moss, ochre, plum, apricot, sage, lavender, cocoa)    |
| `body`    | `round \| tall \| wide \| pear`    | mantle silhouette                                                      |
| `eyes`    | `round \| happy \| sleepy \| wink` | resting eyes: open, closed arcs, half-lids, one open + one arc         |
| `eyeGap`  | `0 \| 1 \| 2`                      | narrow, medium, wide (narrow domes pull the eyes in to keep a rim)     |
| `mouth`   | `smile \| o \| flat \| grin`       | resting mouth                                                          |
| `arms`    | `splay \| tuck \| sprawl`          | front-arm posture (a raised arm is reserved for `waiting`)             |
| `curl`    | `0 \| 1 \| 2`                      | arm-tip curl: loose, medium, tight                                     |
| `marking` | `none \| band \| blaze \| spot`    | one flat marking on the mantle (dropped where it would crowd the face) |
| `side`    | `left \| right`                    | side of the `spot`, the winking eye, the raised arm and the lean       |
| `phase`   | `[0, 1)`                           | animation offset                                                       |
| `wobble`  | 16 × `[-1, 1]`                     | small nudges to the mantle outline and arm lengths                     |

The expression set was reduced to shapes that stay apart at 24px (a test rasterises every pair). Seeds kept their palette, body, spacing, curl, marking and phase; retired shapes moved to their nearest survivor: dot eyes → round, tall eyes → wink, cat mouth → smile, waving arms → splay.

Construction follows polvera's rig: back arms (quieter tone, roots inside the mantle, tips resting low like legs) → mantle → marking → front arms (body tone, so body and arms read as one thing) → face.

## Examples

```tsx
<AgentAvatar seed={agent.avatarSeed ?? agent.name} name={agent.name} size="sm" />
```

```tsx
// a chat list row: the agent's state shows on its face
<ListRow
  leading={<AgentAvatar seed={agent.avatarSeed ?? agent.name} size={48} state={agent.state} />}
  title={agent.name}
  subtitle={agent.state === "waiting" ? "Needs your approval" : lastMessage}
/>
```

```tsx
// the agent in a run header: idle life, busy while it works
<AgentAvatar
  seed={agent.avatarSeed ?? agent.name}
  size="lg"
  animated
  state={run.failed ? "error" : run.active ? "working" : "idle"}
/>
```

```tsx
// form preview: re-roll by changing the seed
<AgentAvatar seed={draftSeed} name="Preview" size="2xl" animated />
```

```tsx
// option icon in a Select (decorative: the option label names it)
const options = agents.map((a) => ({
  value: a.id,
  label: a.name,
  icon: <AgentAvatar seed={a.avatarSeed ?? a.name} size="xs" />,
}));
```

## Do / Don't

- Do: persist the seed (or derive it from a stable field) so the octopus never changes under the user.
- Do: omit `name` when a visible label sits next to it (lists, Select options).
- Do: use 40–48px in chat lists and 24–32px beside message bubbles; those are the design sizes.
- Don't: recolour an avatar to show a state; use `state`, which changes the face and pose.
- Don't: add a hat, glasses or a circle tile around it; don't use it for people or for polvera itself.
- Don't: pass user text as markup (the seed is only hashed).

## Theming hooks

Tokens (light and dark values in `theme/tokens.css`): `--polvo-avatar-<1..8>-body`, `-back` (back arms), `-mark` (marking), `-face` (eyes and mouth). Face on body is at least 4.5:1 in both themes, and dark bodies are at least 3:1 on night blue and on a near-black grey page; the tests read tokens.css and check both.
The root sets `--polvo-agent-avatar-body / -back / -mark / -face` inline to the seeded palette and `--polvo-agent-avatar-delay` to its animation phase. `data-palette="<n>"`, `data-detail`, `data-state` and `data-mood` expose the rest; each eye carries `data-eye` (its shape).

| Class                                                                              | Meaning                                                         |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `.polvo-agent-avatar`                                                              | root `<span>`                                                   |
| `.polvo-agent-avatar--xs/--sm/--md/--lg/--xl/--2xl`                                | named size                                                      |
| `.polvo-agent-avatar--animated`, `--working`, `--waiting`, `--error`               | motion on / state                                               |
| `.polvo-agent-avatar__pose`                                                        | carries the error lean (SVG `transform`)                        |
| `.polvo-agent-avatar__figure`                                                      | the whole octopus (bobs when working, shudders on error)        |
| `.polvo-agent-avatar__mantle`                                                      | the mantle (head-body)                                          |
| `.polvo-agent-avatar__arm` (+ `__back` or `__body`, `__arm--alt`, `__arm--raised`) | one arm; back arms use `__back`; the waiting hand is `--raised` |
| `.polvo-agent-avatar__marking`, `__mark`                                           | marking group, clipped to the mantle                            |
| `.polvo-agent-avatar__eyes`, `__eye`, `__eye--open` / `--closed`, `__glint`        | eyes (only `--open` eyes blink)                                 |
| `.polvo-agent-avatar__mouth`, `__face`, `__line`                                   | face paints (fill / stroke)                                     |

```css
.polvo-agent-avatar[data-palette="1"] {
  --polvo-agent-avatar-body: var(--polvo-accent);
}
```

## Accessibility

- With `name`: root is `role="img"` + `aria-label={name}`; the `<svg>` is `aria-hidden`.
- Without `name`: whole avatar is `aria-hidden` (pair it with visible text).
- `state` is visual only; say "running", "needs your approval" or "failed" in text next to it.
- Clip-path ids come from `useId`, so any number of avatars can share a page.

## Preview

`pnpm --filter @polvo/ui preview:avatars` → http://localhost:4405. Light and dark side by side, each in its own frame with `data-theme` on its root (so tokens.css applies as written). Top to bottom: a chat list at 48 and 40px with live states, message bubbles at 24 and 32px, every resting face and state at 24, 32 and 48px, the 60-seed wall at 24/32/40/48/128px, the 8 palettes on each page tone (theme page, night blue, near-black grey in dark), named sizes, and the first 30 seeds with their traits. Controls: idle animation, a working wall, theme layout, and the dark page (theme, night, near-black).
