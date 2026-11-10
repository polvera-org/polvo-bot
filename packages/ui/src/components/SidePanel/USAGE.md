# SidePanel + SidePanelLayout

Record details next to a list ("lists, then details"). Wide screens (≥ 1200px): a sticky column that pushes the list, `--polvo-panel-w` wide (`--polvo-panel-w-compact` below 1360px, so the list keeps room). 768–1199px: overlays from the right with a shadow, no scrim. < 768px: full-screen sheet with a "← {backLabel}" button. All by CSS.

## Import

```tsx
import { SidePanel, SidePanelLayout } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### SidePanel (`<aside>`)

| Prop         | Type                        | Default   | Notes                                                           |
| ------------ | --------------------------- | --------- | --------------------------------------------------------------- |
| `open`       | `boolean`                   | required  | `false` renders nothing                                         |
| `onClose`    | `() => void`                | required  | close (×), mobile back, Escape                                  |
| `title`      | `ReactNode`                 | required  | `<h2>` (18/600); may contain a ghost `Input` for inline editing |
| `subtitle`   | `ReactNode`                 | -         | muted line: "Added by Polvo · Oct 25"                             |
| `icon`       | `ReactNode`                 | -         | before the title                                                |
| `actions`    | `ReactNode`                 | -         | header, before ×: a "⋯" `Menu`, a "Saved" note                  |
| `footer`     | `ReactNode`                 | -         | sticky bottom: comment input + Send                             |
| `backLabel`  | `string`                    | `"Back"`  | mobile back button text (the list name: "Tasks")                |
| `closeLabel` | `string`                    | `"Close"` | accessible name of ×                                            |
| `children`   | `ReactNode`                 | -         | scrollable body (`.polvo-scroll`)                                 |
| `...rest`    | native `<aside>` attributes | -         | `ref` forwarded; `aria-label` overrides the title as the name   |

### SidePanelLayout

| Prop       | Type                      | Default | Notes                                             |
| ---------- | ------------------------- | ------- | ------------------------------------------------- |
| `panel`    | `ReactNode`               | -       | the `SidePanel`, or `null`                        |
| `children` | `ReactNode`               | -       | the list column                                   |
| `...rest`  | native `<div>` attributes | -       | `[data-panel-open]` is set while a panel is given |

## Examples

```tsx
const [params, setParams] = useSearchParams();
const openId = params.get("task");

<SidePanelLayout
  panel={
    openId ? (
      <SidePanel
        open
        aria-label="Task details"
        title={<Input aria-label="Title" variant="ghost" value={title} onChange={…} />}
        subtitle="Added by Polvo · Oct 25"
        backLabel="Tasks"
        onClose={() => setParams({})}
        actions={
          <Menu trigger={(p) => <IconButton {...p} icon={<MoreHorizontal />} aria-label="More actions" />}>
            <MenuItem danger onSelect={() => setConfirming(true)}>Delete task…</MenuItem>
          </Menu>
        }
      >
        …property rows (ghost Select / DatePicker), notes, activity…
      </SidePanel>
    ) : null
  }
>
  <ListGroup>…</ListGroup>
</SidePanelLayout>
```

## Do / Don't

- Do: save on change/blur; put Delete only in the "⋯" menu with a `ConfirmDialog`.
- Do: use ghost `Select`/`DatePicker` in property rows; their popovers portal and stay in the viewport.
- Don't: put a Save button or a red button at rest in the panel.
- Shell note: hide the mobile bottom bar while a panel is open (the panel covers the screen).
- Shell note: the sticky panel is `100dvh − 2 × --polvo-space-4` tall at most and sticks `--polvo-space-4` inside the scroll container's padding. A shell whose scroll container has block padding should restyle `.polvo-side-panel` (`top`, `max-height`) at ≥ 1200px so the panel fits the viewport and never adds a page scrollbar.
- `__main` is a size container named `polvo-panel-main`: lay content out by the column, not the viewport, e.g. `@container polvo-panel-main (max-width: 720px) { … }`.

## Theming hooks

Tokens: `--polvo-panel-w`, `--polvo-panel-w-compact`, `--polvo-surface`, `--polvo-raised` (overlay), `--polvo-border`, `--polvo-radius-xl`, `--polvo-shadow-lg`, `--polvo-z-sticky`, `--polvo-z-overlay`, `--polvo-duration-slow`, `--polvo-ease-emphasized`, `--polvo-enter-distance`.

| Class                                              | Element                      |
| -------------------------------------------------- | ---------------------------- |
| `.polvo-panel-layout`, `__main`, `[data-panel-open]` | layout                       |
| `.polvo-side-panel`                                  | root `<aside>`               |
| `.polvo-side-panel__header/__icon/__title/__actions` | header parts                 |
| `.polvo-side-panel__close`, `.polvo-side-panel__back`  | close (≥ 768) / back (< 768) |
| `.polvo-side-panel__subtitle/__body/__footer`        | sections                     |

## Accessibility

- `<aside>` (complementary) named by the title or `aria-label`.
- On open, focus moves to the title (`tabIndex=-1`); on close, focus returns to the element that had it (the row) unless the user moved it elsewhere.
- Escape closes, but only for keys pressed in the panel's own DOM; Escape in an open Select, DatePicker or Menu closes that first.
- Not modal (the list stays usable); under 768px it covers the screen and the back button is the way out.
