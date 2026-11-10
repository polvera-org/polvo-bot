# DatePicker

Input-like trigger that opens a month calendar in a Popover. Value is an ISO `yyyy-mm-dd` string; for free-form dates use Input.

## Import

```tsx
import { DatePicker } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop           | Type                          | Default         | Notes                                             |
| -------------- | ----------------------------- | --------------- | ------------------------------------------------- |
| `value`        | `string`                      | -               | ISO `yyyy-mm-dd`; controlled when provided        |
| `defaultValue` | `string`                      | `""`            | uncontrolled initial                              |
| `onChange`     | `(value: string) => void`     | -               | fires with ISO `yyyy-mm-dd` on selection; `""` on Clear |
| `label` / `hint` / `error` | `ReactNode`      | -               | same semantics as Input                           |
| `placeholder`  | `string`                      | `"Select date"` | shown when empty                                  |
| `disabled`     | `boolean`                     | `false`         |                                                   |
| `variant`      | `"default" \| "ghost"`        | `"default"`     | `ghost` for `SidePanel` property rows             |
| `quickPicks`   | `boolean`                     | `true`          | Today / Tomorrow / Next week (next Monday) row above the calendar |
| `clearable`    | `boolean`                     | `true`          | shows "Clear" in the shortcuts row when a date is set; emits `""` |
| `min` / `max`  | `string`                      | -               | ISO bounds, inclusive; out-of-range days disabled |
| `name`         | `string`                      | -               | renders hidden input for native form submit       |
| `id`, `className`, `aria-label` | -            | -               | `ref` forwards to the trigger button              |

## Examples

```tsx
<DatePicker label="Start date" defaultValue="2026-03-05" />
```

```tsx
const [date, setDate] = useState<string>("");
<DatePicker
  label="Due"
  value={date}
  onChange={setDate}
  min="2026-01-01"
  max="2026-12-31"
  hint="ISO date is submitted with the form"
  name="due"
/>
```

The trigger shows a human value: "Fri, Oct 31" (the year appears only when it isn't the current year).
Its accessible name is the label plus the value ("Due Fri, Oct 31"), via `aria-labelledby`; with no
`label`, `aria-label` is used the same way. The calendar is a portaled `Popover`, so it flips/shifts to
stay in the viewport. Callers no longer need their own "Clear" button.

```tsx
<DatePicker label="Due" variant="ghost" placeholder="Add date" value={due} onChange={(v) => save(v || null)} />
```

## Do / Don't

- Do: keep the value as an ISO string; format for display at the edges.
- Do: set `min`/`max` to block invalid ranges.
- Don't: use a native `<input type="date">` (unthemed popup) or parse partial input.
- Don't: read the hidden `name` input directly; use `value`/`onChange`.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-raised`, `--polvo-border-strong`, `--polvo-accent-subtle`, `--polvo-surface-2` (quick picks), `--polvo-border`, `--polvo-text`, `--polvo-text-muted`, `--polvo-accent`, `--polvo-danger`, `--polvo-selected-bg`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-focus-ring`, `--polvo-radius-md|sm`, `--polvo-control-h-md|sm`, `--polvo-space-*`, `--polvo-text-*`.

| Class                              | Meaning                        |
| ---------------------------------- | ------------------------------ |
| `.polvo-datepicker__trigger`         | input-like trigger button      |
| `.polvo-datepicker__trigger--ghost`  | ghost variant                  |
| `.polvo-datepicker__trigger--invalid`| error state                    |
| `.polvo-datepicker__popover`         | popover panel                  |
| `.polvo-datepicker__quick/__quick-pick(--clear)` | shortcuts row      |
| `.polvo-datepicker__value/__placeholder/__icon` | trigger parts       |
| `.polvo-datepicker__calendar`        | panel content                  |
| `.polvo-datepicker__header/__nav/__month` | month header              |
| `.polvo-datepicker__weekdays/__weekday` | weekday labels              |
| `.polvo-datepicker__grid/__row/__cell/__day` | calendar grid           |

State attributes (stable): `[aria-selected="true"]` on the cell, `[aria-current="date"]` on today, `:disabled` on out-of-range days, `[aria-expanded]` on the trigger.

```css
.polvo-datepicker__cell[aria-selected="true"] .polvo-datepicker__day { background-color: var(--polvo-accent); color: var(--polvo-accent-contrast); }
```

## Accessibility

- Trigger is a `<button>` (not a native date input); the panel is a labelled `dialog` containing a `role="grid"`.
- Day cells are `role="gridcell"` with `aria-selected`; the focused day uses roving `tabindex`.
- Keyboard on the grid: Arrow keys move by day/week, `Home`/`End` move to week edges, `PageUp`/`PageDown` change month, `Enter`/`Space` select, `Escape` closes and returns focus to the trigger.
- `min`/`max` days are `disabled`; today is marked `aria-current="date"`.
