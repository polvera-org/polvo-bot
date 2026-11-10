# Gallery

Thumbnail grid with a lightbox for 1 to 24 images. The lightbox is pure CSS (`:target`), so it needs no script.

## Import

```tsx
import { Gallery } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `images` | `(SiteImageSource & { caption? })[]` | required | **max 24** (throws); every image needs `alt` |
| `columns` | `2 \| 3 \| 4` | `3` | wide-screen columns; 2 on tablets |
| `id` | `string` | generated | anchor id; the lightbox closes back to it |

## Examples

```tsx
<Gallery columns={3} images={[
  { src: "/assets/a-960.jpg", width: 960, height: 640, alt: "Croissants on a tray", caption: "Butter croissants" },
  { src: "/assets/b-960.jpg", width: 960, height: 640, alt: "Chocolate cake" },
]} />
```

Library image: `src` is `media:<id>` from `media.list`, with its `width` / `height`; the build fills `srcSet`, `sizes` and webp.

```tsx
<Gallery images={[
  { src: "media:<id>", width: 2000, height: 1200, alt: "Croissants on a tray", caption: "Butter croissants" },
  { src: "media:<id>", width: 1600, height: 1600, alt: "Chocolate cake" },
]} />
```

## Do / Don't

- Do: give each image its own alt text.
- Do: pass `srcSet` so thumbnails stay light; the lightbox reuses it with `sizes="100vw"`.
- Don't: use it for one hero image (use `Image`) or more than 24 images.

## Theming hooks

Tokens read: `--polvo-site-radius`, `--polvo-site-surface-alt`, `--polvo-site-lightbox-bg`, `--polvo-site-lightbox-fg`, `--polvo-site-gap`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-gallery` | root |
| `.polvo-site-gallery__grid` | thumbnails |
| `.polvo-site-lightbox` | full-size view (shown on `:target`) |
| `.polvo-site-lightbox__nav` | previous/next links |
| `.polvo-site-lightbox__close` | close link |

## Accessibility

- Each thumbnail is a link named "View larger: <alt>"; each view is a labelled group ("Image 2 of 10"). Previous/next wrap around.
- Known limits of the script-free design: Escape does not close it and focus is not trapped; the browser Back button and the Close link both close it.
