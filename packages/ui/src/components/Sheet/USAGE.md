# Sheet

A short task on top of the screen you are on: pick one, fill a few fields, jump somewhere. Bottom sheet on a phone, centred near the top on wider screens.

## Import

```tsx
import { Sheet } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop                  | Type                     | Default  | Notes                                               |
| --------------------- | ------------------------ | -------- | --------------------------------------------------- |
| `open`                | `boolean`                | required |                                                     |
| `onClose`             | `() => void`             | required | Escape, the backdrop and the close button call it   |
| `title`               | `ReactNode`              | required | names the dialog, even when hidden                  |
| `hideTitle`           | `boolean`                | `false`  | title for screen readers only                       |
| `description`         | `ReactNode`              | -        | one muted line under the title                      |
| `footer`              | `ReactNode`              | -        | actions pinned under the body, primary last         |
| `size`                | `"sm" \| "md" \| "lg"`   | `"md"`   | 26 / 32 / 44rem on tablet and desktop; phone = full |
| `padded`              | `boolean`                | `true`   | off when the body is a list that reaches the edges  |
| `closeOnOverlayClick` | `boolean`                | `true`   |                                                     |
| `initialFocusRef`     | `RefObject<HTMLElement>` | -        | defaults to the first focusable                     |
| `className`, `id`     | `string`                 | -        | `ref` forwarded to the panel                        |

## Examples

```tsx
<Sheet
  open={open}
  onClose={close}
  title="Rename space"
  footer={
    <>
      <Button variant="ghost" onClick={close}>
        Cancel
      </Button>
      <Button variant="primary" onClick={save}>
        Save
      </Button>
    </>
  }
>
  <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} />
</Sheet>
```

## Do / Don't

- Do: use it for a task under a minute with at most four fields, or to pick one of a list.
- Do: use `ConfirmDialog` for "are you sure"; a sheet is not a confirmation.
- Don't: put anything in a sheet that deserves a link. If it has a URL, it is a page.
- Don't: open a sheet from a sheet.

## Theming hooks

Tokens: `--polvo-raised`, `--polvo-border`, `--polvo-overlay-scrim`, `--polvo-radius-xl`, `--polvo-shadow-lg`, `--polvo-z-modal`, `--polvo-duration-base`, `--polvo-ease-emphasized`.

| Class                                                | Element             |
| ---------------------------------------------------- | ------------------- |
| `.polvo-sheet`                                       | fixed layer         |
| `.polvo-sheet__backdrop`                             | scrim               |
| `.polvo-sheet__panel`, `--sm/--md/--lg/--flush`      | the dialog          |
| `.polvo-sheet__grabber`                              | phone drag hint     |
| `.polvo-sheet__header/__title/__description/__close` | header parts        |
| `.polvo-sheet__body/__footer`                        | content and actions |

## Accessibility

- `role="dialog"`, `aria-modal`, named by the title, described by the description.
- Focus moves in on open, is trapped while open, and returns to the opener on close.
- Escape closes. The close button is always present and at least 44px on a phone.
- The slide-in is removed under `prefers-reduced-motion`.
