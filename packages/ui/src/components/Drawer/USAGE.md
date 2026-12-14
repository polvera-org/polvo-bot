# Drawer

A modal panel that slides in from the start edge. The phone's way to hold navigation (the place strip beside a section's sidebar). Not for short tasks: that is `Sheet`.

## Import

```tsx
import { Drawer } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop              | Type                     | Default  | Notes                                              |
| ----------------- | ------------------------ | -------- | -------------------------------------------------- |
| `open`            | `boolean`                | required |                                                    |
| `onClose`         | `() => void`             | required | Escape (focus inside), the scrim and a start swipe |
| `label`           | `string`                 | required | `aria-label` of the dialog                         |
| `id`              | `string`                 | -        | for the opener's `aria-controls`                   |
| `initialFocusRef` | `RefObject<HTMLElement>` | -        | defaults to the first focusable                    |
| `returnFocusRef`  | `RefObject<HTMLElement>` | -        | defaults to the element focused when it opened     |
| `className`       | `string`                 | -        | `ref` forwarded to the panel                       |

## Behaviour

- Portaled to `body`; the other children of `body` get `inert` while open.
- Width `min(360px, 100vw - 48px)`, full height including safe areas. Slides in 200ms (`transform`); no motion under `prefers-reduced-motion`.
- Tab and Shift+Tab wrap inside. Escape closes only when focus is inside the panel, so a `Sheet` opened from it gets Escape first.
- A touch or pen swipe toward the start edge (over 64px, or fast) closes; vertical drags scroll (`touch-action: pan-y`).

## Example

```tsx
<Drawer open={open} onClose={() => setOpen(false)} label="Navigation">
  <nav aria-label="Main">…</nav>
</Drawer>
```
