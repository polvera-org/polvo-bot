# @polvo/ui theme: surfaces, radii, elevation

`tokens.css` is the only file with raw colours. Everything else reads `var(--polvo-*)`.
Contrast for every pair below is asserted in `test/contrast.test.ts` (run it with
`POLVO_CONTRAST_REPORT=1` to print every ratio).

The feel we are after is a friendly messenger: rounded, calm, easy on the eyes. Grouped
things separate by **tone**. Only things that **float** get a shadow.

## Surface ladder

Pick the step by what the surface _is_, not by how you want it to look. Never paint a
surface with a raw colour or with `--polvo-accent`.

| Step       | Token                                           | Light                 | Dark                 | Use for                                                                 |
| ---------- | ----------------------------------------------- | --------------------- | -------------------- | ----------------------------------------------------------------------- |
| page       | `--polvo-bg`                                    | cream `#f5ebd3`       | near-black `#121316` | the window behind everything, the chat thread                           |
| surface    | `--polvo-surface`, `--polvo-sidebar-bg`         | `#f5ebd3` / `#ebdfc2` | `#17191d`            | sidebars, the chat list, side panels                                    |
| surface 2  | `--polvo-surface-2`                             | `#ebdfc2`             | `#1c1f25`            | quiet second tone: segmented tracks, code, chips, agent bubbles in dark |
| raised     | `--polvo-raised` (`--polvo-field-bg`)           | `#fbf6ea`             | `#1b2232`            | menus, popovers, dialogs, sheets, toasts, input fields                  |
| selected   | `--polvo-accent-subtle` (`--polvo-selected-bg`) | `#d4d4cc`             | `#172e55`            | the selected chat row, a pressed chip, the focus glow                   |
| own bubble | `--polvo-bubble-own-bg`                         | `#d9e2ee`             | `#174587`            | what the owner wrote                                                    |
| accent     | `--polvo-accent`                                | cobalt `#0b4a9e`      | `#8fb5f4`            | primary buttons, links, focus ring, switches that are on                |

In dark the page is a neutral near-black and **blue arrives in layers**: each step up carries
more cobalt (night `#0b1c3d` tints raised and selected; cobalt `#0b4a9e` tints the own
bubble). A test keeps it that way: the page stays neutral, and each step is bluer than the
one below it.

Text on any step: `--polvo-text` for reading, `--polvo-text-muted` for secondary text that
still means something, `--polvo-text-subtle` only for placeholders and timestamps.

Dividers: `--polvo-border` (quiet, decorative). Inputs, checkboxes and switches use
`--polvo-border-strong`, which holds 3:1 on every step.

### Chat bubbles

| Token                                                | Light                                  | Dark                                      |
| ---------------------------------------------------- | -------------------------------------- | ----------------------------------------- |
| `--polvo-bubble-own-bg` / `-fg` / `-muted` / `-link` | `#d9e2ee` / night / `#3a455b` / cobalt | `#174587` / cream / `#ccd5e8` / `#d4e2ff` |
| `--polvo-bubble-agent-bg` / `-fg` / `-muted`         | `#fbf6ea` / night / `#3a455b`          | `#1c1f25` / cream / `#c4c0b6`             |

Use `-muted` for the time and meta line inside a bubble, and `-link` for links in the own
bubble (the accent does not read on cobalt). Radius: see below.

### Presence

An agent's state on its avatar. Colour alone never carries it: each state has a shape too.

| State               | Token                      | Shape                                                                             |
| ------------------- | -------------------------- | --------------------------------------------------------------------------------- |
| working             | `--polvo-presence-working` | solid dot with a soft halo; the halo pulses, and stays still under reduced motion |
| waiting (needs you) | `--polvo-presence-waiting` | thick ring                                                                        |
| idle                | `--polvo-presence-idle`    | thin hollow ring                                                                  |
| error               | `--polvo-presence-error`   | solid rounded square                                                              |

Draw a cut-out ring of `--polvo-presence-ring` (default: the page colour; set it to the
surface the avatar sits on) around the mark so it separates from the avatar. Every presence
colour holds 3:1 on bg, surface, surface 2, raised and the selected fill. Pair the mark with
words where there is room ("working", "needs you").

## Radius scale

| Token                                       | Value | Use for                                                                                     |
| ------------------------------------------- | ----- | ------------------------------------------------------------------------------------------- |
| `--polvo-radius-sm`                         | 6px   | small marks inside things: checkbox box, inline code, map controls' focus                   |
| `--polvo-radius-item`                       | 10px  | a row inside a floating list (menu item, select option), concentric with the list           |
| `--polvo-radius-control` (`-md`)            | 12px  | buttons, inputs, selects, list rows, code blocks                                            |
| `--polvo-radius-card` / `-floating` (`-lg`) | 16px  | cards, banners, popovers, menus, toasts                                                     |
| `--polvo-radius-sheet` (`-xl`)              | 20px  | dialogs, bottom sheets (top corners only), side panels                                      |
| `--polvo-radius-bubble`                     | 18px  | message bubbles                                                                             |
| `--polvo-radius-bubble-tail`                | 6px   | the one corner of a bubble nearest its sender (bottom right for own, bottom left for agent) |
| `--polvo-radius-pill` (`-full`)             | round | chips, badges, segmented controls, switches, icon buttons, avatars                          |

Read the role tokens (`-control`, `-card`, `-sheet`, `-pill`) in new CSS; the sizes are there
for the rare thing that has no role. A nested surface uses a smaller radius than its parent:
outer radius minus the padding between them.

## Elevation scale

| Token                 | Use for                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| `--polvo-elevation-0` | everything that sits on the page: cards, lists, panels, bubbles            |
| `--polvo-elevation-1` | a small resting lift: switch thumb, the checked segment, the chat composer |
| `--polvo-elevation-2` | floating: menus, popovers, select lists, date pickers, toasts              |
| `--polvo-elevation-3` | modal: dialogs, bottom sheets, the side panel when it overlays             |

Rules:

- Floating things get elevation and the raised tone, and **no border**.
- Grouped things (a list in a sidebar, settings sections) get **no shadow**: change the tone
  instead, one step up the ladder.
- In dark, shadows barely read on near-black, so elevation is carried mostly by the raised
  tone (bluer) plus a faint top highlight that is part of the elevation token.
- `--polvo-shadow-sm/md/lg/composer` are older names for elevation 1/2/3/1. Prefer the new
  names.

## Size and motion

- Controls: `--polvo-control-h-md` 40px (44px under 768px). `--polvo-control-h-sm` 34px is
  for dense toolbars only. Menu and select rows: `--polvo-item-h` 40px (44px on touch). List
  rows: `--polvo-row-h` 56px.
- Interactions: `--polvo-duration-fast` (120ms) or `--polvo-duration-base` (180ms).
  `--polvo-duration-slow` (260ms) is for sheets sliding in. All three are zero under
  `prefers-reduced-motion`, so a transition that reads them needs no extra media query.
- Hover and pressed are translucent overlays (`--polvo-hover-overlay`,
  `--polvo-active-overlay`) painted as `background-image`; selection is a
  `background-color`. Keep them on separate channels so a hovered row never looks selected.
