# TreeView

An accessible tree over flat rows: folders and files, outline-style lists. The caller owns the open state and the data (lazy loading included); the kit draws the rows and handles the keyboard.

## Import

```tsx
import { TreeView, type TreeItem } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop         | Type                   | Default | Notes                                                    |
| ------------ | ---------------------- | ------- | -------------------------------------------------------- |
| `items`      | `readonly TreeItem[]`  | required | visible rows in order, flattened; children follow their branch when `expanded` |
| `onToggle`   | `(id) => void`         | required | a branch row was clicked, or Right/Left/Enter/Space on one |
| `onActivate` | `(id) => void`         | required | a leaf row was clicked, or Enter/Space on one            |
| `aria-label` | `string`               | required | names the tree                                           |
| `emptyText`  | `string`               | -       | shown when `items` is empty                              |
| `className`  | `string`               | -       |                                                          |

`TreeItem`: `id`, `label`, `depth` (0 = root), `kind` (`"branch" \| "leaf"`), `expanded`, `icon`, `detail` (dim text at the end), `trailing` (a small mark after the detail: a `Badge`, a status letter; the kit does not know what it means), `title` (tooltip when `label` is not a string), `disabled`, `selected`.

## Keys

One tab stop (the last focused row, else the selected one, else the first). Up/Down move, Home/End jump, Right opens a closed branch or moves to its first child, Left closes an open branch or moves to the parent, Enter and Space activate. Disabled rows take focus but do nothing.

## Example

```tsx
<TreeView
  aria-label="Files"
  items={[
    { id: "src", label: "src", depth: 0, kind: "branch", expanded: true, icon: <Icon icon={FolderIcon} /> },
    { id: "src/a.ts", label: "a.ts", depth: 1, kind: "leaf", selected: true, trailing: <span>M</span> },
  ]}
  onToggle={toggle}
  onActivate={open}
/>
```

## Do / Don't

- Do: keep `id` stable (a path), so focus and open state survive a refetch.
- Don't: put interactive controls in `label`, `detail` or `trailing`; the row is the control.
- Don't: nest rows; pass the flat list with `depth`.
