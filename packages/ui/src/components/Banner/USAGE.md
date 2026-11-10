# Banner

Inline message at the top of a list or form, e.g. "Couldn't load your tasks." + Try again. For transient feedback use `Toast`.

## Import

```tsx
import { Banner } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop        | Type                                            | Default  | Notes                                     |
| ----------- | ----------------------------------------------- | -------- | ----------------------------------------- |
| `tone`      | `"info" \| "success" \| "warning" \| "danger"`  | `"info"` | fill + icon color                         |
| `title`     | `ReactNode`                                     | -        | first line (medium weight)                |
| `children`  | `ReactNode`                                     | -        | muted detail                              |
| `action`    | `ReactNode`                                     | -        | one button, e.g. `<Button size="sm">Try again</Button>` |
| `onDismiss` | `() => void`                                    | -        | shows a "Dismiss" × button                |
| `icon`      | `ReactNode`                                     | tone icon| replace the icon                          |
| `...rest`   | native `<div>` attributes                       | -        | `ref` forwarded; `role` overridable       |

## Examples

```tsx
{query.isError ? (
  <Banner tone="danger" title="Couldn't load your tasks." action={<Button size="sm" onClick={() => query.refetch()}>Try again</Button>} />
) : null}
```

## Do / Don't

- Do: write for people; map validation errors to fields instead.
- Don't: show raw API messages or stack banners.

## Theming hooks

Tokens: `--polvo-surface-2`, `--polvo-{success,warning,danger}-subtle` (fills), `--polvo-{success,warning,danger}` (icon), `--polvo-text-muted`, `--polvo-radius-md`.

| Class                                 | Element         |
| ------------------------------------- | --------------- |
| `.polvo-banner`, `--info/--success/--warning/--danger` | root |
| `.polvo-banner__icon/__content/__title/__text/__action/__dismiss` | parts |

## Accessibility

- `role="alert"` for danger/warning, `role="status"` for info/success. Icon is `aria-hidden`.
