# FilePicker

A `Button` that opens the system file chooser. The native file input is visually hidden, so no OS
chrome is drawn; theme and focus ring come from `Button`. Use it instead of a bare `<input type="file">`.

## Import

```tsx
import { FilePicker } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop          | Type                      | Default       | Notes                                        |
| ------------- | ------------------------- | ------------- | -------------------------------------------- |
| `onFiles`     | `(files: File[]) => void` | -             | required; never called with an empty list    |
| `children`    | `ReactNode`               | -             | required; the button label ("Upload images") |
| `accept`      | `string`                  | -             | native `accept`                              |
| `multiple`    | `boolean`                 | `false`       |                                              |
| `disabled`    | `boolean`                 | `false`       | disables button and input                    |
| `loading`     | `boolean`                 | `false`       | spinner on the button                        |
| `variant`     | `ButtonVariant`           | `"secondary"` | as `Button`                                  |
| `size`        | `ButtonSize`              | `"md"`        | as `Button`                                  |
| `leadingIcon` | `ReactNode`               | -             | decorative                                   |
| `inputLabel`  | `string`                  | label text    | name of the hidden input (`aria-hidden`)     |
| `className`   | `string`                  | -             | on the wrapper                               |

`ref` forwards to the `<input type="file">`. The input is reset after each pick, so choosing the same
file twice fires `onFiles` twice.

## Examples

```tsx
<FilePicker
  accept="image/png,image/jpeg,image/webp"
  multiple
  leadingIcon={<Upload />}
  onFiles={upload}
>
  Upload images
</FilePicker>
```

## Do / Don't

- Do: validate type and size in `onFiles`; `accept` is only a hint.
- Don't: render a bare `<input type="file">` anywhere in an app.

## Theming hooks

Inherits every `Button` token. Classes: `.polvo-file-picker` (wrapper), `.polvo-file-picker__input` (hidden input).

## Accessibility

The input is hidden from sight and removed from the tab order; the button is the focus stop and opens
the chooser on Enter/Space. The input is `aria-hidden`, so the button is the only control assistive tech announces (no duplicate
"Upload images"). `inputLabel` still names it for tests and `getByLabelText`.
