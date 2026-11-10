# Toolbar

One row of list controls under the `PageHeader`: search, scope (`SegmentedControl`), `FilterChip`s, view switch. Wraps on narrow screens.

## Import

```tsx
import { Toolbar, ToolbarSpacer } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### Toolbar

| Prop      | Type                      | Default | Notes                                                       |
| --------- | ------------------------- | ------- | ----------------------------------------------------------- |
| `...rest` | native `<div>` attributes | -       | `ref` forwarded. No implicit role; pass `role="group"` + `aria-label` if useful |

### ToolbarSpacer

Flexible, `aria-hidden` gap: everything after it aligns right.

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";

<Toolbar>
  <Input aria-label="Search tasks" placeholder="Search…" leadingIcon={<Icon icon={MagnifyingGlassIcon} />} />
  <SegmentedControl aria-label="Status" options={scopes} value={scope} onValueChange={setScope} />
  <ToolbarSpacer />
  <SegmentedControl aria-label="View" iconOnly options={views} value={view} onValueChange={setView} />
</Toolbar>
```

## Do / Don't

- Do: keep it to one row on desktop; max 3 visible `FilterChip`s.
- Don't: use `role="toolbar"` when it contains a text input (arrow keys belong to the input).

## Theming hooks

Tokens: `--polvo-space-2|3`, `--polvo-control-h-sm|md`.

| Class                 | Element                                   |
| --------------------- | ----------------------------------------- |
| `.polvo-toolbar`        | root                                      |
| `.polvo-toolbar__spacer`| spacer                                    |

Inside a toolbar, an `Input`'s `.polvo-field` is 240px wide (100% under 768px) and inputs/selects use the small control height.

## Accessibility

- Plain container; each control keeps its own semantics and label.
