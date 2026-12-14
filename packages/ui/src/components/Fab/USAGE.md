# Fab

Floating action button: the one thing you can add on this screen.

## Import

```tsx
import { Fab } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                         | Default  | Notes                                            |
| ---------- | ---------------------------- | -------- | ------------------------------------------------ |
| `icon`     | `ReactNode`                  | required | a Phosphor icon through `Icon`, decorative       |
| `label`    | `string`                     | required | accessible name, tooltip, and text when extended |
| `extended` | `boolean`                    | `false`  | 9px button with the label next to the icon             |
| `...rest`  | native `<button>` attributes | -        | `ref` forwarded                                  |

## Examples

```tsx
<Screen title="Chats" fab={<Fab icon={<Icon icon={PlusIcon} />} label="New agent" onClick={create} />}>
  …
</Screen>
```

## Do / Don't

- Do: one per screen, on a list whose verb is "add one", on a phone.
- Do: let `PageScaffold` decide: give it `primaryAction` and it renders a Fab on a phone, a header button on wider screens.
- Don't: use it for Save, for navigation, or on a form.

## Theming hooks

Tokens: `--polvo-accent`, `--polvo-accent-contrast`, `--polvo-shadow-md`, `--polvo-radius-full`, `--polvo-hover-overlay`, `--polvo-active-overlay`.

| Class                      | Element |
| -------------------------- | ------- |
| `.polvo-fab`, `--extended` | button  |
| `.polvo-fab__icon/__label` | parts   |

## Accessibility

- A real `<button>`, 56px. The label is its name (`aria-label` when round, visible text when extended).
- It sits after the body in focus order; the same action must also be reachable from an empty state.
