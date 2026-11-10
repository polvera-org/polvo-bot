# CTA

Full-width call-to-action band: heading, a line of text and buttons (WhatsApp, phone, email or any link).

## Import

```tsx
import { CTA } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `heading` | `string` | required |  |
| `headingLevel` | `1 \| 2 \| 3 \| 4` | `2` |  |
| `text` | `string` | - |  |
| `actions` | `SiteAction[]` | required | 1 to 3 buttons. `{ label, href }` or `{ label, whatsapp, message? }` / `{ label, phone }` / `{ label, email }` |

## Examples

```tsx
<CTA heading="Book your visit" text="We reply within the hour."
  actions={[{ label: "Message us on WhatsApp", whatsapp: "+55 11 91234-5678", message: "Hi! I'd like to book." }]} />
```

## Do / Don't

- Do: use the contact shortcuts instead of hand-building `wa.me` / `tel:` links.
- Do: use one clear primary action.
- Don't: add forms; sites have no form handling in this phase.
- Don't: use two bands back to back.

## Theming hooks

Tokens read: `--polvo-site-cta-bg`, `--polvo-site-cta-fg`, `--polvo-site-radius-button`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-cta` | root (a `Section` with tone accent) |
| `.polvo-site-cta__actions` | button row |

## Accessibility

- On the colored band the primary button is inverted (text color on fill) so it never disappears; contrast follows `--polvo-site-cta-fg` on `--polvo-site-cta-bg`.
