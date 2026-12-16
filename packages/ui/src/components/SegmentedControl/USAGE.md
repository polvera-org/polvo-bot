# SegmentedControl

Pill-shaped single choice for a list scope ("Open 3 · Done 1") or a view switch (List / Week). Use `Tabs` for top-level sections, `Select` for more than ~4 options.

## Import

```tsx
import { SegmentedControl } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop            | Type                                  | Default            | Notes                                                   |
| --------------- | ------------------------------------- | ------------------ | ------------------------------------------------------- |
| `options`       | `SegmentedOption[]`                   | required           | `{ value, label, icon?, count?, disabled? }`            |
| `value`         | `string`                              | -                  | controlled; omit for uncontrolled                       |
| `defaultValue`  | `string`                              | first option       | uncontrolled initial                                    |
| `onValueChange` | `(value: string) => void`             | -                  | fires on click and arrow keys                           |
| `aria-label`    | `string`                              | required           | names the radio group ("Status", "View")                |
| `iconOnly`      | `boolean`                             | `false`            | icons only; `label` becomes `aria-label` + tooltip      |
| `wrap`          | `boolean`                             | `false`            | options wrap onto more lines instead of one track       |
| `size`          | `"sm" \| "md"`                        | `"md"`             | 28 / 32px track (`md` is 44px under 768px)              |
| `...rest`       | native `<div>` attributes             | -                  | `ref` forwarded                                         |

`count` renders muted after the label and is part of the accessible name ("Open 3").

## Examples

```tsx
<SegmentedControl
  aria-label="Status"
  value={scope}
  onValueChange={setScope}
  options={[
    { value: "open", label: "Open", count: openCount },
    { value: "done", label: "Done", count: doneCount },
  ]}
/>
```

```tsx
import { Icon } from "@polvo/ui";
import { CalendarBlankIcon } from "@phosphor-icons/react/dist/csr/CalendarBlank";
import { ListIcon } from "@phosphor-icons/react/dist/csr/List";

<SegmentedControl
  aria-label="View"
  iconOnly
  value={view}
  onValueChange={setView}
  options={[
    { value: "list", label: "List", icon: <Icon icon={ListIcon} /> },
    { value: "week", label: "Week", icon: <Icon icon={CalendarBlankIcon} /> },
  ]}
/>
```

## Do / Don't

- Do: 2–4 short options; put it in the `Toolbar`.
- Don't: stack two of them; don't use it for navigation between pages (use links/Tabs).

## Theming hooks

Tokens: `--polvo-surface-2` (track), `--polvo-raised` + `--polvo-shadow-sm` (checked thumb), `--polvo-text`, `--polvo-text-muted`, `--polvo-focus-ring`, `--polvo-radius-full`, `--polvo-control-h-sm|md`.

| Class                            | Element / state          |
| -------------------------------- | ------------------------ |
| `.polvo-segmented`                 | root (track)             |
| `.polvo-segmented--sm/--md`        | size                     |
| `.polvo-segmented--icon-only`      | icon-only variant        |
| `.polvo-segmented--wrap`           | options wrap onto more lines |
| `.polvo-segmented__option`         | each option              |
| `.polvo-segmented__icon/__label/__count` | parts              |

State: `.polvo-segmented__option[aria-checked="true"]`. Hover changes the text color only, so a hovered option never looks checked.

```css
.polvo-segmented { border-radius: var(--polvo-radius-md); }
```

## Accessibility

- Under 768px each option's hit area is at least 44px tall (an invisible `::after`), `sm` included.
- `role="radiogroup"` + `role="radio"` / `aria-checked`; roving tabindex (one Tab stop).
- Arrow keys (all four) move and select, wrapping, skipping disabled; Home/End jump.
