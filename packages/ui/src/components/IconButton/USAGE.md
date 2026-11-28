# IconButton

Square, icon-only button for toolbars, panel headers and "⋯" triggers. Use `Button` when there is room for a word.

## Import

```tsx
import { IconButton } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop         | Type                                              | Default   | Notes                                                        |
| ------------ | ------------------------------------------------- | --------- | ------------------------------------------------------------ |
| `icon`       | `ReactNode`                                       | required  | decorative Phosphor icon through `Icon`, rendered `aria-hidden` |
| `aria-label` | `string`                                          | required  | accessible name; also the native tooltip unless `title` is set |
| `variant`    | `"primary" \| "sky" \| "secondary" \| "ghost" \| "danger"` | `"ghost"` | same fills as `Button`; round                         |
| `size`       | `"sm" \| "md"`                                    | `"md"`    | 34px / 44px                                                  |
| `type`       | `"button" \| "submit" \| "reset"`                 | `"button"`|                                                              |
| `loading`    | `boolean`                                         | `false`   | spinner in place of the icon; clicks blocked; stays focusable (`aria-disabled`, `aria-busy`) |
| `...rest`    | native `<button>` attributes (no `children`)      | -         | `ref` forwarded                                              |

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";

<IconButton icon={<Icon icon={XIcon} />} aria-label="Close" onClick={onClose} />
```

```tsx
// as a Popover / Menu trigger: spread the trigger props
<Menu trigger={(p) => <IconButton {...p} icon={<Icon icon={DotsThreeIcon} />} aria-label="More actions" />}>…</Menu>
```

```tsx
// busy: the same button, a spinner instead of the icon, focus kept
<IconButton icon={<Icon icon={MicrophoneIcon} />} aria-label="Voice input" loading={writingOut} />
```

## Do / Don't

- Do: always pass a specific `aria-label` ("Delete comment", not "Delete").
- Don't: put text in it; don't use it for the screen's main action.

## Theming hooks

Tokens: same as `Button`, plus `--polvo-text-muted` (resting icon color for ghost).

| Class                       | Element / state     |
| --------------------------- | ------------------- |
| `.polvo-icon-button`          | root (also `.polvo-button .polvo-button--<variant>`) |
| `.polvo-icon-button--sm/--md` | size                |
| `.polvo-button__icon`         | icon slot           |

## Accessibility

- Under 768px the hit area is at least 44×44px (inherited from `Button`'s invisible `::after`), so `sm` stays a comfortable touch target.
- Native `<button>`; the name comes from `aria-label` (required by the type).
- `:focus-visible` ring from `--polvo-focus-ring`.
