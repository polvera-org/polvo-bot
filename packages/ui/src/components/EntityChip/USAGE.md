# EntityChip

A record mentioned in chat: icon + what happened ("Created task") + title + one signal + "Open ›". Same chip for tasks, companies, contacts, deals, payments.

## Import

```tsx
import { EntityChip } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop        | Type                         | Default  | Notes                                             |
| ----------- | ---------------------------- | -------- | ------------------------------------------------- |
| `title`     | `ReactNode`                  | required | record name (560)                                 |
| `action`    | `ReactNode`                  | -        | muted verb phrase: "Created task"                 |
| `icon`      | `ReactNode`                  | -        | record-type icon, decorative                      |
| `meta`      | `ReactNode`                  | -        | one signal: due, `Money`, stage                   |
| `onClick`   | `(e) => void`                | -        | makes it a button with the "Open ›" affordance    |
| `openLabel` | `string`                     | `"Open"` | affordance text (hidden visually under 640px)     |
| `...rest`   | native `<button>` attributes | -        | applied (and `ref` forwarded) only when interactive |

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { CheckSquareIcon } from "@phosphor-icons/react/dist/csr/CheckSquare";

<EntityChip
  icon={<Icon icon={CheckSquareIcon} />}
  action="Created task"
  title={task.title}
  meta={task.dueAt ? `Due ${formatDue(task.dueAt)}` : undefined}
  onClick={() => navigate(`/tasks?task=${task.id}`)}
/>
```

## Do / Don't

- Do: one signal only; plain words for the action.
- Don't: show ids or tool names.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-surface-2` (icon tile), `--polvo-border`, `--polvo-radius-md|sm`, `--polvo-text-muted`, `--polvo-accent` (Open on hover), `--polvo-hover-overlay`, `--polvo-reading-max`.

| Class                                     | Element        |
| ----------------------------------------- | -------------- |
| `.polvo-entity-chip`, `--interactive`       | root           |
| `.polvo-entity-chip__icon/__text/__action/__title/__meta/__open` | parts |

## Accessibility

- Interactive chip is one `<button>`; its name reads "Created task Pay electricity bill Due Fri Open".
