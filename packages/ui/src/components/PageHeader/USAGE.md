# PageHeader

Top of every page: title (24/600), one muted line of purpose, and right-aligned actions with exactly one primary.

## Import

```tsx
import { PageHeader } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop               | Type                          | Default | Notes                                                    |
| ------------------ | ----------------------------- | ------- | -------------------------------------------------------- |
| `title`            | `ReactNode`                   | required| rendered as the page `<h1>`                              |
| `description`      | `ReactNode`                   | -       | one line, muted                                          |
| `primaryAction`    | `ReactNode`                   | -       | the one `variant="primary"` button; rendered last        |
| `secondaryActions` | `ReactNode`                   | -       | quiet buttons / a "⋯" `Menu`, before the primary         |
| `leading`          | `ReactNode`                   | -       | before the title, e.g. a back `IconButton`               |
| `...rest`          | native `<header>` attributes  | -       | `ref` forwarded                                          |

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";

<PageHeader
  title="Customers"
  description="Everyone you sell to or buy from."
  primaryAction={<Button variant="primary" leadingIcon={<Icon icon={PlusIcon} />}>New customer</Button>}
/>
```

## Do / Don't

- Do: one primary per page; verbs on buttons ("New customer").
- Don't: add a second `h1` on the page; don't put filters here (use `Toolbar`).

## Theming hooks

Tokens: `--polvo-text-xl`, `--polvo-weight-bold`, `--polvo-tracking-tight`, `--polvo-text-muted`, `--polvo-space-*`.

| Class                           | Element                 |
| ------------------------------- | ----------------------- |
| `.polvo-page-header`              | root `<header>`         |
| `.polvo-page-header__leading`     | leading slot            |
| `.polvo-page-header__title`       | `<h1>`                  |
| `.polvo-page-header__description` | description `<p>`       |
| `.polvo-page-header__actions`     | actions container       |

```css
.polvo-page-header__title { font-size: var(--polvo-text-2xl); }
```

## Accessibility

- Renders the page's `<h1>`. On mobile the shell may also show the title in its top bar; keep a single `h1`.
