# Money + formatMoney

An amount, formatted with `Intl.NumberFormat` from the stored decimal string (no float rounding), with tabular figures. `in` = green with "+", `out` = ink with "−" (money out isn't bad, so it isn't red).

## Import

```tsx
import { Money, formatMoney } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop        | Type                      | Default        | Notes                                                    |
| ----------- | ------------------------- | -------------- | -------------------------------------------------------- |
| `amount`    | `string \| number`        | required       | decimal string as stored ("1250.50")                     |
| `currency`  | `string`                  | required       | ISO 4217 ("EUR"); unknown codes fall back to "1250.50 XYZ" |
| `direction` | `"in" \| "out"`           | -              | sign + color; omit for neutral amounts (totals, deals)   |
| `locale`    | `string`                  | runtime locale |                                                          |
| `...rest`   | native `<span>` attributes| -              | `ref` forwarded                                          |

`formatMoney(amount, currency, { locale?, direction? }): string` is the same formatting as plain text.
Negative amounts without a direction render with "−" (U+2212).

## Examples

```tsx
<Money amount={tx.amount} currency={tx.currency} direction={tx.kind === "income" ? "in" : "out"} />
```

```tsx
aria-label={`${formatMoney(total, "EUR")} received`}
```

## Do / Don't

- Do: right-align amounts in rows (`ListRow` `trailing`).
- Don't: parse to `Number` before formatting; pass the string.

## Theming hooks

Tokens: `--polvo-money-in`, `--polvo-money-out`, `--polvo-numeric`.

| Class                         | Element |
| ----------------------------- | ------- |
| `.polvo-money` (+ `.polvo-num`)   | root    |
| `.polvo-money--in/--out`        | direction |

## Accessibility

- Plain text; the sign is part of the text, so color is never the only signal.
