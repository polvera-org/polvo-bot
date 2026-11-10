# Card

Surface container with header, body and footer slots. Use to group related content; set `interactive` when the whole card is a click target.

## Import

```tsx
import { Card, CardHeader, CardBody, CardFooter } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

### Card

| Prop          | Type                          | Default | Notes                                                        |
| ------------- | ----------------------------- | ------- | ------------------------------------------------------------ |
| `variant`     | `"outlined" \| "plain"`       | `"outlined"` | `plain` = surface without border, for grouped settings |
| `interactive` | `boolean`                     | `false` | adds hover/active overlay + `:focus-visible` ring            |
| `...rest`     | native `<div>` attributes     | -       | `ref` forwarded; `className` merged last                     |

### CardTitle

| Prop      | Type                           | Default | Notes                                   |
| --------- | ------------------------------ | ------- | --------------------------------------- |
| `level`   | `2 \| 3 \| 4`                  | `3`     | heading element `h2`–`h4`, styled 16/600 |
| `...rest` | native heading attributes      | -       | `ref` forwarded                         |

### CardHeader / CardBody / CardFooter

| Prop      | Type                      | Default | Notes                    |
| --------- | ------------------------- | ------- | ------------------------ |
| `...rest` | native `<div>` attributes | -       | `ref` forwarded          |

## Examples

```tsx
<Card>
  <CardHeader>Backups</CardHeader>
  <CardBody>Last run 2 hours ago.</CardBody>
  <CardFooter>
    <Button size="sm">Run now</Button>
  </CardFooter>
</Card>
```

```tsx
<Card
  interactive
  role="button"
  tabIndex={0}
  onClick={open}
  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open()}
>
  <CardHeader>Project Aurora</CardHeader>
  <CardBody>3 open tasks</CardBody>
</Card>
```

The header has no divider (hierarchy comes from the 16/600 title); padding is 20px; radius `--polvo-radius-lg`.

```tsx
<Card variant="plain">
  <CardHeader>
    <CardTitle>Business</CardTitle>
  </CardHeader>
  <CardBody>…</CardBody>
</Card>
```

## Do / Don't

- Do: give an `interactive` card a role, `tabIndex` and keyboard handler so it is operable.
- Do: use `CardHeader` for the title and `CardFooter` for actions.
- Don't: nest an interactive card inside another interactive card.
- Don't: hard-style a `<div>` to look like a card.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border`, `--polvo-text`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-focus-ring`, `--polvo-radius-lg`, `--polvo-space-*`, `--polvo-duration-fast`, `--polvo-ease-standard`.

| Class                     | Meaning                      |
| ------------------------- | ---------------------------- |
| `.polvo-card`               | root                         |
| `.polvo-card--plain`        | borderless variant           |
| `.polvo-card--interactive`  | interactive variant          |
| `.polvo-card__title`        | `CardTitle` heading          |
| `.polvo-card__header`       | header part                  |
| `.polvo-card__body`         | body part                    |
| `.polvo-card__footer`       | footer part                  |

`[data-interactive]` marks the interactive variant.

```css
.polvo-card { border-radius: var(--polvo-radius-md); }
```

## Accessibility

- Plain `Card` is a generic grouping container; no implicit role.
- `interactive` only styles affordance. Consumer adds `role`, `tabIndex` and key handling (see example) so pointer and keyboard both work.
- Visible `:focus-visible` ring from `--polvo-focus-ring`.
