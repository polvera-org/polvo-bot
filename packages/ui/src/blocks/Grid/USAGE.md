# Grid

Responsive 1 to 4 column grid for children. Layout primitive; collapses to 2 columns on tablets and 1 on phones.

## Import

```tsx
import { Grid } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `columns` | `1 \| 2 \| 3 \| 4` | `3` | columns on wide screens |
| `as` | `"div" \| "ul" \| "ol"` | `"div"` | use `ul`/`ol` when every child is an `<li>` |
| `...rest` | element attributes | - |  |

## Examples

```tsx
<Grid columns={2}>
  <Image {...a} />
  <Image {...b} />
</Grid>
```

## Do / Don't

- Do: prefer `CardGrid`, `Gallery`, `Testimonials` when they fit; they use Grid already.
- Don't: use it for page layout columns (sidebars); it is for peer items.
- Don't: set `columns={4}` for text-heavy children.

## Theming hooks

Tokens read: `--polvo-site-gap`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-grid` | root, `[data-columns]` |

## Accessibility

- `ul`/`ol` variants keep list semantics; do not put non-`li` children inside them.
