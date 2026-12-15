# Table

Styled semantic `<table>` assembled from parts, wrapped in a themed `.polvo-scroll` region. Use for tabular data; use cards for heterogeneous content.

## Import

```tsx
import {
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeaderCell,
  TableCell,
  TableEmpty,
} from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

### Table / TableHead / TableBody / TableRow / TableHeaderCell / TableCell

`...rest` are the native attributes of the underlying `<table>`, `<thead>`, `<tbody>`, `<tr>`, `<th>`, `<td>`; `ref` is forwarded and `className` merged last.

| Component         | Element    | Extra props                                                |
| ----------------- | ---------- | ---------------------------------------------------------- |
| `Table`           | `<table>`  | `layout?: "stack" \| "scroll"` (default `"stack"`)          |
| `TableHead`       | `<thead>`  | -                                                          |
| `TableBody`       | `<tbody>`  | -                                                          |
| `TableRow`        | `<tr>`     | `selected?: boolean` → `aria-selected` + `data-selected`   |
| `TableHeaderCell` | `<th>`     | `scope` (default `"col"`)                                  |
| `TableCell`       | `<td>`     | `label?: string` → `data-label`, shown before the value when rows stack (< 640px) |
| `TableEmpty`      | `<tr>`     | `colSpan?: number`; renders one centered, muted `<td>`     |

### `layout`

- `"stack"` (default): under 640px each row becomes a block and every cell shows its `label`
  before the value. For app tables whose columns have a name. Give every `TableCell` a `label`.
- `"scroll"`: the table stays a table at every width and the themed scroller scrolls it
  sideways when it is wider than its container. For tables whose columns have no single label
  (Markdown output, wide data). Adds `.polvo-table--scroll` and `.polvo-table__scroll--scroll`.

Either way the scroller is `max-width: 100%; overflow-x: auto`, so a wide table never widens
the page.

## Examples

```tsx
<Table aria-label="Members">
  <TableHead>
    <TableRow>
      <TableHeaderCell>Name</TableHeaderCell>
      <TableHeaderCell>Role</TableHeaderCell>
    </TableRow>
  </TableHead>
  <TableBody>
    <TableRow selected>
      <TableCell>Ada</TableCell>
      <TableCell>Engineer</TableCell>
    </TableRow>
  </TableBody>
</Table>
```

```tsx
<TableBody>
  {rows.length === 0 ? (
    <TableEmpty colSpan={2}>No members yet</TableEmpty>
  ) : (
    rows.map((r) => (
      <TableRow key={r.id} selected={r.id === current} onClick={() => select(r.id)}>
        <TableCell>{r.name}</TableCell>
        <TableCell>{r.role}</TableCell>
      </TableRow>
    ))
  )}
</TableBody>
```

Real tabular data only; record lists use `ListRow`. No outer frame, transparent sentence-case header,
12px cell padding, row hover overlay, tabular numbers. Under 640px each row stacks (unless
`layout="scroll"`); give every `TableCell` a `label` so values keep their column name. Cells keep
a minimum width and wrap at spaces, so a column with an empty header stays readable.

## Do / Don't

- Do: give the `Table` an `aria-label` or `aria-labelledby`.
- Do: match `TableEmpty`'s `colSpan` to the column count.
- Don't: build `<div>` grids; don't use a raw `<table>`.
- Don't: put interactive controls in a clickable row without stopping propagation.

## Theming hooks

Tokens: `--polvo-border`, `--polvo-numeric`, `--polvo-text`, `--polvo-text-muted`, `--polvo-selected-bg`, `--polvo-hover-overlay`, `--polvo-radius-md`, `--polvo-space-*`, `--polvo-text-sm|xs`, `--polvo-weight-medium`.

| Class                          | Meaning              |
| ------------------------------ | -------------------- |
| `.polvo-table__scroll`           | `.polvo-scroll` wrapper, `max-width: 100%`, `overflow-x: auto` |
| `.polvo-table__scroll--scroll`   | `layout="scroll"`: no card stacking under 640px |
| `.polvo-table`                   | `<table>`            |
| `.polvo-table--scroll`           | `layout="scroll"`: top-aligned cells |
| `.polvo-table__head` / `__body`  | sections             |
| `.polvo-table__row`              | `<tr>`               |
| `.polvo-table__row--selected`    | selected row         |
| `.polvo-table__header-cell`      | `<th>`               |
| `.polvo-table__cell`             | `<td>`               |
| `.polvo-table__empty`            | empty-state `<td>`   |

Selected rows set `background-color`; hover sets `background-image`, so selected+hover compose. State attributes: `[aria-selected="true"]`, `[data-selected]`.

```css
.polvo-table__header-cell { text-transform: uppercase; }
```

## Accessibility

- Native table semantics; `TableHeaderCell` defaults to `scope="col"`.
- `TableRow selected` sets `aria-selected="true"`.
- The scroll region uses `.polvo-scroll` (themed scrollbars), not the native default.
