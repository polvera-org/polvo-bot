# SplitView

Panes in a row or a column with a border between each two that the owner drags, or moves with the arrow keys, to resize them. One level per `SplitView`: a tree of panes is a `SplitView` inside a child of another, running the other way.

## Import

```tsx
import { SplitView, sizesAfterResize } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in site template + apps/web).

## Props

| Prop       | Type                                     | Default                  | Notes                                                                                                           |
| ---------- | ---------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `dir`      | `"row" \| "col"`                         | required                 | `row`: side by side. `col`: one above the other                                                                 |
| `sizes`    | `number[]`                               | required                 | one positive weight per child, drawn as its share of their sum; a bad one draws as `1 / n`                      |
| `children` | `ReactNode`                              | required                 | one child per size, in order; key them when they can move                                                       |
| `onResize` | `(index: number, share: number) => void` | required                 | the border after child `index` moved: child `index` should take `share` (0 to 1, 4 decimals) of the whole split |
| `label`    | `string`                                 | required                 | names the split (`role="group"`) and its borders ("Resize Tabs refactor")                                       |
| `minPx`    | `{ row: number; col: number }`           | `{ row: 200, col: 120 }` | the least a pane can be dragged to: `row` a width, `col` a height, in CSS pixels                                |
| `...rest`  | native `<div>` attributes                | -                        | passed through to the root; ref forwarded                                                                       |

Controlled: nothing moves for good until `sizes` change. `sizesAfterResize(sizes, index, share)` returns the new sizes (summing to 1, 4 decimals; the same array when nothing changes). If you ignore `onResize`, the panes go back to `sizes` when the drag ends.

## Examples

```tsx
const [sizes, setSizes] = useState([0.5, 0.5]);

<SplitView
  dir="row"
  sizes={sizes}
  label="Tabs refactor"
  onResize={(i, share) => setSizes((s) => sizesAfterResize(s, i, share))}
>
  <ChatPane key="p_ayan001" />
  <FilePane key="p_file001" />
</SplitView>;
```

```tsx
// a tree: Ayan beside (tabs.ts over Vero). Each split keeps its own sizes.
<SplitView dir="row" sizes={[0.5, 0.5]} label="Tabs refactor" onResize={resizeAt([])}>
  <ChatPane key="p_ayan001" />
  <SplitView key="right" dir="col" sizes={[0.6, 0.4]} label="Right side" onResize={resizeAt([1])}>
    <FilePane key="p_file001" />
    <ChatPane key="p_vero001" />
  </SplitView>
</SplitView>
```

## How it behaves

- **Pointer**: drag a border. The panes follow the pointer without a render, and `onResize` is called once, when it is let go. A press and release without a move calls nothing. Escape during the drag (wherever the focus is: the press does not move it), or a cancelled pointer, puts the border back and calls nothing. While a drag is on, that Escape is taken by the split and stops there: a menu or dialog open at the same time does not get it. One drag at a time: a second pointer pressed meanwhile is ignored. The border keeps the distance it was grabbed at, so it does not jump to the pointer.
- **Keyboard**: each border is a focusable separator. On a `row` split Left and Right move it 16 px (64 px with Shift), on a `col` split Up and Down; Home and End move it to its ends. Each key calls `onResize` once. Other keys pass through.
- **Smallest sizes**: a border stops where a pane on either side would go under `minPx`. A side holding a nested split keeps room for all of it: the sum of its panes when the nested split runs the same way, the largest when it runs the other way (each nested split's own `minPx`). With too little room for both, the border sits where both fall short of their least by the same share, and does not move.
- **No room measured** (the split is hidden): keys pass through and a drag does not start.
- **Cells**: each child sits in a cell that is a flex column with `overflow: hidden`; give the child `flex: 1` to fill it.
- **Reduced motion**: the border's highlight does not fade under `prefers-reduced-motion: reduce`.

## Do / Don't

- Do: keep sizes in your own state or store and pass them back; save them on `onResize`, not while dragging.
- Do: nest the other way (`row` in `col`) for a tree; a split of the same `dir` inside another is better flattened into it.
- Do: pass the readable minimum you need (`minPx={{ row: 240, col: 150 }}`) when panes hold more than a line of text.
- Don't: put the split in a box with no height: a `col` split needs one to share.
- Don't: style a raw `<div>` as a draggable border; use this.

## Theming hooks

Tokens read (override on `:root` in your CSS file):
`--polvo-border`, `--polvo-border-strong`, `--polvo-focus-ring`, `--polvo-duration-fast`, `--polvo-ease-standard`

Stable class names (restyle with plain unlayered CSS, no `!important`):

| Class                             | Element / state                                               |
| --------------------------------- | ------------------------------------------------------------- |
| `.polvo-split`                    | root                                                          |
| `.polvo-split--row`, `--col`      | the way it runs                                               |
| `.polvo-split--resizing`          | a border is being dragged (no text selection)                 |
| `.polvo-split__cell`              | the box around each child                                     |
| `.polvo-split__divider`           | each border: a 1 px line in a 9 px grab band (25 px on touch) |
| `.polvo-split__divider--dragging` | the border being dragged                                      |

State attributes used for styling (stable): `[data-dir]`, `:focus-visible` on the border.

```css
/* example override: a heavier border */
.polvo-split__divider {
  background-color: var(--polvo-border-strong);
}
```

## Accessibility

- The root is `role="group"` named by `label`. Each border is `role="separator"` with `aria-orientation` (`vertical` between side-by-side panes, `horizontal` between stacked ones), `aria-valuenow` (where it sits, in percent of the split, 0 to 100, updated while dragging) and `aria-controls` naming the pane before it. `aria-valuemin` and `aria-valuemax` are where it can really go (the smallest sizes), measured when it gets the focus, is pressed or moved by a key; before that the ARIA defaults (0 and 100) apply.
- Borders are named "Resize ‹label›", or "Resize ‹label›, border 2 of 3" when there are several.
- Keyboard: Tab reaches each border; arrows on the split's axis, Shift+arrows, Home, End (see above). Focus stays on the border.
- The focused border shows a 3 px line in the focus-ring colour.
