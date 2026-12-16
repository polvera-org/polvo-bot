# Reorderable

Lets the owner put a row or column of things in another order: drag with a mouse, press and drag on touch, or lift from the keyboard. It draws no container, no handle and no icon: you keep your own markup and Reorderable wraps each item. Built on dnd-kit, which only this component imports.

## Import

```tsx
import { Reorderable } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop            | Type                                  | Default  | Notes                                                                    |
| --------------- | ------------------------------------- | -------- | ------------------------------------------------------------------------ |
| `items`         | `{ id: string; label: string }[]`     | required | in the order drawn; `id` is stable, `label` is spoken                    |
| `axis`          | `"horizontal" \| "vertical"`          | required | the way the items run; the arrows on this axis move a lifted item        |
| `renderItem`    | `(item, state) => ReactNode`          | required | `state`: `dragging`, `lifted`, `pinned`                                  |
| `onReorder`     | `(ids: string[]) => void`             | required | all ids in the new order; not called for a drop in place                 |
| `pinned`        | `string[]`                            | `[]`     | cannot be lifted and keep their index; others never take their place     |
| `itemAs`        | `"div" \| "li"`                       | `"div"`  | the wrapper tag; use `li` inside your own `ul`                           |
| `itemClassName` | `string`                              | -        | class for each wrapper, for the parent's layout (flex, grid)             |
| `disabled`      | `boolean`                             | `false`  | no dragging at all                                                       |
| `onLiftChange`  | `(lifted: boolean) => void`           | -        | true while an item is held by pointer or keyboard; pause polling then    |
| `onDragMove`    | `(id, point: {x, y} \| null) => void` | -        | while a carried item's pointer is outside the list's box: the pointer, on every move; `null` once when it is back inside or the drag is cancelled out there |
| `onDropOutside` | `(id, point: {x, y}) => void`         | -        | let go outside the list's box: the pointer; the list does not reorder    |
| `strings`       | `Partial<ReorderableStrings>`         | English  | the live-region sentences                                                |

## Example

```tsx
<ul aria-label="Agents">
  <Reorderable
    items={agents.map((a) => ({ id: a.id, label: a.name }))}
    axis="vertical"
    itemAs="li"
    onReorder={saveOrder}
    renderItem={(item) => <ChatRow … />}
  />
</ul>
```

## How it behaves

- **Pointer**: an item moves after the pointer travels 6px, so a plain click or tap still activates it. A drag is locked to `axis`.
- **Touch**: press and hold for 250ms, then drag. A short tap activates; a swipe scrolls.
- **Keyboard**: focus the item's first focusable element (its link or button), press Space to lift, arrows on the axis to move, Space to drop, Escape to cancel. Enter still activates. While nothing is lifted, arrows and Space on other elements are not touched. Moving the focus away drops the item where it was. Focus stays on the moved item.
- **Live region**: each lift, move, drop and cancel is spoken, with the position: "Alpha, position 3 of 4."
- **Pinned**: a pinned item ignores Space, is never a drop target, and keeps its index. Put Settings last by pinning it.
- **Held items and polling**: while an item is held, items that arrive or leave are merged into the held order, so a refetch does not move it. Use `onLiftChange` to pause work that would reorder `items`.
- **Carried out of the list** (pointer and touch, with `onDragMove` or `onDropOutside`): "the list's box" is the element the items sit in (your `ul` or strip). Points are client coordinates. The first `onDragMove` comes with the first move after the drag starts, not at the point where it started. The item itself stays on its axis; draw your own drop preview from `onDragMove`. A drop outside calls `onDropOutside`, says "Dropped ‹label› outside the list." and does not reorder; no final `onDragMove(id, null)` follows it, so clear your drop preview in `onDropOutside`. Any other end of a carry that was outside (let go back inside, Escape, `disabled` turned on) sends `onDragMove(id, null)` first. A drop inside reorders as usual. Without `onDropOutside` a drop outside is a drop like any other, as before. The keyboard never carries an item out.
- **A thin list**: "outside" is the exact box, with no margin. On a 36 px tab strip a pointer drifting a few pixels below it already counts as outside. Whether a dead band around the strip is needed is for its caller to decide (multiplexing step 12): filter `onDragMove` points by your own margin, and treat a drop inside that band as a drop in place.
- **Reduced motion**: transitions are off under `prefers-reduced-motion: reduce`.

## Do / Don't

- Do: give every item a stable `id`; keep `items` in the order you store.
- Do: keep the first focusable element in an item the one that opens it (Space is taken by the lift).
- Don't: put a second reorderable list inside an item.
- Don't: add your own drag listeners to an item.

## Theming hooks

| Class                                   | Element / state                              |
| --------------------------------------- | -------------------------------------------- |
| `.polvo-reorderable__item`              | each wrapper                                 |
| `.polvo-reorderable__item--dragging`    | carried by pointer or touch                  |
| `.polvo-reorderable__item--lifted`      | held by the keyboard; a focus-ring outline   |
