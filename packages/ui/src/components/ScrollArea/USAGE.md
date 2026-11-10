# ScrollArea

Div wrapper that scrolls with the themed scrollbars and an optional max height. Use it whenever content can overflow instead of a raw `overflow: auto` div.

## Import

```tsx
import { ScrollArea } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop        | Type                                    | Default | Notes                                       |
| ----------- | --------------------------------------- | ------- | ------------------------------------------- |
| `maxHeight` | `number \| string`                      | -       | number = px; string = any CSS length        |
| `...rest`   | native `<div>` attributes               | -       | `ref` forwarded; `className` merged last    |

## Examples

```tsx
<ScrollArea maxHeight={240}>
  <p>Long content…</p>
</ScrollArea>
```

```tsx
<ScrollArea maxHeight="50vh" style={{ padding: "var(--polvo-space-3)" }}>
  {items.map((i) => (
    <div key={i.id}>{i.label}</div>
  ))}
</ScrollArea>
```

## Do / Don't

- Do: use `maxHeight` to cap height; use a string for viewport-relative limits.
- Don't: hand-write `overflow: auto` or restyle native scrollbars.
- Don't: use it as a layout container for things that never overflow.

## Theming hooks

Tokens: `.polvo-scroll` reads `--polvo-border` for the scrollbar thumb; colors/spacing come from your content. See `theme/base.css`.

| Class              | Meaning                       |
| ------------------ | ----------------------------- |
| `.polvo-scroll`      | themed scrollbars (shared)    |
| `.polvo-scroll-area` | ScrollArea root (overscroll)  |

```css
.polvo-scroll-area { border-radius: var(--polvo-radius-md); }
```

## Accessibility

- Generic scrollable container; add `tabIndex={0}` and `role="region"` + `aria-label` when it holds scrollable content keyboard users must reach.
- Scrollbars are themed via `.polvo-scroll`, never the browser default.
