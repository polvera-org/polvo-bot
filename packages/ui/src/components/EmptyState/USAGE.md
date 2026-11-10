# EmptyState

What a list shows when it's empty or nothing matches: icon, human title, one sentence, a way out.

## Import

```tsx
import { EmptyState } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop              | Type                      | Default  | Notes                                               |
| ----------------- | ------------------------- | -------- | --------------------------------------------------- |
| `icon`            | `ReactNode`               | -        | 40px muted Phosphor icon (`weight="regular"`), decorative |
| `title`           | `ReactNode`               | required | 16/560: "Nothing to do. Nice."                      |
| `description`     | `ReactNode`               | -        | one sentence                                        |
| `action`          | `ReactNode`               | -        | primary button                                      |
| `secondaryAction` | `ReactNode`               | -        | quiet button, e.g. "Ask Polvo"                        |
| `suggestion`      | `ReactNode`               | -        | slot under the actions (e.g. `SuggestionChip`s)     |
| `...rest`         | native `<div>` attributes | -        | `ref` forwarded                                     |

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { UsersIcon } from "@phosphor-icons/react/dist/csr/Users";

<EmptyState
  icon={<Icon icon={UsersIcon} size={40} weight="regular" />}
  title="No customers yet"
  description="Add your first customer, or just tell Polvo about them."
  action={<Button variant="primary" onClick={create}>Add customer</Button>}
  secondaryAction={<Button variant="ghost" onClick={() => askPolvo("Add a customer called ")}>Ask Polvo</Button>}
/>
```

```tsx
<EmptyState title={`Nothing matches '${q}'.`} action={<Button variant="ghost" onClick={clear}>Clear filters</Button>} />
```

## Do / Don't

- Do: say what to do next in plain words.
- Don't: show a bare "No data" sentence or a spinner here.

## Theming hooks

Tokens: `--polvo-text`, `--polvo-text-muted`, `--polvo-text-subtle` (icon), `--polvo-weight-semibold`, `--polvo-space-*`.

| Class                     | Element           |
| ------------------------- | ----------------- |
| `.polvo-empty`              | root              |
| `.polvo-empty__icon/__title/__description/__actions/__suggestion` | parts |

## Accessibility

- Plain content; the title is a paragraph (no heading level is assumed). Icon is `aria-hidden`.
