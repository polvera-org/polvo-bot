# ListRow + ListGroup

The record list: calm rows (no borders, hover overlay, selected = accent-subtle) that open a `SidePanel`. Use for tasks, customers, payments, assistants. Use `Table` only for real tabular data.

## Import

```tsx
import { ListGroup, ListRow } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### ListGroup

| Prop       | Type                          | Default | Notes                                                  |
| ---------- | ----------------------------- | ------- | ------------------------------------------------------ |
| `title`    | `ReactNode`                   | -       | overline header; names the `<section>`. Omit for a plain list |
| `headingLevel` | `2 \| 3 \| 4`             | `2`     | title heading level; 3 inside a section/panel with an `h2` |
| `aside`    | `ReactNode`                   | -       | right side of the header: count, total                 |
| `sticky`   | `boolean`                     | `true`  | header sticks while scrolling                          |
| `children` | `ListRow`s                    | -       | rendered in a `<ul role="list">`                       |
| `...rest`  | native `<section>` attributes | -       | `ref` forwarded; `aria-label` replaces the title label |

### ListRow (`<li>`)

| Prop          | Type                                   | Default | Notes                                                            |
| ------------- | -------------------------------------- | ------- | ---------------------------------------------------------------- |
| `title`       | `ReactNode`                            | required| 16/560, one line; names the row action (`aria-labelledby`)       |
| `subtitle`    | `ReactNode`                            | -       | 14 muted, one line                                               |
| `leading`     | `ReactNode`                            | -       | checkbox, avatar, direction icon, stage dot                      |
| `signals`     | `[ReactNode] \| [ReactNode, ReactNode]`| -       | max two (typed): due chip, status `Badge dot`, assignee avatar   |
| `trailing`    | `ReactNode`                            | -       | amount (`Money`), menu                                           |
| `selected`    | `boolean`                              | `false` | its panel is open: accent-subtle fill, `aria-current` on the action |
| `completed`   | `boolean`                              | `false` | muted + strike-through title (Done scope only)                   |
| `onClick`     | `(e) => void`                          | -       | makes the whole row a button; omit for a static row              |
| `actionLabel` | `string`                               | -       | overrides the action's accessible name                           |
| `...rest`     | native `<li>` attributes               | -       | `ref` forwarded                                                  |

How the whole-row click works: the action is a transparent `<button>` covering the row underneath
the content. Text lets clicks through; real controls inside (`button`, `a`, `input`, `label`,
`[tabindex]`) sit above it and keep their own clicks, so no `stopPropagation` is needed.

## Examples

```tsx
<ListGroup title="Overdue" aside={overdue.length}>
  {overdue.map((t) => (
    <ListRow
      key={t.id}
      title={t.title}
      selected={t.id === openId}
      onClick={() => open(t.id)}
      leading={<Checkbox shape="circle" aria-label={`Complete ${t.title}`} checked={false} onChange={() => complete(t)} />}
      signals={[<Badge variant="danger">2 days late</Badge>]}
    />
  ))}
</ListGroup>
```

```tsx
<ListRow
  title="Padaria Silva"
  subtitle="Invoice 1042"
  leading={<ArrowDownLeft aria-label="Money in" />}
  signals={[<span>Due Oct 31</span>, <Badge variant="warning" dot>Pending</Badge>]}
  trailing={<Money amount="1250.00" currency="EUR" direction="in" />}
  onClick={() => openTx(id)}
/>
```

## Do / Don't

- Do: same row everywhere (tasks, customers, money); click opens the `SidePanel`.
- Don't: underline titles as links, add borders between rows, or color every row with badges.

## Theming hooks

Tokens: `--polvo-row-h`, `--polvo-radius-md`, `--polvo-accent-subtle`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-focus-ring`, `--polvo-text`, `--polvo-text-muted`, `--polvo-weight-semibold`, `--polvo-bg` (sticky header).

| Class                                  | Element / state          |
| -------------------------------------- | ------------------------ |
| `.polvo-list-group`, `__header`, `__title`, `__aside`, `__list` | group parts |
| `.polvo-list-row`                        | row `<li>`               |
| `.polvo-list-row--interactive`           | has `onClick`            |
| `.polvo-list-row--selected`, `[data-selected]` | selected           |
| `.polvo-list-row--completed`             | completed                |
| `.polvo-list-row--enter`                 | added after the group's first paint: fades up (`--polvo-duration-base`, `--polvo-enter-distance`; zeroed under reduced motion) |
| `.polvo-list-row__action`                | covering button          |
| `.polvo-list-row__leading/__text/__title/__subtitle/__signals/__signal/__trailing` | parts |

Selected = `background-color`; hover/active = overlay `background-image`, so a hovered selected row stays visibly selected in both themes.

## Accessibility

- `ListGroup` = `<section>` labelled by its title + `<ul role="list">`.
- Row action is a native `<button>` named by the title; `aria-current="true"` when selected.
- Focus ring is drawn on the row (the action covers it). When the list is 600px wide or less (a phone, or a column next to an open panel), signals wrap below the title so it keeps the width. The list is a size container named `polvo-list`.
