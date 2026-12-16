# PaneGlyph

A layout drawn small, 20 × 16: one rounded rect per pane, the active ones solid and the others
at 38%. It goes in a group tab's `media` slot, and anywhere a list of groups needs to show
their shape.

## Import

```tsx
import { PaneGlyph } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                      | Default  | Notes                                                                                   |
| --------- | ------------------------- | -------- | --------------------------------------------------------------------------------------- |
| `rects`   | `PaneGlyphRect[]`         | required | `{ id, x, y, w, h }`, each from 0 to 1 in the unit square (the layout's own rectangles) |
| `active`  | `string[]`                | required | ids drawn solid; the rest are dimmed. `[]` dims all                                     |
| `size`    | `number`                  | `20`     | width in px; height is 0.8 of it                                                        |
| `label`   | `string`                  | -        | "Layout, 3 panes". Without it the glyph is `aria-hidden`                                |
| `...rest` | native `<svg>` attributes | -        | `ref` forwarded                                                                         |

## Example

```tsx
<PaneGlyph
  rects={[
    { id: "a", x: 0, y: 0, w: 0.5, h: 1 },
    { id: "b", x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { id: "c", x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ]}
  active={["a"]}
/>
```

## Look

Each rect is inset by 0.6 and rounded by 1, so neighbours leave a hairline gap; a pane too small to
see is kept at one unit. Colour is `currentColor`: it follows the tab's text (`--polvo-text` on a
selected tab, muted on the others), in light and dark, with no token of its own.

## Do / Don't

- Do: pass the pair on stage as `active` on a phone, the focused pane elsewhere.
- Don't: use it as the only signal; the tab's `accessibleName` says "group of 3".
