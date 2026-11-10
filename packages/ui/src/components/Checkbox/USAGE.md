# Checkbox

Custom-styled checkbox with an optional label, hint and error. Supports the visual `indeterminate` third state.

## Import

```tsx
import { Checkbox } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop            | Type                                        | Default | Notes                                                             |
| --------------- | ------------------------------------------- | ------- | ----------------------------------------------------------------- |
| `label`         | `ReactNode`                                 | -       | rendered `<label for>`                                            |
| `hint`          | `ReactNode`                                 | -       | helper text, linked via `aria-describedby`                        |
| `error`         | `ReactNode`                                 | -       | message; presence sets invalid styling + `aria-invalid`           |
| `indeterminate` | `boolean`                                   | `false` | visual third state; also sets `aria-checked="mixed"`              |
| `shape`         | `"square" \| "circle"`                      | `"square"` | `circle` = round task-completion style (checked = success green) |
| `id`            | `string`                                    | auto    |                                                                   |
| `...rest`       | native `<input type="checkbox">` attributes | -       | `ref` forwarded to the `<input>`; `className` goes on the wrapper |

## Examples

```tsx
<Checkbox label="Remember me" defaultChecked />
```

```tsx
const [checked, setChecked] = useState(false);
<Checkbox
  label="Select all"
  checked={checked}
  indeterminate={someSelected && !allSelected}
  onChange={(e) => setChecked(e.target.checked)}
  hint="Applies to every visible row"
/>;
```

Box is 20px with a `--polvo-border-strong` edge; the check grows in over `--polvo-duration-fast`
(instant under reduced motion). Under 768px the invisible native input extends to a 44px hit target.

```tsx
<Checkbox shape="circle" aria-label={`Complete ${task.title}`} checked={done} onChange={toggle} />
```

## Do / Don't

- Do: pass `checked` + `onChange` for controlled use, or `defaultChecked` for uncontrolled.
- Don't: use a bare `<input type="checkbox">` or hand-roll the box markup.
- Don't: use `indeterminate` as a value substitute; it is a visual state, the real value is still `checked`.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border-strong`, `--polvo-success` (circle checked), `--polvo-text`, `--polvo-danger`, `--polvo-accent`, `--polvo-accent-contrast`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-focus-ring`, `--polvo-radius-sm`, `--polvo-space-*`, `--polvo-text-sm`.

| Class                     | Meaning                             |
| ------------------------- | ----------------------------------- |
| `.polvo-checkbox`           | root wrapper                        |
| `.polvo-checkbox__row`      | box + label row                     |
| `.polvo-checkbox__control`  | sized box area                      |
| `.polvo-checkbox__input`    | native input (invisible, focusable) |
| `.polvo-checkbox__box`      | custom box (+ `::after` glyph)      |
| `.polvo-checkbox__label`    | label                               |
| `.polvo-checkbox--circle`   | round shape                         |
| `.polvo-checkbox--invalid`  | error state                         |
| `.polvo-checkbox--disabled` | disabled state                      |

State is exposed through native pseudo-classes (`:checked`, `:indeterminate`, `:focus-visible`, `:disabled`); selected = `background-color`, hover/active = `background-image` overlays, so they compose.

```css
.polvo-checkbox__box {
  border-radius: var(--polvo-radius-full);
}
```

## Accessibility

- Native `<input type="checkbox">`: role, value, Space toggle and form submission are built in.
- Label bound by `for`/`id`; hint and error joined into `aria-describedby`.
- `indeterminate` sets `aria-checked="mixed"`; `error` sets `aria-invalid="true"`.
- `:focus-visible` ring from `--polvo-focus-ring` (danger color when invalid).
