# Popover

Anchored floating panel opened from a trigger. Use for menus, pickers and small detail panels; for blocking flows use Dialog.

## Import

```tsx
import { Popover } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop            | Type                                                     | Default          | Notes                                                       |
| --------------- | -------------------------------------------------------- | ---------------- | ----------------------------------------------------------- |
| `trigger`       | `(props) => ReactElement`                                | required         | render function; spread the props onto your trigger element |
| `children`      | `ReactNode \| ({ close }) => ReactNode`                   | required         | panel content; function form gets `close()`                 |
| `open`          | `boolean`                                                | -                | controlled; omit for uncontrolled                           |
| `defaultOpen`   | `boolean`                                                | `false`          | uncontrolled initial state                                  |
| `onOpenChange`  | `(open: boolean) => void`                                | -                | fires on every change                                       |
| `placement`     | `"bottom-start" \| "bottom-end" \| "top-start" \| "top-end"` | `"bottom-start"` | preferred side; auto-flips when the other side has more room, then shifts inside the viewport. Resolved side is on `data-placement` |
| `initialFocus`  | `boolean`                                                | `true`           | focus first focusable in panel (or panel) on open           |
| `returnFocus`   | `boolean`                                                | `true`           | focus trigger on close                                      |
| `role`          | `"dialog" \| "menu" \| "listbox" \| "grid" \| "region"`   | `"dialog"`       | also drives the trigger's `aria-haspopup`                   |
| `aria-label` / `aria-labelledby` | `string`                              | -                | label the panel                                             |
| `id`, `className` | `string`                                               | -                | `className` goes on the panel; `ref` forwards to the panel  |

## Examples

```tsx
<Popover
  trigger={({ ref, ...props }) => (
    <Button ref={ref} {...props}>
      Details
    </Button>
  )}
>
  <p>Anything goes here.</p>
</Popover>
```

```tsx
const [open, setOpen] = useState(false);
<Popover
  open={open}
  onOpenChange={setOpen}
  placement="bottom-end"
  trigger={({ ref, ...props }) => (
    <button ref={ref} {...props} className="my-trigger">
      Menu
    </button>
  )}
>
  {({ close }) => <Button onClick={close}>Close</Button>}
</Popover>
```

Look: `--polvo-raised`, radius lg, `--polvo-shadow-md`, 6px padding. Height is capped to the room on its
side (`--polvo-available-height`) and scrolls beyond that. For "⋯" action lists use `Menu`.

## Do / Don't

- Do: spread every prop from the trigger render function; they carry `ref`, aria and the toggle handlers.
- Do: render the trigger yourself so it can be a Button, Input or icon button.
- Don't: build your own absolutely-positioned panel; Popover portals to `document.body` and positions itself.
- Don't: use Popover for a blocking confirmation — use Dialog.

## Theming hooks

Tokens: `--polvo-raised`, `--polvo-border`, `--polvo-text`, `--polvo-shadow-md`, `--polvo-radius-lg`, `--polvo-z-dropdown` (above modal: popovers float over dialogs and panels), `--polvo-enter-distance`, `--polvo-duration-base`, `--polvo-focus-ring`, `--polvo-space-1|2`, `--polvo-text-sm`.

| Class                              | Meaning              |
| ---------------------------------- | -------------------- |
| `.polvo-popover`                     | panel                |
| `.polvo-popover--bottom-start` etc.  | placement modifier   |

```css
.polvo-popover { min-width: 16rem; }
```

## Accessibility

- Trigger gets `aria-haspopup`, `aria-expanded`, `aria-controls` and an id; panel gets `role` and is labelled by `aria-label`/`aria-labelledby`.
- Click on the trigger toggles; `ArrowDown`/`ArrowUp` on the trigger opens.
- `Escape` closes and returns focus to the trigger; click outside closes without moving focus.
- `initialFocus` moves focus into the panel on open (set `false` when you manage focus yourself).
- Keyboard map: `Escape` close; otherwise focus stays in the panel.
