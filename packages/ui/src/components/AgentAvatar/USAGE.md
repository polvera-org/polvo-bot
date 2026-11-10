# AgentAvatar

Seeded, deterministic portrait for an agent: a round face on a soft organic background, same seed → same face. Use for agents; for people/spaces use `Avatar`.

## Import

```tsx
import { AgentAvatar, agentAvatarTraits } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                                    | Default | Notes                                                         |
| --------- | --------------------------------------- | ------- | ------------------------------------------------------------- |
| `seed`    | `string`                                | required | drives every trait; pass `avatarSeed ?? name`; empty → fixed fallback seed |
| `name`    | `string`                                | -       | accessible name (`role="img"`); omit → decorative, `aria-hidden` |
| `size`    | `"xs" \| "sm" \| "md" \| "lg" \| "xl"`  | `"md"`  | 20px / 24px / 32px / 40px / 96px (same as `Avatar`, plus `xl` for previews) |
| `...rest` | native `<span>` attributes              | -       | `ref` forwarded; `className` merged last; `style` merged after the palette vars |

`agentAvatarTraits(seed)` is pure and returns the traits the component draws: `palette` (1–8), `eyes` (`dots | wide | blink | tall | wink`), `mouth` (`smile | flat | open | smirk | grin`), `winkSide`, `cheeks` (`none | dots | bars`), `brows` (`none | flat | angry`), `faceShift`, `eyeShift`, `mouthShift`, `background` (`solid | wave-side | wave-low | diagonal | corner | ring`), `wobble`. Trait model ported from pixeloids "minimal".

## Examples

```tsx
<AgentAvatar seed={agent.avatarSeed ?? agent.name} name={agent.name} size="sm" />
```

```tsx
// form preview: re-roll by changing the seed
<AgentAvatar seed={draftSeed} name="Preview" size="xl" />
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

- Do: persist the seed (or derive it from a stable field) so the face never changes under the user.
- Do: omit `name` when a visible label sits next to it (lists, Select options).
- Don't: use it for people; don't pass user text as markup (it is only hashed).

## Theming hooks

Tokens: `--polvo-avatar-<1..8>-bg`, `--polvo-avatar-<1..8>-accent`, `--polvo-avatar-ink`, `--polvo-avatar-light`, `--polvo-avatar-blush`, `--polvo-radius-full`. Light and dark values live in `theme/tokens.css`.
The root sets `--polvo-agent-avatar-bg` / `--polvo-agent-avatar-accent` inline to the seeded palette; `data-palette="<n>"` exposes the index.

| Class                                    | Meaning                         |
| ---------------------------------------- | ------------------------------- |
| `.polvo-agent-avatar`                      | root `<span>`                   |
| `.polvo-agent-avatar--xs/--sm/--md/--lg/--xl` | size                         |
| `.polvo-agent-avatar__bg`, `__accent`      | background fill / accent shape  |
| `.polvo-agent-avatar__face`, `__eyes`, `__brows`, `__cheeks` | face groups   |
| `.polvo-agent-avatar__ink`, `__light`, `__line`, `__fill-line`, `__tongue` | feature paints |

```css
.polvo-agent-avatar[data-palette="1"] {
  --polvo-agent-avatar-bg: var(--polvo-accent-subtle);
}
```

## Accessibility

- With `name`: root is `role="img"` + `aria-label={name}`; the `<svg>` is `aria-hidden`.
- Without `name`: whole avatar is `aria-hidden` (pair it with visible text).
- Clip-path ids come from `useId`, so any number of avatars can share a page.
