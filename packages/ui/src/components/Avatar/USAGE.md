# Avatar

Circular user/space image with an initials fallback. Use for people or spaces, not as a generic icon (use an icon component).

## Import

```tsx
import { Avatar } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                       | Default | Notes                                          |
| ---------- | -------------------------- | ------- | ---------------------------------------------- |
| `src`      | `string`                   | -       | image URL; broken/missing image shows initials |
| `name`     | `string`                   | -       | accessible name, also used to derive initials  |
| `initials` | `string`                   | -       | explicit initials, overrides the derived ones  |
| `size`     | `"xs" \| "sm" \| "md" \| "lg"` | `"md"`  | 20px / 24px / 32px / 40px                  |
| `kind`     | `"person" \| "agent"`      | `"person"` | `agent` = accent-subtle circle + sparkle glyph (ignores `src`/initials) so "done by Polvo" is recognizable |
| `...rest`  | native `<span>` attributes | -       | `ref` forwarded; `className` merged last       |

Initials: first letter of the first and last word (`"Ada Lovelace"` → `AL`), or the first two letters of a single word (`"Ada"` → `AD`).

## Examples

```tsx
<Avatar src="/ada.png" name="Ada Lovelace" />
```

```tsx
<Avatar name="Grace Hopper" size="lg" />
```

```tsx
<Avatar kind="agent" name="Polvo" size="xs" />
```

## Do / Don't

- Do: pass `name` so the fallback is announced and initials can be derived.
- Don't: omit `name` on meaningful avatars (the fallback becomes `aria-hidden`).
- Don't: use `src` as the only label; the `alt` comes from `name`.

## Theming hooks

Tokens: `--polvo-surface-2`, `--polvo-text-muted`, `--polvo-accent` + `--polvo-accent-subtle` (agent), `--polvo-text-xs`, `--polvo-text-sm`, `--polvo-text-md`, `--polvo-weight-medium`, `--polvo-radius-full`.

| Class                       | Meaning           |
| --------------------------- | ----------------- |
| `.polvo-avatar`               | root              |
| `.polvo-avatar--xs/--sm/--md/--lg` | size         |
| `.polvo-avatar--agent`, `.polvo-avatar__glyph` | agent kind |
| `.polvo-avatar__image`        | `<img>`           |
| `.polvo-avatar__initials`     | initials fallback |

```css
.polvo-avatar {
  background-color: var(--polvo-accent-subtle);
  color: var(--polvo-accent);
}
```

## Accessibility

- With `src`: a real `<img>` with `alt={name}`.
- Fallback: the initials span gets `role="img"` + `aria-label={name}`.
- Without `name` the fallback is `aria-hidden`; always pass `name` for meaningful avatars.
