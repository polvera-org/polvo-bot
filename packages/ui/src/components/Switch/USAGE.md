# Switch

On/off toggle that applies immediately (assistant Abilities, settings). For choices submitted with a form use `Checkbox`.

## Import

```tsx
import { Switch } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop              | Type                         | Default | Notes                                              |
| ----------------- | ---------------------------- | ------- | -------------------------------------------------- |
| `checked`         | `boolean`                    | -       | controlled; omit for uncontrolled                  |
| `defaultChecked`  | `boolean`                    | `false` |                                                    |
| `onCheckedChange` | `(checked: boolean) => void` | -       | next state                                         |
| `label`           | `ReactNode`                  | -       | visible label (left); else pass `aria-label`       |
| `description`     | `ReactNode`                  | -       | muted explanation; linked via `aria-describedby`   |
| `disabled`        | `boolean`                    | `false` |                                                    |
| `id`, `className` | `string`                     | -       | `className` on the row wrapper                     |
| `...rest`         | native `<button>` attributes | -       | on the switch; `ref` forwarded                     |

## Examples

```tsx
<Switch
  label="Manage money"
  description="Record payments and see what's owed."
  checked={abilities.money}
  onCheckedChange={(on) => setAbility("money", on)}
/>
```

## Do / Don't

- Do: describe the ability in plain words.
- Don't: require a Save button after toggling.

## Theming hooks

Tokens: `--polvo-border-strong` (off track), `--polvo-accent` (on track), `--polvo-surface` (thumb), `--polvo-shadow-sm`, `--polvo-hover-overlay`, `--polvo-focus-ring`, `--polvo-duration-base`.

| Class                                   | Element         |
| --------------------------------------- | --------------- |
| `.polvo-switch`, `--disabled`             | row wrapper     |
| `.polvo-switch__text/__label/__description` | text          |
| `.polvo-switch__control`                  | the switch      |
| `.polvo-switch__thumb`                    | knob            |

State: `.polvo-switch__control[aria-checked="true"]`.

## Accessibility

- `<button role="switch" aria-checked>`; Space/Enter toggle (native button); the `<label>` click toggles too.
- 44px hit area under 768px.
