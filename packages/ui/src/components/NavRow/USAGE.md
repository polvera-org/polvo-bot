# NavRow

One row that takes you somewhere or does one thing: icon, label, a line of explanation, the current value, a chevron. In the app, use `LinkRow` from `apps/web/src/components` for client-side links.

## Import

```tsx
import { NavRow } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop              | Type                    | Default     | Notes                                                |
| ----------------- | ----------------------- | ----------- | ---------------------------------------------------- |
| `label`           | `ReactNode`             | required    |                                                      |
| `description`     | `ReactNode`             | -           | one muted line, plain words                          |
| `icon`            | `ReactNode`             | -           | Phosphor icon printed on the row (no tile), or an avatar |
| `value`           | `ReactNode`             | -           | short current value before the chevron               |
| `trailing`        | `ReactNode`             | -           | replaces the chevron: a `Switch`, a `Badge`          |
| `href`            | `string`                | -           | renders `<a>`; add `onClick` for client-side routing |
| `onClick`         | `(event) => void`       | -           | without `href`, renders `<button>`                   |
| `current`         | `boolean`               | `false`     | `aria-current="page"`                                |
| `tone`            | `"default" \| "danger"` | `"default"` | danger for a row that removes something              |
| `disabled`        | `boolean`               | `false`     |                                                      |
| `className`, `id` | `string`                | -           | `ref` forwarded                                      |

## Examples

```tsx
<NavRow icon={<Icon icon={KeyIcon} />} label="Keys & logins" description="What your agents sign in with" value="3" href="/settings/credentials" />
<NavRow label="Sign out" onClick={signOut} />
<NavRow tone="danger" icon={<Icon icon={TrashIcon} />} label="Delete agent" onClick={askDelete} />
```

## Do / Don't

- Do: write the description as what the owner gets, not what the system calls it.
- Don't: put a second interactive control inside a row that is itself a link or button. A row with a `Switch` in `trailing` takes neither `href` nor `onClick`.

## Theming hooks

Tokens: `--polvo-text`, `--polvo-text-muted`, `--polvo-text-subtle`, `--polvo-danger`, `--polvo-selected-bg`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-radius-md`, `--polvo-space-*`.

| Class                                                | Element |
| ---------------------------------------------------- | ------- |
| `.polvo-nav-row`, `--interactive/--danger/--current` | root    |
| `.polvo-nav-row__icon/__text/__label/__description`  | parts   |
| `.polvo-nav-row__value/__trailing/__chevron`         | end     |

## Accessibility

- Renders `<a>` with `href`, `<button>` with only `onClick`, a plain `<div>` with neither.
- Min height 56px. Label and description are read as one name; the chevron and icon are decorative.
