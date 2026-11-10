# Testimonials

Customer quotes, each with author and optional role. Only quotes the owner supplied.

## Import

```tsx
import { Testimonials } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `items` | `{ quote; author; role? }[]` | required |  |
| `columns` | `1 \| 2 \| 3 \| 4` | one per item, max 3 |  |

## Examples

```tsx
<Testimonials items={[{ quote: "Best bread in town.", author: "Ana", role: "Regular customer" }]} />
```

## Do / Don't

- Do: use the exact words the owner gave you.
- Don't: write, paraphrase or invent testimonials, names or ratings. With none supplied, leave the block out.

## Theming hooks

Tokens read: `--polvo-site-surface`, `--polvo-site-border`, `--polvo-site-primary`, `--polvo-site-radius-lg`, `--polvo-site-text-muted`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-quote` | a quote card |
| `.polvo-site-quote__text` | `<blockquote>` |
| `.polvo-site-quote__author` | author |
| `.polvo-site-quote__role` | role |

## Accessibility

- Each quote is a `<figure>` with `<blockquote>` and `<figcaption>`.
