# Toast

Transient notification queue. Use for async results and background feedback; use Dialog when the user must decide.

## Import

```tsx
import { ToastProvider, useToast } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

### ToastProvider

| Prop              | Type            | Default          | Notes                                    |
| ----------------- | --------------- | ---------------- | ---------------------------------------- |
| `children`        | `ReactNode`     | -                | app tree; hook is available inside       |
| `defaultDuration` | `number`        | `5000`           | ms before auto-dismiss; `0` = sticky     |
| `max`             | `number`        | `5`              | oldest toasts are dropped past this      |
| `container`       | `HTMLElement \| null` | `document.body` | portal target                      |

### useToast()

| Method          | Type                          | Notes                              |
| --------------- | ----------------------------- | ---------------------------------- |
| `toast(opts)`   | `(ToastOptions) => string`    | shows a toast, returns its id      |
| `dismiss(id)`   | `(id: string) => void`        | removes one                        |
| `clear()`       | `() => void`                  | removes all                        |

`ToastOptions`: `{ title, description?, variant?, duration?, id?, action? }` with `variant: "info" | "success" | "warning" | "danger"` (default `"info"`) and `action: { label: string; onClick: () => void }` (one inline button, e.g. "Undo" / "Try again"; clicking runs it and dismisses the toast).

Look: raised surface, radius lg, an icon per variant (info, check, warning triangle, alert circle), 5s by default (paused on hover/focus). Bottom-right on desktop, bottom-center under 768px.

## Examples

```tsx
// app root, once
<ToastProvider>
  <App />
</ToastProvider>
```

```tsx
const { toast } = useToast();
toast({ title: "Saved", variant: "success" });
toast({
  title: "Upload failed",
  description: "Check your connection and retry.",
  variant: "danger",
  duration: 0, // sticky until dismissed
});
```

```tsx
toast({ title: "Task deleted", action: { label: "Undo", onClick: restore } });
toast({ title: "Couldn't save your change.", variant: "danger", action: { label: "Try again", onClick: retry } });
```

## Do / Don't

- Do: mount `ToastProvider` once, near the app root.
- Do: keep titles short; put detail in `description`.
- Don't: call `useToast()` outside the provider (it throws).
- Don't: use toasts for destructive confirmation; use Dialog.

## Theming hooks

Tokens: `--polvo-raised`, `--polvo-border`, `--polvo-text`, `--polvo-text-muted`, `--polvo-accent` (action), `--polvo-success`, `--polvo-warning`, `--polvo-danger`, `--polvo-shadow-md`, `--polvo-radius-md|sm`, `--polvo-z-toast`, `--polvo-focus-ring`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-space-*`, `--polvo-text-*`.

| Class                    | Meaning                          |
| ------------------------ | -------------------------------- |
| `.polvo-toast__region`     | fixed live region (bottom-right; bottom-center < 768px) |
| `.polvo-toast`             | one toast                        |
| `.polvo-toast--info/success/warning/danger` | variant accent   |
| `.polvo-toast__content/__title/__description` | text parts    |
| `.polvo-toast__icon`       | variant icon                     |
| `.polvo-toast__action`     | action button                    |
| `.polvo-toast__dismiss`    | close button                     |

```css
.polvo-toast { border-left-color: var(--polvo-accent); }
```

## Accessibility

- Container is a live region: `role="status"`, `aria-live="polite"`, labelled `Notifications`.
- `warning`/`danger` toasts are `role="alert"` (assertive).
- Auto-dismiss pauses while hovered or focused; every toast has a labelled `Dismiss` button.
