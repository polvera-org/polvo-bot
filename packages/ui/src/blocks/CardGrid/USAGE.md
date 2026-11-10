# CardGrid

Cards in a grid, each with an optional image, a title, text and a link: specials, team, services.

## Import

```tsx
import { CardGrid } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `items` | `{ title; text?; image?; href? }[]` | required | `image` is a `SiteImageSource`; `href` makes the whole card the link (title is the link text) |
| `columns` | `1 \| 2 \| 3 \| 4` | `3` |  |
| `headingLevel` | `1 \| 2 \| 3 \| 4` | `3` | card title level |

## Examples

```tsx
<CardGrid columns={3} items={[
  { title: "Haircut", text: "45 minutes." , href: "#book" },
  { title: "Coloring", text: "Includes consultation." },
]} />
```

Library image: `src` is `media:<id>` from `media.list`, with its `width` / `height`; the build fills `srcSet`, `sizes` and webp.

```tsx
<CardGrid items={[
  { title: "Haircut", text: "45 minutes.", image: { src: "media:<id>", width: 1200, height: 800, alt: "A fresh haircut" } },
]} />
```

## Do / Don't

- Do: keep card text to one or two sentences.
- Do: use the same image ratio across cards (images are cropped to 4:3).
- Don't: invent staff names, bios or prices.
- Don't: put several links in one card; the title link covers the card.

## Theming hooks

Tokens read: `--polvo-site-surface`, `--polvo-site-border`, `--polvo-site-radius-lg`, `--polvo-site-shadow`, `--polvo-site-primary`, `--polvo-site-text-muted`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-card` | card (`[data-linked]` when clickable) |
| `.polvo-site-card__media` | image |
| `.polvo-site-card__title` | title |
| `.polvo-site-card__link` | title link |
| `.polvo-site-card__text` | text |

## Accessibility

- `<ul>` of `<li>`; the title is a heading and the link text. Focus ring shows on the whole card.
