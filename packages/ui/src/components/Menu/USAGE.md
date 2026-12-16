# Menu + MenuItem + MenuSeparator

Action list behind a "⋯" button, on `Popover` (portaled, flips/shifts in the viewport). Destructive actions live here, never as red buttons at rest.

## Import

```tsx
import { Menu, MenuItem, MenuSeparator } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### Menu

| Prop           | Type                                  | Default        | Notes                                          |
| -------------- | ------------------------------------- | -------------- | ---------------------------------------------- |
| `trigger`      | `(props) => ReactElement`             | required       | spread the props onto your trigger (`IconButton`) |
| `children`     | `ReactNode`                           | required       | `MenuItem`s / `MenuSeparator`s                 |
| `placement`    | `PopoverPlacement`                    | `"bottom-end"` | preferred side; auto-flips                     |
| `open` / `defaultOpen` / `onOpenChange` | -            | -              | same as `Popover`                              |
| `aria-label`   | `string`                              | -              | names the menu                                 |
| `className`    | `string`                              | -              | on the popover panel                           |

### MenuItem (`<button role="menuitem">`)

| Prop       | Type                         | Default | Notes                                                           |
| ---------- | ---------------------------- | ------- | --------------------------------------------------------------- |
| `onSelect` | `() => void`                 | -       | runs after the menu closes and focus is back on the trigger     |
| `icon`     | `ReactNode`                  | -       | decorative leading icon                                         |
| `shortcut` | `string`                     | -       | the key that does the same, shown at the end ("Alt+W"); display only |
| `danger`   | `boolean`                    | `false` | danger text; label it with an ellipsis ("Delete task…") and confirm |
| `...rest`  | native `<button>` attributes | -       | `ref` forwarded; `onClick` + `preventDefault()` keeps the menu open |

### MenuSeparator

`role="separator"` hairline. Native `<div>` attributes.

## Examples

```tsx
import { Icon } from "@polvo/ui";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";

<Menu aria-label="Task actions" trigger={(p) => <IconButton {...p} icon={<Icon icon={DotsThreeIcon} />} aria-label="More actions" />}>
  <MenuItem icon={<Icon icon={PencilSimpleIcon} />} onSelect={rename}>Rename</MenuItem>
  <MenuSeparator />
  <MenuItem icon={<Icon icon={TrashIcon} />} danger onSelect={() => setConfirming(true)}>Delete task…</MenuItem>
</Menu>
<ConfirmDialog open={confirming} … />
```

## Do / Don't

- Do: open a `ConfirmDialog` from danger items.
- Don't: nest menus; don't put form fields in a menu (use `Popover`).

## Theming hooks

Tokens: Popover's (`--polvo-raised`, `--polvo-radius-lg`, `--polvo-shadow-md`) + `--polvo-danger`, `--polvo-hover-overlay`, `--polvo-focus-ring`.

| Class                                    | Element         |
| ---------------------------------------- | --------------- |
| `.polvo-menu`                              | popover panel   |
| `.polvo-menu__items`                       | item container  |
| `.polvo-menu__item`, `--danger`            | item            |
| `.polvo-menu__icon/__label`                | item parts      |
| `.polvo-menu__separator`                   | separator       |

## Accessibility

- Trigger gets `aria-haspopup="menu"`, `aria-expanded`, `aria-controls`; ArrowDown/Up on it opens.
- Panel `role="menu"`; items `role="menuitem"`, `tabIndex=-1`; first item focused on open.
- ArrowDown/ArrowUp wrap, Home/End jump (disabled items skipped), Enter/Space activate, Escape closes and returns focus, Tab closes.
