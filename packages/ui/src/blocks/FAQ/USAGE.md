# FAQ

Questions and answers as expandable disclosures. Built on `<details>`, so it works without a script.

## Import

```tsx
import { FAQ } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `items` | `{ question; answer }[]` | required | `answer` is plain text; a blank line starts a new paragraph |

## Examples

```tsx
<FAQ items={[{ question: "Do you deliver?", answer: "Yes, within 5 km.\n\nOrders before 6pm arrive next morning." }]} />
```

## Do / Don't

- Do: write answers from facts the owner gave.
- Don't: use Markdown or HTML in answers (plain text only).
- Don't: invent policies (refunds, delivery areas, guarantees).

## Theming hooks

Tokens read: `--polvo-site-border`, `--polvo-site-text-muted`, `--polvo-site-narrow`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-faq` | root |
| `.polvo-site-faq__item` | `<details>` |
| `.polvo-site-faq__question` | `<summary>` |
| `.polvo-site-faq__answer` | answer |

## Accessibility

- Native disclosure: Enter/Space toggles, announced as expandable. Chevron is drawn in CSS and follows the text color.
