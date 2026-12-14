# Tooltip

A short hint on hover and keyboard focus. For anything with controls inside use Popover.

## Import

```tsx
import { Tooltip } from "@polvo/ui";
```

## Props

| Prop        | Type                                                         | Default          | Notes                                                                            |
| ----------- | ------------------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------- |
| `trigger`   | `(props) => ReactElement`                                    | required         | spread the props onto a focusable element; it gets `aria-describedby` while open |
| `content`   | `ReactNode`                                                  | required         | the words                                                                        |
| `placement` | `"bottom-start" \| "bottom-end" \| "top-start" \| "top-end"` | `"bottom-start"` | auto-flips and shifts inside the viewport                                        |

Shows on hover and focus; hides on leave, blur or Escape. The trigger keeps its own accessible name.

```tsx
<Tooltip
  content="New runs wait for a free slot."
  trigger={(props) => (
    <button type="button" aria-label="About run slots" {...props}>
      <Icon icon={InfoIcon} />
    </button>
  )}
/>
```
