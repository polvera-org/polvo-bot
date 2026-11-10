# Image

One responsive picture with required alt text and an optional caption. Takes an already-processed image; it never resizes or encodes.

## Import

```tsx
import { Image } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `src` | `string` | required | fallback file under `/assets/` |
| `srcSet / sizes` | `string` | - | responsive candidates |
| `width / height` | `number` | required | intrinsic pixels of `src` (prevents layout shift) |
| `alt` | `string` | **required** | describe the picture; `""` only if purely decorative |
| `sources` | `{ type; srcSet; sizes? }[]` | - | extra formats (webp) rendered as `<picture>` |
| `caption` | `string` | - | `<figcaption>` |
| `priority` | `boolean` | `false` | eager + high priority; only for the first image on screen |

## Examples

```tsx
<Image src="/assets/loaf-960.jpg" srcSet="/assets/loaf-480.jpg 480w, /assets/loaf-960.jpg 960w"
  sizes="(min-width: 800px) 50vw, 100vw" width={960} height={640}
  alt="A sourdough loaf on a wooden board" caption="Our sourdough" />
```

Library image: `src` is `media:<id>` from `media.list`, with its `width` / `height`; the build swaps in the URL of the largest jpeg/png variant (no `srcSet`).

```tsx
<Image src="media:<id>" width={2000} height={1200} alt="A sourdough loaf on a wooden board" />
```

## Do / Don't

- Do: write alt text that conveys what the photo shows.
- Do: pass the dimensions of the processed file.
- Don't: omit `alt` (it is a type error) or repeat the caption as alt.
- Don't: reference a remote URL; the site's policy blocks third-party images.

## Theming hooks

Tokens read: `--polvo-site-radius-lg`, `--polvo-site-surface-alt`, `--polvo-site-text-muted`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-image` | `<figure>` |
| `.polvo-site-image__caption` | caption |

## Accessibility

- `<figure>` + `<img alt>`; below-the-fold images are `loading="lazy"`.
