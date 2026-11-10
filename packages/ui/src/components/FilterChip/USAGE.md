# FilterChip

Toggleable list filter ("Due this week", "Overdue"). On = accent-subtle + ×. Lives in the `Toolbar`; max 3 visible.

## Import

```tsx
import { FilterChip } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop               | Type                          | Default | Notes                              |
| ------------------ | ----------------------------- | ------- | ---------------------------------- |
| `selected`         | `boolean`                     | `false` | `aria-pressed`; shows ×            |
| `onSelectedChange` | `(selected: boolean) => void` | -       | next state on click                |
| `icon`             | `ReactNode`                   | -       | decorative leading icon            |
| `count`            | `number`                      | -       | muted count, part of the name      |
| `...rest`          | native `<button>` attributes  | -       | `ref` forwarded                    |

## Examples

```tsx
<FilterChip selected={overdueOnly} onSelectedChange={setOverdueOnly} count={overdueCount}>
  Overdue
</FilterChip>
```

## Do / Don't

- Do: keep labels short; put extras under "More filters".
- Don't: use it for a single-choice scope (use `SegmentedControl`).

## Theming hooks

Tokens: `--polvo-border-strong`, `--polvo-text-muted`, `--polvo-accent`, `--polvo-accent-subtle`, `--polvo-hover-overlay`, `--polvo-focus-ring`, `--polvo-radius-full`.

| Class                                  | Element |
| -------------------------------------- | ------- |
| `.polvo-filter-chip`                     | root    |
| `.polvo-filter-chip__icon/__label/__count` | parts |

State: `[aria-pressed="true"]` = fill; hover is an overlay on top, so a hovered on-chip still reads as on.

## Accessibility

- Toggle `<button aria-pressed>`; name = label + count.
