# SuggestionChip

Pill with an example prompt under the chat composer or in an `EmptyState`. Clicking should fill the composer, not send.

## Import

```tsx
import { SuggestionChip } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                         | Default    | Notes                         |
| --------- | ---------------------------- | ---------- | ----------------------------- |
| `icon`    | `ReactNode`                  | -          | decorative leading icon       |
| `type`    | `"button" \| …`              | `"button"` |                               |
| `...rest` | native `<button>` attributes | -          | `ref` forwarded               |

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { WalletIcon } from "@phosphor-icons/react/dist/csr/Wallet";

<SuggestionChip icon={<Icon icon={WalletIcon} />} onClick={() => setDraft("Who still owes me money?")}>
  Who still owes me money?
</SuggestionChip>
```

## Do / Don't

- Do: 4–6 short prompts written the way the owner would say them.
- Don't: use it as a filter (use `FilterChip`).

## Theming hooks

Tokens: `--polvo-surface-2`, `--polvo-text`, `--polvo-text-muted` (icon), `--polvo-radius-full`, `--polvo-hover-overlay`, `--polvo-focus-ring`.

| Class                                    | Element |
| ---------------------------------------- | ------- |
| `.polvo-suggestion-chip`                   | root    |
| `.polvo-suggestion-chip__icon/__label`     | parts   |

## Accessibility

- Native `<button>` named by its text; 44px tall under 768px.
