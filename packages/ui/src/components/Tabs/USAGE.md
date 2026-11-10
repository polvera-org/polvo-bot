# Tabs

Accessible tab set: a `TabList` of `Tab` buttons and their `TabPanel`s. Controlled or uncontrolled.

## Import

```tsx
import { Tabs, TabList, Tab, TabPanel } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

### Tabs

| Prop             | Type                            | Default        | Notes                                          |
| ---------------- | ------------------------------- | -------------- | ---------------------------------------------- |
| `value`          | `string`                        | -              | controlled active value                        |
| `defaultValue`   | `string`                        | `""`           | uncontrolled initial value                     |
| `onValueChange`  | `(value: string) => void`       | -              | called on select/keyboard activation           |
| `orientation`    | `"horizontal" \| "vertical"`    | `"horizontal"` | sets arrow-key axis + `aria-orientation`       |
| `...rest`        | native `<div>` attributes       | -              | `ref` forwarded                                |

### TabList / Tab / TabPanel

| Component  | Element    | Props                                                        |
| ---------- | ---------- | ------------------------------------------------------------ |
| `TabList`  | `<div>`    | `role="tablist"`, native `<div>` attrs                       |
| `Tab`      | `<button>` | `value: string` (required); native `<button>` attrs          |
| `TabPanel` | `<div>`    | `value: string` (required); native `<div>` attrs             |

Every `value` must be unique within a `Tabs` and match a `Tab` to its `TabPanel`.

## Examples

```tsx
<Tabs defaultValue="profile">
  <TabList>
    <Tab value="profile">Profile</Tab>
    <Tab value="security">Security</Tab>
    <Tab value="billing" disabled>Billing</Tab>
  </TabList>
  <TabPanel value="profile">Profile settings…</TabPanel>
  <TabPanel value="security">Security settings…</TabPanel>
  <TabPanel value="billing">Billing settings…</TabPanel>
</Tabs>
```

```tsx
const [tab, setTab] = useState("profile");

<Tabs value={tab} onValueChange={setTab} orientation="vertical">
  <TabList>
    <Tab value="profile">Profile</Tab>
    <Tab value="security">Security</Tab>
  </TabList>
  <TabPanel value="profile">…</TabPanel>
  <TabPanel value="security">…</TabPanel>
</Tabs>;
```

Selected = ink text + 2px accent underline only (no fill); hover changes the text color only, so a
hovered selected tab still reads as selected. Use Tabs for top-level sections (Companies / People /
Deals, Settings sub-nav). For scopes and view switches inside a list use `SegmentedControl`.

## Do / Don't

- Do: keep one `Tab` per `TabPanel` and use matching `value`s.
- Do: use `disabled` for temporarily unavailable tabs.
- Don't: use Tabs for navigation between routes; use links.
- Don't: put a second focusable control inside a `Tab` (activate with Enter/Space automatically).

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-border`, `--polvo-text`, `--polvo-text-muted`, `--polvo-accent`, `--polvo-focus-ring`, `--polvo-space-*`, `--polvo-text-sm`, `--polvo-weight-medium`, `--polvo-duration-fast`.

| Class                   | Meaning                          |
| ----------------------- | -------------------------------- |
| `.polvo-tabs`             | root                             |
| `.polvo-tabs--vertical`   | vertical orientation             |
| `.polvo-tabs__list`       | `role="tablist"`                 |
| `.polvo-tabs__tab`        | `role="tab"`                     |
| `.polvo-tabs__panel`      | `role="tabpanel"`                |

Selected tab sets `background-color`; hover/active add translucent `background-image` overlays. State attributes: `[aria-selected="true"]`, `[aria-orientation]`, `:disabled`.

```css
.polvo-tabs__tab { border-radius: var(--polvo-radius-sm) var(--polvo-radius-sm) 0 0; }
```

## Accessibility

- `TabList` is `role="tablist"` with `aria-orientation`; each `Tab` is `role="tab"` with `aria-selected`, `aria-controls`; each `TabPanel` is `role="tabpanel"` with `aria-labelledby`.
- Roving tabindex: the selected tab is `tabIndex=0`, others `-1`.
- Keyboard (horizontal): `ArrowLeft`/`ArrowRight` move + activate; `Home`/`End` go to the ends. Vertical uses `ArrowUp`/`ArrowDown`. Disabled tabs are skipped. `Tab` moves to the next control normally.
- Activation is automatic on focus (arrow keys select immediately).
- Inactive panels use `hidden`, so they are removed from the accessibility tree.
