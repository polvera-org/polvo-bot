# @polvo/ui theme

`tokens.css` is the only file with raw colours. Everything else reads `var(--polvo-*)`. The look
is direction A, shared by the app and the landing page (the neutral paper, Inter and Inter Tight, DM Mono labels, 9px controls, 1px edges, no shadows): read `../../DESIGN-A.md` first (which
colour does which job, the no-nested-cards rule, icons, avatars). Contrast for every pair is
asserted in `test/contrast.test.ts` (run it with `POLVO_CONTRAST_REPORT=1` to print every ratio).

## Surface ladder

Pick the step by what the surface _is_. Never paint a surface with a raw colour.

| Step      | Token                                        | Light     | Dark      | Use for                                               |
| --------- | -------------------------------------------- | --------- | --------- | ----------------------------------------------------- |
| page      | `--polvo-bg`, `--polvo-sidebar-bg`           | `#f6f7f5` | `#101110` | the window, the chat thread, lists, the sidebar       |
| surface   | `--polvo-surface`, `-raised`, `-field-bg`    | `#ffffff` | `#191b1a` | what lifts off the page: fields, cards, menus, sheets |
| surface 2 | `--polvo-surface-2`                          | `#e9ebe9` | `#252726` | what sinks under it: tracks, code, your own bubble    |
| selected  | `--polvo-selected-bg` (`--polvo-sky-tint`)   | `#d6f1f3` | `#2b4a50` | the selected row, a pressed chip, the focus glow      |
| your turn | `--polvo-lime-tint`                          | `#e9f5c4` | `#3d4230` | a banner or row that waits on the owner               |
| failed    | `--polvo-danger-subtle`                      | `#fbe3d8` | `#4a2c22` | a banner that reports a failure                       |

Text on any step: `--polvo-text` to read, `--polvo-text-muted` for secondary words,
`--polvo-text-subtle` for times, labels and placeholders. Dividers: `--polvo-border`. Edges of
controls: `--polvo-border-strong`, which holds 3:1 on every step.

## Elevation

Flat. There are no shadows: every `--polvo-elevation-*` (and the older `--polvo-shadow-*` names)
is a 1px hairline ring. Floating things (menus, dialogs, sheets, toasts) take the surface tone
and that ring, and no border of their own. Things on the page take neither.

## Size and motion

- Controls: `--polvo-control-h-sm` 34px, `-md` 44px, `-lg` 48px. Menu and select rows:
  `--polvo-item-h` 40px (44px on touch). List rows: `--polvo-row-h`.
- Interactions: `--polvo-duration-fast` or `--polvo-duration-base`; `--polvo-duration-slow` is
  for sheets sliding in. All three are zero under `prefers-reduced-motion`, so a transition that
  reads them needs no extra media query.
- Hover and pressed are translucent overlays (`--polvo-hover-overlay`,
  `--polvo-active-overlay`) painted as `background-image`; selection is a `background-color`.
  Keep them on separate channels so a hovered row never looks selected. Filled buttons are the
  exception: their hover and pressed states are fills of their own.
