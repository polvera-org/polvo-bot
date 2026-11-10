# PriceList

Menu, services or packages with prices, in groups. Amounts are decimal strings formatted for the site language.

## Import

```tsx
import { PriceList } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `groups` | `{ title?; items }[]` | required | item = `{ name; description?; price }` |
| `price` | `{ kind: "fixed" \| "from"; amount; currency } \| { kind: "on-request" }` | required | `amount` is a decimal string (`"12.50"`), `currency` an ISO code (`"BRL"`). `from` prints "From …" / "A partir de …" |
| `headingLevel` | `1 \| 2 \| 3 \| 4` | `3` | group title level |

## Examples

```tsx
<PriceList groups={[{
  title: "Breads",
  items: [
    { name: "Sourdough loaf", description: "800 g", price: { kind: "fixed", amount: "12.50", currency: "BRL" } },
    { name: "Wedding cake", price: { kind: "on-request" } },
  ],
}]} />
```

## Do / Don't

- Do: pass amounts as strings, exactly as the owner gave them.
- Do: use `on-request` when the owner has no price.
- Don't: guess a price or use `0.00` as a placeholder.
- Don't: pass floats or pre-formatted text (`"R$ 12,50"`).

## Theming hooks

Tokens read: `--polvo-site-border`, `--polvo-site-primary`, `--polvo-site-text-muted`, `--polvo-site-narrow`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-prices` | root |
| `.polvo-site-prices__group` | group |
| `.polvo-site-prices__item` | row |
| `.polvo-site-prices__name` | name |
| `.polvo-site-prices__price` | price (tabular figures) |

## Accessibility

- Groups are headed lists; each row reads "name, description, price".
