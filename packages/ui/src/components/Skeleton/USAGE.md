# Skeleton + SkeletonList

Loading placeholders. Lists show `SkeletonList` (row-shaped, after a 200ms delay); never "Loading…" text.

## Import

```tsx
import { Skeleton, SkeletonList } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### Skeleton (`<span>`, `aria-hidden`)

| Prop      | Type                             | Default  | Notes                                 |
| --------- | -------------------------------- | -------- | ------------------------------------- |
| `shape`   | `"text" \| "rect" \| "circle"`   | `"text"` | text = full width, 1em tall           |
| `width`   | `number \| string`               | -        | number = px                           |
| `height`  | `number \| string`               | -        | number = px                           |
| `...rest` | native `<span>` attributes       | -        | `ref` forwarded; `style` merged last  |

### SkeletonList (`role="status"`)

| Prop      | Type                      | Default     | Notes                                         |
| --------- | ------------------------- | ----------- | --------------------------------------------- |
| `rows`    | `number`                  | `3`         | placeholder rows                              |
| `delay`   | `number`                  | `200`       | ms before rows appear (fast loads never flash)|
| `label`   | `string`                  | `"Loading"` | screen-reader text, announced immediately     |
| `...rest` | native `<div>` attributes | -           | `ref` forwarded                               |

## Examples

```tsx
if (query.isPending) return <SkeletonList label="Loading tasks" />;
```

```tsx
// panel property rows
<Skeleton width="40%" height={14} />
```

## Do / Don't

- Do: match the shape of what's coming (row height = `--polvo-row-h`).
- Don't: animate anything else while loading.

## Theming hooks

Tokens: `--polvo-surface-2` (block), `--polvo-hover-overlay` (shimmer), `--polvo-radius-sm|md|full`, `--polvo-row-h`.

| Class                                | Element          |
| ------------------------------------ | ---------------- |
| `.polvo-skeleton`, `--text/--rect/--circle` | block       |
| `.polvo-skeleton-list`, `__row`, `__text` | list          |

Shimmer stops under `prefers-reduced-motion`.

## Accessibility

- Blocks are `aria-hidden`; `SkeletonList` is `role="status"` + `aria-busy="true"` with a visually hidden label.
