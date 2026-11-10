# Textarea

Multi-line text field with optional label, hint and error. For single-line use Input; for choices use Select.

## Import

```tsx
import { Textarea } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                           | Default | Notes                                                       |
| ---------- | ------------------------------ | ------- | ----------------------------------------------------------- |
| `label`    | `ReactNode`                    | -       | rendered `<label for>`                                      |
| `hint`     | `ReactNode`                    | -       | helper text, linked via `aria-describedby`                  |
| `error`    | `ReactNode`                    | -       | message; presence sets invalid styling + `aria-invalid`     |
| `autosize` | `boolean`                      | `false` | grows the height to fit content (no scrollbar / no grabber); use for notes |
| `variant`  | `"default" \| "ghost"`         | `"default"` | `ghost` = borderless until hover/focus; notes inside a `SidePanel` |
| `rows`     | `number`                       | `3`     | initial rows; still applies when `autosize` is off          |
| `id`       | `string`                       | auto    |                                                             |
| `...rest`  | native `<textarea>` attributes | -       | `ref` forwarded; `className` goes on the `<textarea>`       |

## Examples

```tsx
<Textarea label="Bio" placeholder="A few words" rows={4} />
```

```tsx
const [note, setNote] = useState("");
<Textarea
  label="Note"
  hint="Markdown supported"
  error={errors.note}
  autosize
  value={note}
  onChange={(e) => setNote(e.target.value)}
/>;
```

```tsx
<Textarea aria-label="Notes" variant="ghost" autosize rows={2} placeholder="Add notes…" />
```

## Do / Don't

- Do: use `autosize` for chat-style composers that should grow with content.
- Don't: use a bare `<textarea>` or hand-roll label/error markup.
- Don't: put secrets in a plain Textarea in chat flows; credentials use the secure input card.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border-strong`, `--polvo-text`, `--polvo-text-muted`, `--polvo-text-subtle` (placeholder, hover border), `--polvo-accent` + `--polvo-accent-subtle` (focus border + ring), `--polvo-hover-overlay` (ghost hover), `--polvo-danger`, `--polvo-danger-subtle`, `--polvo-radius-md`, `--polvo-control-h-md`, `--polvo-space-*`, `--polvo-text-sm`.

| Class                     | Meaning                        |
| ------------------------- | ------------------------------ |
| `.polvo-field`              | wrapper (label+field+messages) |
| `.polvo-field__label`       | label                          |
| `.polvo-field__hint`        | hint text                      |
| `.polvo-field__error`       | error text                     |
| `.polvo-textarea`           | the `<textarea>`               |
| `.polvo-textarea--ghost`    | ghost variant                  |
| `.polvo-textarea--autosize` | autosize state                 |
| `.polvo-textarea--invalid`  | error state                    |

Hover border < focus border < invalid border (specificity ordered so invalid stays red on hover/focus).

```css
.polvo-textarea {
  background: var(--polvo-surface-2);
}
```

## Accessibility

- Label bound by `for`/`id`; hint and error joined into `aria-describedby`.
- `aria-invalid="true"` when `error` is set.
- `:focus-visible` outline from `--polvo-focus-ring` (danger color when invalid).
