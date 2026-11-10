# TypingDots

Three dots that take turns: someone on the other side is busy.

## Import

```tsx
import { TypingDots } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                       | Default     | Notes                                          |
| --------- | -------------------------- | ----------- | ---------------------------------------------- |
| `label`   | `string`                   | `"working"` | read by screen readers; `""` when text says it |
| `...rest` | native `<span>` attributes | -           | `ref` forwarded                                |

## Examples

```tsx
<TypingDots />
<span><TypingDots label="" /> Working…</span>
```

## Do / Don't

- Do: pair it with words when there is room ("Working…").
- Don't: use it as a page loader; that is `Skeleton`.

## Theming hooks

Tokens: `currentColor` (inherits the text colour), `--polvo-duration-slow`.

| Class                                 | Element       |
| ------------------------------------- | ------------- |
| `.polvo-typing`, `.polvo-typing__dot` | root and dots |

## Accessibility

- `role="img"` with the label; `aria-hidden` when the label is empty.
- The dots stand still under `prefers-reduced-motion`.
