# Drawer

A modal panel that slides in from the start edge (or the end edge with `side="end"`). The phone's way to hold navigation (the place strip beside a section's sidebar). Not for short tasks: that is `Sheet`.

## Import

```tsx
import { Drawer } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop              | Type                     | Default   | Notes                                                                         |
| ----------------- | ------------------------ | --------- | ----------------------------------------------------------------------------- |
| `open`            | `boolean`                | required  |                                                                               |
| `onClose`         | `() => void`             | required  | Escape (focus inside), the scrim and a swipe toward its edge                  |
| `label`           | `string`                 | required  | `aria-label` of the dialog                                                    |
| `id`              | `string`                 | -         | for the opener's `aria-controls`                                              |
| `initialFocusRef` | `RefObject<HTMLElement>` | -         | defaults to the first focusable                                               |
| `returnFocusRef`  | `RefObject<HTMLElement>` | -         | defaults to the element focused when it opened                                |
| `side`            | `"start" \| "end"`       | `"start"` | the edge it slides in from; `"end"` is the right edge in a left-to-right page |
| `className`       | `string`                 | -         | `ref` forwarded to the panel                                                  |

## Behaviour

- Portaled to `body`; the other children of `body` get `inert` while open.
- With `side="end"` the panel sits on the end edge, with its border on the inline start, safe-area padding on the right, and slides from `+100%` (`-100%` in RTL).
- Width `min(360px, 100vw - 48px)`, full height including safe areas. Slides in 200ms (`transform`); no motion under `prefers-reduced-motion`.
- Tab and Shift+Tab wrap inside. Escape closes only when focus is inside the panel, so a `Sheet` opened from it gets Escape first.
- A touch or pen swipe toward the drawer's edge (over 64px, or fast) closes; with `side="end"` that is `dx > 0` in a left-to-right page and `dx < 0` in a right-to-left one (read from the panel's computed `direction`); vertical drags scroll (`touch-action: pan-y`).

## Example

```tsx
<Drawer open={open} onClose={() => setOpen(false)} label="Navigation">
  <nav aria-label="Main">…</nav>
</Drawer>
```
