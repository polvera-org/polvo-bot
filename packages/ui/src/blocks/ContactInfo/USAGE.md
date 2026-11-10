# ContactInfo

Where, when and how to reach the business: address, opening hours, phone, WhatsApp, email, Instagram and an "Open in Maps" link. Links only; nothing is embedded or fetched.

## Import

```tsx
import { ContactInfo } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `address` | `string \| string[]` | - | one string or one per line |
| `hours` | `Partial<Record<"mon"…"sun", { open; close }[] \| "closed">>` | - | `HH:MM` 24h as given; several ranges per day allowed; omitted days are not listed |
| `phone` | `string` | - | shown as given; `tel:` link from digits and `+` |
| `whatsapp` | `string` | - | number with country code; `https://wa.me/<digits>` |
| `whatsappMessage` | `string` | - | prefilled message |
| `email` | `string` | - | `mailto:` |
| `instagram` | `string` | - | `@handle`, `handle` or URL |
| `mapsUrl` | `string` | from `address` | override of the "Open in Maps" link |
| `headingLevel` | `1 \| 2 \| 3 \| 4` | `3` | level of the two card titles |

## Examples

```tsx
<ContactInfo
  address={["Rua das Flores, 10", "São Paulo - SP"]}
  phone="+55 11 3333-4444"
  whatsapp="+55 11 91234-5678"
  hours={{ mon: [{ open: "07:00", close: "19:00" }], sat: [{ open: "08:00", close: "12:00" }, { open: "14:00", close: "17:00" }], sun: "closed" }}
/>
```

## Do / Don't

- Do: pass only what the owner told you; every field is optional and absent ones are not rendered.
- Do: mark a day `"closed"` only if the owner said so.
- Don't: invent hours, addresses or phone numbers, or use placeholder digits.
- Don't: embed a map; `mapsUrl` is a link to a maps site.

## Theming hooks

Tokens read: `--polvo-site-surface`, `--polvo-site-border`, `--polvo-site-radius-lg`, `--polvo-site-text-muted`, `--polvo-site-gap`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-contact` | root |
| `.polvo-site-contact__card` | the contact card and the hours card |
| `.polvo-site-contact__card--hours` | hours card |
| `.polvo-site-contact__row` | a label/value pair |

## Accessibility

- Contact card is an `<address>`; both cards use `<dl>` pairs and have headings. Weekday names and "Closed" follow the site language.
