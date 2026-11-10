# Input

Single-line text field with optional label, hint and error. For multi-line use Textarea; for choices use Select.

## Import

```tsx
import { Input } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                        | Default | Notes                                              |
| --------- | --------------------------- | ------- | -------------------------------------------------- |
| `label`   | `ReactNode`                 | -       | rendered `<label for>`                             |
| `hint`    | `ReactNode`                 | -       | helper text, linked via `aria-describedby`         |
| `error`   | `ReactNode`                 | -       | message; presence sets invalid styling + `aria-invalid` |
| `variant` | `"default" \| "ghost"`      | `"default"` | `ghost` = borderless until hover/focus; for panel properties and inline edits |
| `leadingIcon` | `ReactNode`             | -       | decorative icon inside the field (e.g. Phosphor `MagnifyingGlassIcon` through `Icon`), `aria-hidden` |
| `id`      | `string`                    | auto    |                                                    |
| `...rest` | native `<input>` attributes (except `size`) | - | `ref` forwarded to the `<input>`; `className` goes on the `<input>` |

## Examples

```tsx
<Input label="Email" type="email" placeholder="you@example.com" />
```

```tsx
<Input label="Name" hint="Shown to teammates" error={errors.name} value={name} onChange={(e) => setName(e.target.value)} />
```

```tsx
import { Icon } from "@polvo/ui";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";

<Input aria-label="Search tasks" placeholder="Search…" leadingIcon={<Icon icon={MagnifyingGlassIcon} />} />
<Input aria-label="Title" variant="ghost" value={title} onChange={(e) => setTitle(e.target.value)} />
```

## Do / Don't

- Do: always give a `label` (or `aria-label`).
- Don't: use a bare `<input>` or hand-roll label/error markup.
- Don't: put secrets in a plain Input in chat flows; credentials use the secure input card.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border-strong`, `--polvo-text`, `--polvo-text-muted`, `--polvo-text-subtle` (placeholder, hover border), `--polvo-accent` + `--polvo-accent-subtle` (focus border + ring), `--polvo-hover-overlay` (ghost hover), `--polvo-danger`, `--polvo-danger-subtle`, `--polvo-radius-md`, `--polvo-control-h-md`, `--polvo-space-*`.

| Class                | Meaning               |
| -------------------- | --------------------- |
| `.polvo-field`         | wrapper (label+input+messages) |
| `.polvo-field__label`  | label                 |
| `.polvo-field__hint`   | hint text             |
| `.polvo-field__error`  | error text            |
| `.polvo-input`         | the `<input>`         |
| `.polvo-input--ghost`  | ghost variant         |
| `.polvo-input-wrap`, `.polvo-input__icon`, `.polvo-input--with-icon` | leading icon |
| `.polvo-input--invalid`| error state           |

Hover border < focus border < invalid border (specificity ordered so invalid stays red on hover/focus).

```css
.polvo-input { background: var(--polvo-surface-2); }
```

## Accessibility

- Label bound by `for`/`id`; hint and error joined into `aria-describedby`.
- `aria-invalid="true"` when `error` is set.
- `:focus-visible` outline from `--polvo-focus-ring` (danger color when invalid).
