# Dialog

Modal panel that blocks the page until dismissed. Use for confirmations and focused forms; for non-blocking panels use Popover.

## Import

```tsx
import { Dialog } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop                 | Type                          | Default | Notes                                              |
| -------------------- | ----------------------------- | ------- | -------------------------------------------------- |
| `open`               | `boolean`                     | -       | controlled; dialog renders only when `true`        |
| `onClose`            | `() => void`                  | -       | called by Escape, overlay click and the close button |
| `title`              | `ReactNode`                   | -       | required; used for `aria-labelledby`               |
| `description`        | `ReactNode`                   | -       | linked via `aria-describedby`                      |
| `children`           | `ReactNode`                   | -       | scrollable body                                    |
| `footer`             | `ReactNode`                   | -       | action row (use `Button`)                          |
| `size`               | `"sm" \| "md" \| "lg"`        | `"md"`  | max width                                          |
| `closeOnOverlayClick`| `boolean`                     | `true`  | set `false` for destructive confirms               |
| `initialFocusRef`    | `RefObject<HTMLElement>`      | -       | focus target on open; defaults to first focusable  |
| `tone`               | `"default" \| "danger"`       | `"default"` | `danger` = flame edge: a hard delete, cannot be undone |
| `describedBy`        | `string`                      | -       | ids of body text that also describes the dialog (a warning); added to `aria-describedby` |
| `id`, `className`    | `string`                      | -       | `className` on the panel; `ref` forwards to panel  |

### ConfirmDialog

Yes/no confirm on top of `Dialog` (size `sm`). Focus starts on Cancel.

| Prop           | Type                       | Default    | Notes                                                    |
| -------------- | -------------------------- | ---------- | -------------------------------------------------------- |
| `open`         | `boolean`                  | -          | controlled                                               |
| `onClose`      | `() => void`               | -          | Cancel, Escape, overlay, close button                    |
| `onConfirm`    | `() => void`               | -          | runs on confirm; dialog stays open until you close it    |
| `title`        | `ReactNode`                | -          | a question: "Delete this task?"                          |
| `description`  | `ReactNode`                | -          | the consequence: "This can't be undone."                 |
| `confirmLabel` | `string`                   | -          | the verb: "Delete task" (never "OK"). A long label ("Delete ‹name›") is cut with "…" on the button, so put the full name in `title`, which wraps |
| `cancelLabel`  | `string`                   | `"Cancel"` | e.g. "Not now"                                           |
| `tone`         | `"danger" \| "primary"`    | `"danger"` | `danger` = solid danger button; `primary` = accent       |
| `irreversible` | `boolean`                  | `false`    | hard delete: the flame edge (`Dialog tone="danger"`)     |
| `loading`      | `boolean`                  | `false`    | spinner on the confirm button                            |
| `children`     | `ReactNode`                | -          | optional extra content                                   |

## Examples

```tsx
<Dialog
  open={open}
  onClose={() => setOpen(false)}
  title="Delete space?"
  description="This cannot be undone."
  footer={
    <>
      <Button onClick={() => setOpen(false)}>Cancel</Button>
      <Button variant="danger" onClick={remove}>Delete</Button>
    </>
  }
>
  <p>All data in this space will be removed.</p>
</Dialog>
```

```tsx
// focus a specific field when it opens
const nameRef = useRef<HTMLInputElement>(null);
<Dialog open={open} onClose={close} title="Rename" initialFocusRef={nameRef}>
  <Input ref={nameRef} label="Name" />
</Dialog>
```

Look: `--polvo-raised` surface, radius `--polvo-radius-xl`, 24px padding, footer without a divider,
buttons right-aligned (put the primary last). Under 768px it becomes a bottom sheet and the footer
stacks full-width with the primary on top.

```tsx
<ConfirmDialog
  open={confirming}
  onClose={() => setConfirming(false)}
  onConfirm={remove}
  loading={del.isPending}
  title="Delete this task?"
  description="This can't be undone."
  confirmLabel="Delete task"
/>
```

## Do / Don't

- Do: always pass `title`; it is the accessible name.
- Do: use a `danger` Button inside `footer` for destructive actions.
- Don't: use Dialog for pickers or menus; use Popover.
- Don't: nest a second modal inside one.

## Theming hooks

Tokens: `--polvo-overlay-scrim`, `--polvo-raised`, `--polvo-border`, `--polvo-text`, `--polvo-text-muted`, `--polvo-shadow-lg`, `--polvo-radius-xl`, `--polvo-ease-emphasized`, `--polvo-z-modal`, `--polvo-focus-ring`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-space-*`, `--polvo-text-*`, `--polvo-control-h-sm`.

| Class                     | Meaning              |
| ------------------------- | -------------------- |
| `.polvo-dialog`             | fixed centering wrapper |
| `.polvo-dialog__overlay`    | scrim                |
| `.polvo-dialog__panel`      | modal panel          |
| `.polvo-dialog__panel--sm/md/lg` | width modifier  |
| `.polvo-dialog__header/__title/__close` | header parts |
| `.polvo-dialog__description`| description text     |
| `.polvo-dialog__body`       | scrollable content   |
| `.polvo-dialog__footer`     | action row           |
| `.polvo-confirm__action`    | ConfirmDialog's confirm button; can shrink to the dialog's width |
| `.polvo-confirm__label`     | the confirm button's label; ends in "…" when too long |

```css
.polvo-dialog__panel { border-radius: var(--polvo-radius-full); }
```

## Accessibility

- `role="dialog"` + `aria-modal="true"`, labelled by the title (`aria-labelledby`) and described by `description` when present.
- Focus moves into the panel on open, is trapped (`Tab`/`Shift+Tab` cycle), and returns to the opener on close.
- `Escape` closes; overlay click closes unless `closeOnOverlayClick={false}`.
- Close button is labelled `Close`.
