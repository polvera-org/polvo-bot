# RowGroup

A few related rows on one soft rounded surface with hairlines between them: a settings list, a section of a form, the facts on a profile.

## Import

```tsx
import { RowGroup } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop           | Type                          | Default | Notes                                       |
| -------------- | ----------------------------- | ------- | ------------------------------------------- |
| `title`        | `ReactNode`                   | -       | small heading above the group               |
| `aside`        | `ReactNode`                   | -       | right of the heading: a count, a quiet link |
| `note`         | `ReactNode`                   | -       | one muted line under the group              |
| `headingLevel` | `2 \| 3 \| 4`                 | `2`     |                                             |
| `children`     | `ReactNode`                   | -       | each direct child is one row                |
| `...rest`      | native `<section>` attributes | -       | `ref` forwarded                             |

## Examples

```tsx
<RowGroup title="Your team" note="Everything about who works for you.">
  <NavRow
    icon={<Bot />}
    label="Agents"
    description="Who they are and what they do"
    href="/agents"
  />
  <NavRow
    icon={<Sparkles />}
    label="Skills"
    description="What they know how to do"
    href="/skills"
  />
</RowGroup>
```

```tsx
<RowGroup title="Limits">
  <FormField layout="row" label="Ask before spending" description="It stops and waits for your OK.">
    <Switch checked={ask} onChange={setAsk} />
  </FormField>
</RowGroup>
```

## Do / Don't

- Do: group by what the owner is trying to do, two to six rows a group.
- Don't: nest groups, or put a `Card` inside one.
- Don't: use it for the chat list (`ChatList`) or for data tables.

## Theming hooks

Tokens: `--polvo-surface-2`, `--polvo-border`, `--polvo-radius-xl`, `--polvo-text-muted`, `--polvo-space-*`.

| Class                                      | Element      |
| ------------------------------------------ | ------------ |
| `.polvo-row-group`                         | root         |
| `.polvo-row-group__header/__title/__aside` | heading line |
| `.polvo-row-group__surface`                | the surface  |
| `.polvo-row-group__note`                   | the note     |

## Accessibility

- A `<section>` named by its title (or by `aria-label` when there is no title).
