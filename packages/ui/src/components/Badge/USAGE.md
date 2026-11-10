# Badge

Small inline status label. Use for short states ("Active", "Draft", "3 new"), not for actions (use Button) or counts that need a control.

## Import

```tsx
import { Badge } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                                                          | Default     | Notes           |
| --------- | ------------------------------------------------------------- | ----------- | --------------- |
| `variant` | `"neutral" \| "accent" \| "success" \| "warning" \| "danger"` | `"neutral"` | semantic color  |
| `dot`     | `boolean`                                                     | `false`     | quiet list style: 6px colored dot + muted text, no fill. Default choice inside list rows |
| `...rest` | native `<span>` attributes                                    | -           | `ref` forwarded |

## Examples

```tsx
<Badge>Draft</Badge>
```

```tsx
<Badge variant="success">Active</Badge>
<Badge variant="danger">Failed</Badge>
```

```tsx
<Badge variant="warning" dot>Pending</Badge>
<Badge variant="danger">2 days late</Badge>
```

Status only: color means something (green done/money in, amber waiting, red overdue). No badges for
static facts ("Bundled", roles): use plain muted text.

## Do / Don't

- Do: keep text to one or two words.
- Don't: use a Badge as a button or a link; wrap it in a Button/link if it must be clickable.
- Don't: encode meaning by color alone; the text carries the meaning.

## Theming hooks

Tokens: `--polvo-surface-2`, `--polvo-text-muted`, `--polvo-accent`, `--polvo-success`, `--polvo-warning`, `--polvo-danger`, `--polvo-accent-subtle`, `--polvo-success-subtle`, `--polvo-warning-subtle`, `--polvo-danger-subtle`, `--polvo-radius-full`, `--polvo-text-xs`, `--polvo-space-*`.

| Class                 | Meaning         |
| --------------------- | --------------- |
| `.polvo-badge`          | root            |
| `.polvo-badge--neutral` | neutral variant |
| `.polvo-badge--accent`  | accent variant  |
| `.polvo-badge--success` | success variant |
| `.polvo-badge--warning` | warning variant |
| `.polvo-badge--danger`  | danger variant  |
| `.polvo-badge--dot`, `.polvo-badge__dot` | dot style |

```css
.polvo-badge {
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
```

## Accessibility

- Plain inline `<span>` with no role: it is read as text.
- Color is decorative; the label text is the accessible content.
