# Select

Themed dropdown for choosing one option. Custom listbox, not a native `<select>` (native popups ignore the theme). Never use a bare `<select>`.

## Import

```tsx
import { Select } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop           | Type                                              | Default     | Notes                                           |
| -------------- | ------------------------------------------------- | ----------- | ----------------------------------------------- |
| `options`      | `{ value: string; label: string; disabled?: boolean; icon?: ReactNode; description?: string }[]` | required | order = display order; `icon` = decorative visual before the label (list + trigger); `description` = muted second line in the list |
| `value`        | `string`                                          | -           | controlled; omit for uncontrolled               |
| `defaultValue` | `string`                                          | `""`        | uncontrolled initial                            |
| `onChange`     | `(value: string) => void`                         | -           | fires on user commit only                       |
| `placeholder`  | `string`                                          | `"Select…"` | shown when no match                             |
| `label` / `hint` / `error` | `ReactNode`                           | -           | same semantics as Input                         |
| `disabled`     | `boolean`                                         | `false`     |                                                 |
| `variant`      | `"default" \| "ghost"`                            | `"default"` | `ghost` looks like text until hover (chevron appears); for `SidePanel` property rows |
| `name`         | `string`                                          | -           | renders hidden input for native form submit     |
| `id`, `className`, `aria-label` | -                                | -           | `aria-label` needed when no `label`             |
| `searchable`   | `boolean`                                         | `false`     | a search field at the top of the list narrows it (label or description, any case); for long lists |
| `searchLabel` / `searchPlaceholder` | `string`                     | `"Search"` / `"Search…"` | the search field's accessible name and placeholder |
| `noMatches`    | `ReactNode`                                       | `"Nothing matches."` | shown when the search keeps nothing |

## Examples

```tsx
<Select label="Role" options={[{ value: "a", label: "Admin" }, { value: "m", label: "Member" }]} defaultValue="m" />
```

```tsx
const [v, setV] = useState("a");
<Select aria-label="Sort" options={opts} value={v} onChange={setV} />
```

The list is portaled to `<body>` and positioned with `position: fixed`: it flips above the trigger
when there is no room below and shifts to stay inside the viewport, so it never spills out of a panel.
It is at least as wide as the trigger; its height is capped to the room available
(`--polvo-available-height`, max 320px). The selected option shows a check icon.

Per-option `icon` (e.g. an avatar) renders before the label in each row and, for the selected
option, in the trigger. It is `aria-hidden`: the label stays the accessible name and drives typeahead.
Direct `<svg>` children (Phosphor icons through `Icon`) are sized to 16px; components keep their own size.

```tsx
<Select
  label="Assistant"
  options={agents.map((a) => ({
    value: a.id,
    label: a.name,
    icon: <AgentAvatar seed={a.avatarSeed ?? a.name} size="xs" />,
  }))}
  value={agentId}
  onChange={setAgentId}
/>
```

```tsx
<Select aria-label="Status" variant="ghost" options={statusOptions} value={status} onChange={setStatus} />
```

A long label never widens what holds the select: the trigger fills its container and truncates
the label with an ellipsis, and the open list wraps it. Where the select is shrink-wrapped (a
toolbar), it is as wide as its label.

A long list is `searchable`, with a `description` for what tells options apart. The search field
takes the focus when the list opens; typing on the closed trigger opens it with that letter
searched. Each opening starts with an empty search.

```tsx
<Select
  aria-label="Voice"
  searchable
  searchLabel="Search voices"
  options={voices.map((v) => ({ value: v.voiceId, label: v.name, description: v.category ?? undefined }))}
  value={voiceId}
  onChange={setVoiceId}
/>
```

## Do / Don't

- Do: give every option a unique `value`.
- Don't: use `<select>`; don't pass non-string values (map them).
- Don't: expect `onChange` when the parent changes `value`.

## Theming hooks

Tokens: `--polvo-surface`, `--polvo-raised` (list), `--polvo-border`, `--polvo-border-strong`, `--polvo-text`, `--polvo-text-muted`, `--polvo-text-subtle`, `--polvo-accent`, `--polvo-accent-subtle`, `--polvo-hover-overlay`, `--polvo-shadow-md`, `--polvo-z-dropdown`, `--polvo-radius-md|lg|sm`.

| Class                          | Meaning                   |
| ------------------------------ | ------------------------- |
| `.polvo-select`                  | relative wrapper          |
| `.polvo-select__trigger`         | trigger button            |
| `.polvo-select__trigger--ghost`  | ghost variant             |
| `.polvo-select__trigger--invalid`| error state               |
| `.polvo-select__value/__placeholder/__chevron` | trigger parts |
| `.polvo-select__icon`            | option icon (list row + trigger) |
| `.polvo-select__list`            | popover listbox           |
| `.polvo-select__option`          | option row                |
| `.polvo-select__option-label/__check` | option parts         |
| `.polvo-select__option-text/__option-description` | label and description, when there is a description |
| `.polvo-select__list--search`    | searchable popover: `.polvo-select__search` (field), `.polvo-select__options` (listbox), `.polvo-select__empty` |

State attributes (stable): `[aria-selected="true"]` selected, `[data-active]` highlighted (hover or keyboard), `[aria-disabled="true"]`.
Selected = `background-color`; active = `background-image` overlay; they compose, so hover on the selected row stays visible in both themes.

```css
.polvo-select__option[aria-selected="true"] { background-color: var(--polvo-accent); color: var(--polvo-accent-contrast); }
```

## Accessibility

- Trigger is `role="combobox"` (`aria-haspopup="listbox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`); list is `role="listbox"` with `role="option"` + `aria-selected`.
- Keys on trigger: ArrowDown/Up open + move (skip disabled), Home/End, Enter/Space open or commit, Escape close, Tab close, printable chars typeahead.
- Focus stays on the trigger; click outside closes; focus returns after commit.
- Searchable: the focus moves to the search field (a textbox with `aria-controls` and `aria-activedescendant`); ArrowDown/Up move through the matches, Enter commits, Escape and Tab close and give the focus back to the trigger. Home/End move the caret there.
- An option with a `description` is named by its label (`aria-labelledby`) and described by the description (`aria-describedby`).
