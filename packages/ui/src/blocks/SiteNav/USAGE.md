# SiteNav

Site header: skip link, brand (logo + name), up to 6 links and an optional CTA. On phones the links collapse behind a menu button that needs no script.

## Import

```tsx
import { SiteNav } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `name` | `string` | required | business name; always text, it is the home link's accessible name |
| `logo` | `Omit<SiteImageSource, "alt">` | - | decorative image before the name |
| `mark` | `ReactNode` | - | inline SVG mark drawn in `currentColor`, so it follows the theme. Decorative. `logo` wins when both are set |
| `homeHref` | `string` | `"/"` |  |
| `links` | `{ label; href; current? }[]` | required | **max 6** (throws). `href` = page path or `#anchor`; unsafe schemes are dropped. `current` sets `aria-current="page"` |
| `cta` | `SiteAction` | - | one button: `{ label, href }` or `{ label, whatsapp }` / `phone` / `email` |
| `extra` | `ReactNode` | - | trailing controls after the links (a theme toggle). Kit components only |
| `mainId` | `string` | `"main"` | id of `<main>` for the skip link |

## Examples

```tsx
<SiteNav
  name="Silva Bakery"
  links={[{ label: "Menu", href: "#menu" }, { label: "Visit", href: "#visit" }]}
  cta={{ label: "Order on WhatsApp", whatsapp: "+55 11 91234-5678" }}
/>
```

Library image: `src` is `media:<id>` from `media.list`, with its `width` / `height`; the build fills `srcSet`, `sizes` and webp.

```tsx
<SiteNav name="Silva Bakery" logo={{ src: "media:<id>", width: 64, height: 64 }}
  links={[{ label: "Menu", href: "#menu" }]} />
```

## Do / Don't

- Do: put it first inside `<Site>`, before `<main>`.
- Do: link to sections by `#id` on single-page sites.
- Don't: pass more than 6 links; group them or drop some.
- Don't: use the logo as the only brand text; `name` is required.

## Theming hooks

Tokens read: `--polvo-site-bg`, `--polvo-site-text`, `--polvo-site-border`, `--polvo-site-primary`, `--polvo-site-focus`, `--polvo-site-font-heading`, `--polvo-site-heading-stretch`, `--polvo-site-font-label`, `--polvo-site-label-size`, `--polvo-site-rule`, `--polvo-site-radius`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-nav` | `<header>` root |
| `.polvo-site-nav__brand` | home link |
| `.polvo-site-nav__mark` | inline mark wrapper |
| `.polvo-site-nav__extra` | trailing controls wrapper |
| `.polvo-site-nav__menu` | `<nav>` |
| `.polvo-site-nav__list` | link list |
| `.polvo-site-nav__link` | a link |
| `.polvo-site-nav__burger` | mobile menu button (label) |

## Accessibility

- Landmarks: `<header>` plus `<nav aria-label>` (localized). Skip link is the first focusable element.
- Mobile menu is a visually hidden checkbox + label: Tab to it, Space toggles. Collapsed links are `display: none`, so they are not announced or focusable until opened.
- Menu button is 44px; visible focus ring.
