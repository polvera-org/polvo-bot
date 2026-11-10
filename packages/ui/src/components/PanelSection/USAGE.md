# PanelSection

A titled block in a `SidePanel` body: Notes, People, Open deals, Activity. Overline heading + optional aside (count, quiet button).

## Import

```tsx
import { PanelSection } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop      | Type                          | Default  | Notes                                                    |
| --------- | ----------------------------- | -------- | -------------------------------------------------------- |
| `title`   | `ReactNode`                   | required | `<h3>` overline; names the `<section>`                   |
| `aside`   | `ReactNode`                   | -        | right side of the heading: count, `Button size="sm"`     |
| `...rest` | native `<section>` attributes | -        | `ref` forwarded; `aria-label` replaces the title as name |

## Examples

```tsx
<PanelSection title="Notes">
  <Textarea aria-label="Notes" variant="ghost" autosize placeholder="Add notes…" />
</PanelSection>

<PanelSection title="People" aside={contacts.length}>
  <ListGroup>…</ListGroup>
</PanelSection>
```

## Do / Don't

- Do: one short noun per title.
- Don't: nest sections; don't put the panel's main fields here (use `PropertyList`).

## Theming hooks

Tokens: `--polvo-text-xs`, `--polvo-text-muted`, `--polvo-weight-bold`, `--polvo-space-*`, `--polvo-control-h-sm`.

| Class                                        | Element |
| -------------------------------------------- | ------- |
| `.polvo-panel-section`                         | root    |
| `.polvo-panel-section__header/__title/__aside` | parts   |

## Accessibility

- `<section>` labelled by its `<h3>` (the `SidePanel` title is the `<h2>`).
