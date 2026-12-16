# ContextMenu

A `Menu`'s panel opened at a point: right-click, long-press, the menu key. It keeps inside the
window (below-right of the point, flipped above it near the bottom, shifted near the edges).
Controlled: the app owns `open` and `point`. There is no trigger; the app listens for the event.

For a "⋯" button use `Menu`. Use `ContextMenu` when the place is a pointer position.

## Import

```tsx
import { ContextMenu, MenuItem, MenuSeparator } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop         | Type                       | Default  | Notes                                                                                                                                                            |
| ------------ | -------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`       | `boolean`                  | required |                                                                                                                                                                  |
| `point`      | `{ x: number; y: number }` | required | viewport coordinates (`clientX`, `clientY`); moving it while open moves the menu                                                                                 |
| `onClose`    | `() => void`               | required | Escape, a press outside, Tab, the owner scrolling the page (wheel or touch; a scroll the page does itself keeps it open), the window losing focus, a chosen item |
| `children`   | `ReactNode`                | required | `MenuItem`s and `MenuSeparator`s                                                                                                                                 |
| `aria-label` | `string`                   | required | names the menu: "Tab menu"                                                                                                                                       |
| `className`  | `string`                   | -        | on the panel                                                                                                                                                     |

`MenuItem` gains `shortcut?: string`: the key that does the same, shown at the end ("Alt+W"),
hidden from the item's name and set as `aria-keyshortcuts`. It is only a label; the app binds
the key.

## Behaviour

- `role="menu"`; Arrow Up/Down (wrapping, skipping disabled), Home, End move; Enter or Space
  chooses; Escape closes.
- Focus goes to the first enabled item on open. It returns to what had it before on Escape, Tab
  and a chosen item (so a dialog opened from `onSelect` returns there). A press outside closes
  without taking focus back from what was pressed.
- The browser's own menu does not open on the panel.

## Example

```tsx
const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

<div
  onContextMenu={(e) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  }}
>
  …
</div>
<ContextMenu
  open={menu !== null}
  point={menu ?? { x: 0, y: 0 }}
  onClose={() => setMenu(null)}
  aria-label="Tab menu"
>
  <MenuItem shortcut="Alt+W" onSelect={closeTab}>Close tab</MenuItem>
  <MenuItem disabled>Close other tabs</MenuItem>
  <MenuSeparator />
  <MenuItem shortcut="Alt+\" onSelect={splitRight}>Split right</MenuItem>
</ContextMenu>
```

## Not here

- Long-press and the menu key: the app turns them into a `point` (for the keyboard, the middle of
  the focused thing's rectangle).
- Submenus.
