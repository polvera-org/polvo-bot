# Hero

Page opener: headline, subline, optional picture and one or two buttons. Use once, at the top of the home page.

## Import

```tsx
import { Hero } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `heading` | `string` | required | rendered as `h1` by default |
| `headingLevel` | `1 \| 2 \| 3 \| 4` | `1` |  |
| `eyebrow` | `string` | - | small line above the heading |
| `subheading` | `string` | - |  |
| `image` | `SiteImageSource` | - | processed image (`src`, `srcSet`, `sizes`, `width`, `height`, **`alt`** required). Loaded eagerly: it is the LCP |
| `media` | `ReactNode` | - | art that is not a processed image (inline SVG, canvas, coded mock). Sits straight on the page, no frame. `image` wins when both are set |
| `actions` | `[SiteAction] \| [SiteAction, SiteAction]` | - | one or two buttons; the second is usually `variant: "secondary"` |

## Examples

```tsx
<Hero
  heading="Bread baked every morning"
  subheading="Sourdough, pastries and coffee."
  image={{ src: "/assets/hero-960.jpg", srcSet: "/assets/hero-480.jpg 480w, /assets/hero-960.jpg 960w", sizes: "(min-width: 800px) 50vw, 100vw", width: 960, height: 640, alt: "The bakery counter" }}
  actions={[{ label: "See the menu", href: "#menu" }, { label: "Call us", phone: "+55 11 3333-4444", variant: "secondary" }]}
/>
```

Library image: `src` is `media:<id>` from `media.list`, with its `width` / `height`; the build fills `srcSet`, `sizes` and webp.

```tsx
<Hero heading="Bread baked every morning"
  image={{ src: "media:<id>", width: 2000, height: 1200, alt: "The bakery counter" }} />
```

## Do / Don't

- Do: use the owner's real photo with meaningful alt text.
- Do: keep the headline short; put detail in `Section`s below.
- Don't: invent claims for `eyebrow` or `subheading` (years in business, awards, ratings).
- Don't: add a second Hero or a third button.

## Theming hooks

Tokens read: `--polvo-site-hero-bg`, `--polvo-site-hero-fg`, `--polvo-site-heading`, `--polvo-site-primary`, `--polvo-site-font-label`, `--polvo-site-label-size`, `--polvo-site-lede-size`, `--polvo-site-gap`, `--polvo-site-section-y`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-hero` | root (`[data-has-image]` when a picture or `media` is set) |
| `.polvo-site-hero__copy` | text column |
| `.polvo-site-hero__heading` | heading |
| `.polvo-site-hero__media` | picture or `media` wrapper |

## Accessibility

- `<section>` labelled by its heading (`aria-labelledby`).
- Image keeps intrinsic width/height (no layout shift).
