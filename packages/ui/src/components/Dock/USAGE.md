# Dock

The app's few top-level places as a row of icon-over-label links: the bottom bar on a phone, the foot of the chat list on wider screens.

## Import

```tsx
import { Dock, DockItem } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### Dock

`aria-label` (default "Main"), children = two to five `DockItem`s, native `<nav>` attributes, `ref` forwarded.

### DockItem

| Prop         | Type              | Default  | Notes                                     |
| ------------ | ----------------- | -------- | ----------------------------------------- |
| `label`      | `string`          | required | one word, always visible                  |
| `icon`       | `ReactNode`       | required | a Phosphor icon through `Icon`            |
| `href`       | `string`          | required |                                           |
| `onClick`    | `(event) => void` | -        | for client-side routing                   |
| `current`    | `boolean`         | `false`  | `aria-current="page"`                     |
| `badge`      | `number`          | `0`      | things waiting here; 0 hides it           |
| `badgeLabel` | `string`          | -        | what the badge counts, for screen readers |
| `className`  | `string`          | -        | `ref` forwarded to the link               |
| `bare`       | `boolean`         | `false`  | no `<li>` of its own: a parent (such as `Reorderable itemAs="li" itemClassName="polvo-dock__cell"`) wraps it |

## Examples

```tsx
<Dock>
  <DockItem icon={<MessageCircle />} label="Chats" href="/" current badge={3} badgeLabel="unread" />
  <DockItem icon={<Zap />} label="Automations" href="/automations" />
  <DockItem icon={<FileText />} label="Pages" href="/pages" />
  <DockItem icon={<Settings />} label="Settings" href="/settings" />
</Dock>
```

## Do / Don't

- Do: keep it to the places the owner goes daily. Everything else lives one tap inside one of them.
- Don't: add a fifth item without removing one first, or hide labels.

## Theming hooks

Tokens: `--polvo-bg`, `--polvo-border`, `--polvo-text`, `--polvo-text-muted`, `--polvo-accent`, `--polvo-selected-bg`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-radius-xl`.

| Class                               | Element      |
| ----------------------------------- | ------------ |
| `.polvo-dock`, `__items`, `__cell`  | nav and list |
| `.polvo-dock__item`, `--current`    | link         |
| `.polvo-dock__icon/__label/__badge` | parts        |

## Accessibility

- A `<nav>` landmark with a list of links; each at least 52px tall.
- Current is a filled pill behind the icon plus bold ink, hover is an overlay: the two never fight.
- Respects the bottom safe-area inset.
