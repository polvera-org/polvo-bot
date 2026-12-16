# WindowTabs

A browser-style tab strip for things kept open across screens: the open chats in the app's top
bar. Each tab is a navigation the app does in `onSelect`; there are no panels.

Use `Tabs` for sections of one page (with panels, an underline and automatic activation). Use
`WindowTabs` when the tabs are a working set the owner opens and closes, and the content is a
route.

## Import

```tsx
import { WindowTab, WindowTabs } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

### WindowTabs

| Prop         | Type                      | Default  | Notes                                |
| ------------ | ------------------------- | -------- | ------------------------------------ |
| `aria-label` | `string`                  | required | "Open chats"                         |
| `children`   | `WindowTab`s              | -        | in strip order                       |
| `...rest`    | native `<div>` attributes | -        | `ref` forwarded; `role` is `tablist` |

### WindowTab

| Prop              | Type                             | Default                            | Notes                                                                                                                                                                                                                          |
| ----------------- | -------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `label`           | `ReactNode`                      | required                           | who or what; truncates last (keeps 4 characters)                                                                                                                                                                               |
| `accessibleName`  | `string`                         | required                           | the whole tab in words                                                                                                                                                                                                         |
| `onSelect`        | `() => void`                     | required                           | click, Enter, Space                                                                                                                                                                                                            |
| `selected`        | `boolean`                        | `false`                            | the content on screen; at most one                                                                                                                                                                                             |
| `tabStop`         | `boolean`                        | `false`                            | the one keyboard stop when none is selected                                                                                                                                                                                    |
| `media`           | `ReactNode`                      | -                                  | 20px: an `AgentAvatar` or an icon tile                                                                                                                                                                                         |
| `detail`          | `ReactNode`                      | -                                  | dim, after " · "; truncates first                                                                                                                                                                                              |
| `mark`            | `ReactNode`                      | -                                  | state at the end: `TypingDots`, a `CountBadge`…                                                                                                                                                                                |
| `count`           | `number`                         | -                                  | a group's pane count: a small chip after the label, titled "3 panes"; 0 or omitted: none                                                                                                                                       |
| `editing`         | `boolean`                        | `false`                            | an input replaces the label (the tab button stays, showing only its media, and the input sits beside it, never inside)                                                                                                         |
| `onRename`        | `(name: string \| null) => void` | -                                  | the edit ended, once: Enter or blur gives the trimmed name (`""` when cleared: the app goes back to its automatic name); Escape gives `null` (cancelled). Then set `editing` false; Enter and Escape put focus back on the tab |
| `renameValue`     | `string`                         | `label` when text                  | the input's start value (selected on open)                                                                                                                                                                                     |
| `renameLabel`     | `string`                         | `"Name"`                           | the input's accessible name: "Group name"                                                                                                                                                                                      |
| `renameMaxLength` | `number`                         | `40`                               |                                                                                                                                                                                                                                |
| `controls`        | `string`                         | -                                  | `aria-controls`: the id of the main region                                                                                                                                                                                     |
| `onClose`         | `() => void`                     | -                                  | omit: the tab cannot be closed (no cross)                                                                                                                                                                                      |
| `closeLabel`      | `string`                         | `Close the tab "<accessibleName>"` | the cross's accessible name                                                                                                                                                                                                    |
| `closeTitle`      | `string`                         | `"Close tab"`                      | the cross's tooltip; name the shortcut if any                                                                                                                                                                                  |
| `...rest`         | native `<button>` attributes     | -                                  | on the tab (`onContextMenu` included: open a `ContextMenu` there); `ref` forwarded to it.                                                                                                                                      |

## Example

```tsx
<WindowTabs aria-label="Open chats">
  {tabs.map((t, i) => (
    <WindowTab
      key={t.id}
      selected={t.id === active}
      tabStop={!active && i === 0}
      media={<AgentAvatar seed={t.seed} size={20} state={t.face} />}
      label={t.name}
      detail={t.title}
      mark={t.working ? <TypingDots label="" /> : null}
      accessibleName={`${t.name}, ${t.title}, working`}
      controls="shell-stage"
      onSelect={() => navigate(`/chat/${t.id}`)}
      onClose={() => close(t.id)}
    />
  ))}
</WindowTabs>
```

## Look

The strip sits on its bar's bottom edge and overlaps the bar's 1px bottom hairline: give the bar
a bottom border and align the strip to it. The selected tab is paper (`--polvo-bg`) with a
hairline on top and sides and none underneath, so it joins the content below. Unselected tabs
are transparent with muted text. Hover and pressed are overlays (`background-image`), selected is
a fill (`background-color`), declared after `:hover` with the same specificity, so a hovered
selected tab still reads as selected.

Tabs shrink from 220px to 112px, or to 120px when they have a cross, then the strip scrolls
sideways. On touch screens the selected tab stops at 160px, so its mark and its larger cross both
fit. The strip's scrollbar is hidden on purpose (a bar would break the join); keep another way to reach
every tab, such as a menu.

On a tab with a cross, the mark and the cross share one spot at the end: the cross shows in the
mark's place, which is at least 24px wide. A wider mark, such as a `CountBadge` reading "99+",
takes the room it needs and the label shrinks for it.

## A group's tab

Put a `PaneGlyph` in `media`, the group's name in `label`, and the number of panes in `count`. A
tab with a count (or being renamed) is roomier: 250px, 168px at the least. The mark at the end
is still the worst state inside. Double-click (or the menu) sets `editing`; the typing keys stay
in the field and do not move the strip's focus, select or close the tab.

## Do / Don't

- Do: give every tab an `accessibleName` that says its state in words; the mark is decorative.
- Do: keep the controls that open and list tabs (`+`, a menu) outside the strip, so they never
  scroll away.
- Don't: use it for sections of a page; use `Tabs`.
- Don't: put links or other controls inside `label` or `mark`.

## Accessibility

- `role="tablist"`, `aria-orientation="horizontal"`; each tab is a `role="tab"` button with
  `aria-selected` and `aria-controls`.
- One tab stop (roving `tabIndex`): the selected tab, else the one with `tabStop`.
- Arrow Left/Right move focus and wrap; Home and End go to the ends. Arrows never select:
  activation is manual, with Enter or Space, because selecting is a navigation.
- Delete closes the focused tab and moves focus to the tab on its right, else its left.
  Middle-click closes too.
- The cross is a pointer target (`tabIndex={-1}`) with its own label; it shows on hover and on
  keyboard focus in place of the mark, and on touch screens on the selected tab after the mark.
- A tab that becomes selected scrolls itself into view.

## Theming hooks

Tokens: `--polvo-bg`, `--polvo-border`, `--polvo-text`, `--polvo-text-muted`,
`--polvo-text-subtle`, `--polvo-border-strong`, `--polvo-surface`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-focus-ring`,
`--polvo-radius-item`, `--polvo-radius-sm`.

| Class                       | Meaning                                             |
| --------------------------- | --------------------------------------------------- |
| `.polvo-window-tabs`        | `role="tablist"`                                    |
| `.polvo-window-tab`         | one tab's box; `[data-selected]`, `[data-closable]` |
| `.polvo-window-tab__tab`    | the `role="tab"` button                             |
| `.polvo-window-tab__label`  | the label                                           |
| `.polvo-window-tab__detail` | the dim detail                                      |
| `.polvo-window-tab__mark`   | the state mark                                      |
| `.polvo-window-tab__count`  | the pane count chip                                 |
| `.polvo-window-tab__rename` | the rename input                                    |
| `.polvo-window-tab__close`  | the cross                                           |
