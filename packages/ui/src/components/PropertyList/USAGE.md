# PropertyList + Property

The label-left property grid at the top of a `SidePanel`: "Status · To do", "Due · Fri, Oct 31". Values are ghost fields that look like text until hovered.

## Import

```tsx
import { Property, PropertyList } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### PropertyList

| Prop      | Type                      | Default | Notes                            |
| --------- | ------------------------- | ------- | -------------------------------- |
| `...rest` | native `<div>` attributes | -       | `ref` forwarded. A 2-column grid |

### Property

| Prop       | Type                      | Default  | Notes                                                       |
| ---------- | ------------------------- | -------- | ----------------------------------------------------------- |
| `label`    | `ReactNode`               | required | visible label on the left (muted, 14)                       |
| `children` | `ReactNode`               | -        | the value: ghost `Select` / `DatePicker` / `Input`, or text |
| `...rest`  | native `<div>` attributes | -        | `ref` forwarded                                             |

## Examples

```tsx
<PropertyList>
  <Property label="Status">
    <Select
      aria-label="Status"
      variant="ghost"
      options={statusOptions}
      value={status}
      onChange={save}
    />
  </Property>
  <Property label="Due">
    <DatePicker
      aria-label="Due"
      variant="ghost"
      placeholder="Add date"
      value={due}
      onChange={saveDue}
    />
  </Property>
  <Property label="Added">Oct 25</Property>
</PropertyList>
```

## Do / Don't

- Do: give each control the same `aria-label` as the visible label (the label is plain text).
- Do: keep it to the fields that matter; put the rest behind a "More details" toggle.
- Don't: use it for forms with Save buttons (use a `Dialog` with labelled fields).

## Theming hooks

Tokens: `--polvo-text-muted`, `--polvo-text-sm`, `--polvo-space-2|3`.

| Class              | Element                                         |
| ------------------ | ----------------------------------------------- |
| `.polvo-props`       | grid root (labels 84–120px, ≤ 30% of the width) |
| `.polvo-prop`        | row (`display: contents`)                       |
| `.polvo-prop__label` | label cell (36px min height)                    |
| `.polvo-prop__value` | value cell; fields stretch                      |

## Accessibility

- Layout only; controls carry their own names.
