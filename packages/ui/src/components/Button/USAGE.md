# Button

Clickable action. Use for actions, not navigation (use a link for that).

## Import

```tsx
import { Button } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop        | Type                                           | Default       | Notes                                                        |
| ----------- | ---------------------------------------------- | ------------- | ------------------------------------------------------------ |
| `variant`   | `"primary" \| "sky" \| "secondary" \| "ghost" \| "danger"` | `"secondary"` | `primary` = solid ink, for consent and the one main action of a screen; `sky` = the sky fill under ink, for talking to Polvo (Send, Start, Ask); `secondary` = an edged 9px outline on the page; `ghost` = no edge; `danger` = flame words in an edge |
| `tone`      | `"subtle" \| "solid"`                          | `"subtle"`    | only affects `danger`: `solid` is the flame fill under ink; use only for the confirm button of something that cannot be undone (see `ConfirmDialog`) |
| `size`      | `"sm" \| "md" \| "lg"`                         | `"md"`        | 34 / 44 / 48px. Every button has the 9px corner                        |
| `leadingIcon` / `trailingIcon` | `ReactNode`                  | -             | decorative Phosphor icon through `Icon`, `aria-hidden`; spinner replaces the leading icon while `loading` |
| `loading`   | `boolean`                                      | `false`       | spinner, `aria-busy`, click blocked, stays focusable         |
| `type`      | `"button" \| "submit" \| "reset"`              | `"button"`    | never submits a form unless you say so                       |
| `...rest`   | native `<button>` attributes                   | -             | `ref` forwarded                                              |

## Examples

```tsx
<Button variant="primary" onClick={save}>Save</Button>
```

```tsx
import { Icon } from "@polvo/ui";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";

<Button variant="primary" leadingIcon={<Icon icon={PlusIcon} />}>New task</Button>
<Button variant="sky" onClick={send}>Send</Button>
```

```tsx
<form onSubmit={submit}>
  <Button type="submit" variant="primary" loading={pending}>Send</Button>
  <Button variant="ghost" size="sm" onClick={cancel}>Cancel</Button>
</form>
```

## Do / Don't

- Do: use `loading` for async actions instead of disabling.
- Don't: build button-looking `<div>`s or style raw `<button>`s.
- Don't: put `onClick` on danger buttons that skip confirmation for publish/delete (use `ConfirmDialog`).
- Don't: show more than one `primary` per screen, or a `danger` button at rest in a panel (put Delete in a `Menu`).
- Icon-only? Use `IconButton`.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border-strong`, `--polvo-danger-subtle`, `--polvo-control-h-lg`, `--polvo-text`, `--polvo-accent`, `--polvo-accent-contrast`, `--polvo-danger`, `--polvo-danger-contrast`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-focus-ring`, `--polvo-radius-md`, `--polvo-control-h-sm|md`, `--polvo-space-*`, `--polvo-text-sm|xs`.

| Class                                                  | Meaning            |
| ------------------------------------------------------ | ------------------ |
| `.polvo-button`                                          | root               |
| `.polvo-button--primary/--secondary/--ghost/--danger`    | variant            |
| `.polvo-button--sm/--md/--lg`                            | size               |
| `.polvo-button--solid`                                   | filled danger      |
| `.polvo-button__icon`                                    | icon slot          |
| `.polvo-button--loading`, `.polvo-button__spinner`         | loading state/part |

Hover/active are translucent overlays (`background-image`) on top of the variant's `background-color`; override the fill with `background-color` and interaction still works.

```css
.polvo-button--primary { border-radius: var(--polvo-radius-full); }
```

## Accessibility

- Under 768px every button's hit area is at least 44×44px (an invisible `::after`), whatever its visible size. Don't put `overflow: hidden` on a button or reuse its `::after`.
- Native `<button>`; label via children or `aria-label` for icon-only.
- Loading sets `aria-busy` + `aria-disabled` (focus is kept).
- Visible `:focus-visible` ring from `--polvo-focus-ring`.
- Disabled = `opacity: .45` only; the variant colors stay (a disabled primary never looks like a different button).
