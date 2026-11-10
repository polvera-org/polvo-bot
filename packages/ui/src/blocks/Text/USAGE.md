# Text

Rich text from Markdown (GFM). For prose only; use the structured blocks for menus, hours and contacts.

## Import

```tsx
import { Text } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `children` | `string` | required | Markdown source. Raw HTML is never rendered; only http(s), mailto and `#` links survive |
| `align` | `"start" \| "center"` | `"start"` |  |
| `narrow` | `boolean` | `true` | reading width |
| `className` | `string` | - |  |

## Examples

```tsx
<Text>{"We bake **small batches** every morning.\n\n- Slow dough\n- Local flour"}</Text>
```

## Do / Don't

- Do: use `##`/`###` inside a Section whose heading is h2.
- Don't: embed HTML, scripts or iframes; they are not rendered.
- Don't: paste prices or hours into prose; use `PriceList` / `ContactInfo`.

## Theming hooks

Tokens read: `--polvo-site-narrow`, `--polvo-site-font-heading` (plus the Markdown tokens `--polvo-text`, `--polvo-accent`, `--polvo-border`)

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-text` | root |
| `.polvo-site-text--narrow` | reading width |

## Accessibility

- Headings, lists and tables are real semantic elements; heading levels come from the Markdown author.
