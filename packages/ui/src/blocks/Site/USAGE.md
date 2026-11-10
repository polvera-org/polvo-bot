# Site

Root wrapper of a site page: scopes all block CSS under `.polvo-site` and sets the language of built-in strings. Every other block goes inside it.

## Import

```tsx
import { Site, SiteLocaleProvider, useSiteLocale } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `locale` | `"en" \| "pt-BR"` | `"en"` | language of built-in strings (menu, weekdays, "Closed", "Skip to content"…). Owner content is never translated |
| `...rest` | `<div>` attributes | - | passed through |

## Examples

```tsx
<Site locale="pt-BR">
  <SiteNav name="Padaria Silva" links={[]} />
  <main id="main">{/* blocks */}</main>
  <Footer name="Padaria Silva" year={2026} />
</Site>
```

## Do / Don't

- Do: wrap the whole page once, put page content in `<main id="main">` (the skip link targets it).
- Do: set the same language on `<html lang>`.
- Don't: nest `Site` inside `Site`, or render blocks outside it.
- Don't: read the clock or `window` while rendering a page (SSR must be deterministic).

## Theming hooks

Tokens read: `--polvo-site-bg`, `--polvo-site-text`, `--polvo-site-font-body`, `--polvo-site-font-heading`, `--polvo-site-heading-weight`, `--polvo-site-h1-size`, `--polvo-site-h2-size`, `--polvo-site-h3-size`, `--polvo-site-text-size`, `--polvo-site-leading`, `--polvo-site-container`, `--polvo-site-gutter`, `--polvo-site-radius*`, `--polvo-site-primary*`, `--polvo-site-focus`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site` | root |
| `.polvo-site-container` | centered content column (+ `--narrow`) |
| `.polvo-site-button` | button-styled link (`--primary`, `--secondary`) |
| `.polvo-site-actions` | row of buttons |
| `.polvo-site-skip` | skip link |

## Accessibility

- Provides `useSiteLocale()` returning `{ locale, strings }` for custom blocks.
- Honors `prefers-reduced-motion` for every block transition.
- Light/dark follow the OS (or `data-theme` on `<html>`) through the aliased tokens.
