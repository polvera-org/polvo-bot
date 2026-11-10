# Footer

Page footer: name, short contact, social links, copyright and small print. This is the owner's footer; the platform adds its own "Built with Polvo" line separately.

## Import

```tsx
import { Footer } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `name` | `string` | required |  |
| `tagline` | `string` | - |  |
| `contact` | `{ address?; phone?; whatsapp?; email? }` | - | phone/whatsapp/email become links |
| `social` | `{ label; href }[]` | - | unsafe schemes are dropped |
| `year` | `number` | - | prints `© <year> <name>`; pass it in, the block never reads the clock |
| `legal` | `string` | - | small print (CNPJ, notice) |

## Examples

```tsx
<Footer name="Silva Bakery" tagline="Baked fresh." year={2026}
  contact={{ phone: "+55 11 3333-4444" }}
  social={[{ label: "Instagram", href: "https://www.instagram.com/silvabakery" }]} />
```

## Do / Don't

- Do: use the same contact details as `ContactInfo`.
- Don't: add the platform's "Built with Polvo" line; the server adds it.
- Don't: put legal identifiers the owner did not give you.

## Theming hooks

Tokens read: `--polvo-site-footer-bg`, `--polvo-site-footer-fg`, `--polvo-site-border`, `--polvo-site-text-muted`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-footer` | `<footer>` root |
| `.polvo-site-footer__cols` | columns |
| `.polvo-site-footer__list` | contact / social lists |
| `.polvo-site-footer__legal` | copyright line |

## Accessibility

- `<footer>` is the page `contentinfo` landmark.
