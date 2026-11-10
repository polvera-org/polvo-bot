# Stat

Summary tile: label, big tabular value, optional hint. Used in the Money summary strip; clickable tiles apply a filter.

## Import

```tsx
import { Stat } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                                                 | Default     | Notes                                                |
| ---------- | ---------------------------------------------------- | ----------- | ---------------------------------------------------- |
| `label`    | `ReactNode`                                          | required    | "Received", "Overdue"                                |
| `value`    | `ReactNode`                                          | required    | use `Money`; mixed currencies = one `Money` per line |
| `hint`     | `ReactNode`                                          | -           | muted xs line                                        |
| `tone`     | `"neutral" \| "positive" \| "negative" \| "warning"` | `"neutral"` | colors the value (overrides a child `Money` color)   |
| `onClick`  | `(e) => void`                                        | -           | makes it a toggle `<button>`                         |
| `selected` | `boolean`                                            | -           | with `onClick`: `aria-pressed`, accent outline       |
| `...rest`  | native `<button>` attributes                         | -           | applied (and `ref` forwarded) only when interactive  |

## Examples

```tsx
<Stat
  label="Overdue"
  tone={overdue > 0 ? "negative" : "neutral"}
  value={<Money amount={overdueTotal} currency="EUR" />}
  hint={`${overdue} payments`}
  selected={filter === "overdue"}
  onClick={() => toggle("overdue")}
/>
```

## Do / Don't

- Do: color only when it means something now (Overdue red only when > 0).
- Don't: sum different currencies.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border`, `--polvo-radius-lg`, `--polvo-text-xl`, `--polvo-stat-value-size` (value font size, default `--polvo-text-xl`; values wrap rather than clip), `--polvo-tracking-tight`, `--polvo-money-in`, `--polvo-overdue`, `--polvo-warning`, `--polvo-accent` (selected).

| Class                                       | Element         |
| ------------------------------------------- | --------------- |
| `.polvo-stat`, `--neutral/--positive/--negative/--warning` | root |
| `.polvo-stat--interactive`, `[aria-pressed]`  | clickable / on  |
| `.polvo-stat__label/__value/__hint`           | parts           |

## Accessibility

- Interactive tiles are toggle buttons (`aria-pressed`); the name is the label + value + hint text.
