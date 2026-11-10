# CountBadge

Small pill with a count, or a dot: unread messages, things waiting for you.

## Import

```tsx
import { CountBadge } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                                             | Default    | Notes                                    |
| --------- | ------------------------------------------------ | ---------- | ---------------------------------------- |
| `count`   | `number`                                         | `0`        | 0 or less renders nothing (unless `dot`) |
| `max`     | `number`                                         | `99`       | above it reads "99+"                     |
| `tone`    | `"accent" \| "warning" \| "danger" \| "neutral"` | `"accent"` | unread / needs you / failed / quiet      |
| `dot`     | `boolean`                                        | `false`    | a plain dot with no number               |
| `label`   | `string`                                         | -          | meaning for screen readers: "3 unread"   |
| `...rest` | native `<span>` attributes                       | -          | `ref` forwarded                          |

## Examples

```tsx
<CountBadge count={thread.unreadCount} label={`${thread.unreadCount} unread`} />
<CountBadge dot tone="warning" label="needs your OK" />
```

## Do / Don't

- Do: use it for a number of things waiting. For a state word ("Draft", "Paused") use `Badge`.
- Don't: show a zero.

## Theming hooks

Tokens: `--polvo-accent`, `--polvo-accent-contrast`, `--polvo-warning`, `--polvo-danger`, `--polvo-surface-3`, `--polvo-radius-full`, `--polvo-text-xs`.

| Class                                                               | Element |
| ------------------------------------------------------------------- | ------- |
| `.polvo-count-badge`, `--accent/--warning/--danger/--neutral/--dot` | root    |

## Accessibility

- Decorative (`aria-hidden`) unless `label` is given; then the label is read instead of the bare number.
- Never the only signal: the row's text or accessible name carries the state too.
