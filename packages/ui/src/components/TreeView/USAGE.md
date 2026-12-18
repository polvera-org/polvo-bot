# TreeView

An accessible tree over flat rows: folders and files, outline-style lists. The caller owns the open state and the data (lazy loading included); the kit draws the rows and handles the keyboard.

## Import

```tsx
import { TreeView, type TreeItem } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop         | Type                  | Default  | Notes                                                                          |
| ------------ | --------------------- | -------- | ------------------------------------------------------------------------------ |
| `items`      | `readonly TreeItem[]` | required | visible rows in order, flattened; children follow their branch when `expanded` |
| `onToggle`   | `(id) => void`        | required | a branch row was clicked, or Right/Left/Enter/Space on one                     |
| `onActivate` | `(id) => void`        | required | a leaf row was clicked, or Enter/Space on one                                  |
| `aria-label` | `string`              | required | names the tree                                                                 |
| `emptyText`  | `string`              | -        | shown when `items` is empty                                                    |
| `className`  | `string`              | -        |                                                                                |

`TreeItem`: `id`, `label`, `depth` (0 = root), `kind` (`"branch" \| "leaf"`), `expanded`, `icon`, `detail` (dim text at the end), `trailing` (a small mark after the detail: a `Badge`, a status letter; the kit does not know what it means), `actions` (the row's own `Menu` behind a small `IconButton` with `tabIndex={-1}`; see below), `title` (tooltip when `label` is not a string), `disabled`, `selected`, `draggable` (see Dragging).

## Keys

One tab stop (the last focused row, else the selected one, else the first). Up/Down move, Home/End jump, Right opens a closed branch or moves to its first child, Left closes an open branch or moves to the parent, Enter and Space activate. Disabled rows take focus but do nothing. On a row with `actions`, Shift+F10, the context-menu key and a right click press its first button (open its menu); Escape, Left or Up on that button go back to the row.

## Dragging

A row with `draggable` can be carried with the mouse: left button, after the pointer moves 6 px. The tree only reports where the pointer is (`onDragMove`, `onDrop`); the caller decides what is under it and draws any preview. The row gets `polvo-tree__row--dragging` while carried, and the click the release would make on it is swallowed. Presses on the row's `actions`, a `button`, a link or an input never start a drag. Escape, the window losing focus and unmounting cancel with `onDragMove(id, null)`; after Escape the release is still swallowed and drops nothing. Mouse only: keys, the row menu and touch scrolling are unchanged.

The same carry is exported as `useRowDrag(onDragMove, onDrop)` for a list that is not a tree (the sidebar's chats under an agent): `startDrag(event, id, ignore?)` from the row's `mousedown`, `draggingId` while carried. `ignore` is the selector of what never starts a drag (default: the tree's actions, buttons, links and inputs); a row that is itself a link passes `"input"`, and the browser's own link drag is stopped while one is carried.

## Example

```tsx
<TreeView
  aria-label="Files"
  items={[
    {
      id: "src",
      label: "src",
      depth: 0,
      kind: "branch",
      expanded: true,
      icon: <Icon icon={FolderIcon} />,
    },
    {
      id: "src/a.ts",
      label: "a.ts",
      depth: 1,
      kind: "leaf",
      selected: true,
      trailing: <span>M</span>,
    },
  ]}
  onToggle={toggle}
  onActivate={open}
/>
```

## Do / Don't

- Do: keep `id` stable (a path), so focus and open state survive a refetch.
- Don't: put interactive controls in `label`, `detail` or `trailing`; the row is the control. The one exception is `actions`, a single menu trigger kept out of the tab order.
- Don't: nest rows; pass the flat list with `depth`.
