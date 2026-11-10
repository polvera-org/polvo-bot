# Section

A page band with an optional heading and intro, then any content. Layout primitive: most blocks live inside one.

## Import

```tsx
import { Section } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in the site template). Every block must sit inside `<Site>`: the block CSS is scoped to `.polvo-site`-prefixed classes and the type reset applies only there.

## Props

| Prop | Type | Default | Notes |
| ---- | ---- | ------- | ----- |
| `id` | `string` | - | anchor for nav links; also names the heading id (`<id>-heading`) |
| `eyebrow` | `string` | - | small mono label above the heading ("02 The machine") |
| `heading` | `string` | - | when set the section is a labelled region |
| `headingLevel` | `1 \| 2 \| 3 \| 4` | `2` |  |
| `intro` | `string` | - | one sentence under the heading |
| `tone` | `"default" \| "alt" \| "accent"` | `"default"` | `alt` = tinted band, `accent` = primary-colored band |
| `width` | `"default" \| "narrow"` | `"default"` | `narrow` = reading width |
| `align` | `"start" \| "center"` | `"start"` | alignment of heading + intro |
| `layout` | `"stack" \| "spread"` | `"stack"` | `spread` = heading left, content right on wide screens, like a book spread |
| `...rest` | `<section>` attributes | - |  |

## Examples

```tsx
<Section id="menu" heading="Our menu" intro="Baked fresh every day.">
  <PriceList groups={groups} />
</Section>
```

## Do / Don't

- Do: alternate `default` and `alt` tones for rhythm.
- Do: give every Section a heading unless it holds a single self-describing block.
- Don't: skip heading levels (h2 then h4); use `headingLevel` for nesting.
- Don't: put a Section inside a Section.

## Theming hooks

Tokens read: `--polvo-site-bg`, `--polvo-site-surface-alt`, `--polvo-site-cta-bg`, `--polvo-site-cta-fg`, `--polvo-site-text`, `--polvo-site-text-muted`, `--polvo-site-section-y`, `--polvo-site-narrow`

Restyle by overriding `--polvo-site-*` tokens (or the `--polvo-*` tokens they alias) in your unlayered `theme.css`; never edit block code. Full token list: `packages/ui/src/theme/tokens.css` ("Site token layer").

| Class | Element |
| ----- | ------- |
| `.polvo-site-section` | root |
| `.polvo-site-section--alt / --accent` | tone |
| `.polvo-site-section__head` | heading + intro |
| `.polvo-site-section__heading` | heading |
| `.polvo-site-section__intro` | intro |

## Accessibility

- `<section aria-labelledby>` when a heading is given.
- Hash targets get `scroll-margin-top` so anchors are not hidden.
