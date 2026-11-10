# AgentAvatar

Seeded, deterministic octopus for an agent: same seed → same octopus. Every agent is a plain, small relative of polvera. It never wears the wizard hat or the round glasses, which belong to polvera alone. Use it for agents. For people and spaces use `Avatar`.

Flat solid ink only: no gradients, partial opacity, dots or shadows, and no tile behind it. The octopus sits on the page directly.

## Import

```tsx
import { AgentAvatar, agentAvatarTraits } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                                                      | Default   | Notes                                                                                             |
| ---------- | --------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------- |
| `seed`     | `string`                                                  | required  | drives every trait; pass `avatarSeed ?? name`; empty → fixed fallback seed                        |
| `name`     | `string`                                                  | -         | accessible name (`role="img"`); omit → decorative, `aria-hidden`                                  |
| `size`     | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "2xl" \| number` | `"md"`    | 20 / 24 / 32 / 40 / 96 / 128 px, or a pixel number (square, set inline)                           |
| `animated` | `boolean`                                                 | `false`   | idle life: an occasional blink and a slow arm sway. Leave off in dense lists                      |
| `state`    | `"idle" \| "working"`                                     | `"idle"`  | `working` = the agent is running: quicker sway and a small bob. Animates even with `animated` off |
| `detail`   | `"tiny" \| "small" \| "full"`                             | from size | override the level of detail when CSS, not `size`, decides the rendered size                      |
| `...rest`  | native `<span>` attributes                                | -         | `ref` forwarded; `className` merged last; `style` merged after the palette vars                   |

All motion is CSS only (no timers) and stops under `prefers-reduced-motion: reduce`. Each seed has its own animation phase, so a list never blinks in unison.

### Level of detail

The octopus simplifies at small sizes instead of shrinking:

| Detail  | Picked for | Draws                                                                                                         |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------- |
| `tiny`  | ≤ 26px     | mantle, four front arms (shorter, thicker), bigger eyes, zoomed in. No back arms, mouth, marking or eye glint |
| `small` | ≤ 52px     | everything but the eye glint, slightly zoomed, face a little larger                                           |
| `full`  | larger     | everything                                                                                                    |

## Traits

`agentAvatarTraits(seed)` is pure (seed → traits; geometry and colour come after). Every value comes from one seeded PRNG.

| Trait     | Values                                    | What changes                                                        |
| --------- | ----------------------------------------- | ------------------------------------------------------------------- |
| `palette` | 1–8                                       | body tone (teal, moss, ochre, plum, apricot, sage, lavender, cocoa) |
| `body`    | `round \| tall \| wide \| pear`           | mantle silhouette                                                   |
| `eyes`    | `round \| dot \| tall \| happy \| sleepy` | eye style (`happy` is a closed arc and doesn't blink)               |
| `eyeGap`  | `0 \| 1 \| 2`                             | narrow, medium, wide                                                |
| `mouth`   | `smile \| flat \| o \| cat \| grin`       | mouth (hidden at `tiny`)                                            |
| `arms`    | `splay \| tuck \| sprawl \| wave`         | front-arm posture; `wave` lifts the outer arm on `side`             |
| `curl`    | `0 \| 1 \| 2`                             | arm-tip curl: loose, medium, tight                                  |
| `marking` | `none \| band \| blaze \| spot`           | one flat marking on the mantle (hidden at `tiny`)                   |
| `side`    | `left \| right`                           | side of the `spot` and of the raised `wave` arm                     |
| `phase`   | `[0, 1)`                                  | animation offset                                                    |
| `wobble`  | 16 × `[-1, 1]`                            | small nudges to the mantle outline and arm lengths                  |

Construction follows polvera's rig: back arms (quieter tone, roots inside the mantle, tips resting low like legs) → mantle → marking → front arms (body tone, so body and arms read as one thing) → face.

## Examples

```tsx
<AgentAvatar seed={agent.avatarSeed ?? agent.name} name={agent.name} size="sm" />
```

```tsx
// the agent in a run header: idle life, busy while it works
<AgentAvatar
  seed={agent.avatarSeed ?? agent.name}
  size="lg"
  animated
  state={run.active ? "working" : "idle"}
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
- Don't: add a hat, glasses or a circle tile around it; don't use it for people or for polvera itself.
- Don't: pass user text as markup (the seed is only hashed).

## Theming hooks

Tokens (light and dark values in `theme/tokens.css`): `--polvo-avatar-<1..8>-body`, `-back` (back arms), `-mark` (marking), `-face` (eyes and mouth).
The root sets `--polvo-agent-avatar-body / -back / -mark / -face` inline to the seeded palette and `--polvo-agent-avatar-delay` to its animation phase. `data-palette="<n>"`, `data-detail` and `data-state` expose the rest.

| Class                                                             | Meaning                               |
| ----------------------------------------------------------------- | ------------------------------------- |
| `.polvo-agent-avatar`                                             | root `<span>`                         |
| `.polvo-agent-avatar--xs/--sm/--md/--lg/--xl/--2xl`               | named size                            |
| `.polvo-agent-avatar--animated`, `--working`                      | motion on                             |
| `.polvo-agent-avatar__figure`                                     | the whole octopus (bobs when working) |
| `.polvo-agent-avatar__mantle`                                     | the mantle (head-body)                |
| `.polvo-agent-avatar__arm` (+ `__back` or `__body`, `__arm--alt`) | one arm; back arms use `__back`       |
| `.polvo-agent-avatar__marking`, `__mark`                          | marking group, clipped to the mantle  |
| `.polvo-agent-avatar__eyes`, `__eye`, `__eye--closed`, `__glint`  | eyes                                  |
| `.polvo-agent-avatar__mouth`, `__face`, `__line`                  | face paints (fill / stroke)           |

```css
.polvo-agent-avatar[data-palette="1"] {
  --polvo-agent-avatar-body: var(--polvo-accent);
}
```

## Accessibility

- With `name`: root is `role="img"` + `aria-label={name}`; the `<svg>` is `aria-hidden`.
- Without `name`: whole avatar is `aria-hidden` (pair it with visible text).
- `state="working"` is visual only; say "running" in text next to it.
- Clip-path ids come from `useId`, so any number of avatars can share a page.

## Preview

`pnpm --filter @polvo/ui preview:avatars` → http://localhost:4405: 60 seeds at 24, 40, 64 and 128 px, light and dark side by side, with animation and working toggles.
