# Theme lane: the token table (step T-0a)

The contract steps T-1 (palette), T-2 (type) and T-3 (shape) build from. Every value here is
final; a step that cannot meet a ratio below stops and reports it rather than picking its own
value. Source of the neutral values: `docs/landing-design-system.html` and the `.polvo-home` blocks
at the end of `packages/ui/src/theme/tokens.css`. Rules in words: `packages/ui/DESIGN-A.md`.

Ratios are WCAG 2 contrast, computed with the same formula as `packages/ui/test/contrast.test.ts`
(overlays composited over the surface first). Every row in "Colour" was checked against every pair
that test makes today, plus the pairs of `apps/www/test/tokens.test.ts`: no failure in either
theme. The ratio quoted is the tightest one.

## Colour

"Dark" means both dark blocks: `@media (prefers-color-scheme: dark) :root:not([data-theme="light"])`
and `:root[data-theme="dark"]`. They stay byte-identical. A dash means the token has no dark
override (it inherits light, or resolves through an alias).

### The neutral paper (values from the landing)

| Token               | Old light | New light | Old dark  | New dark  |
| ------------------- | --------- | --------- | --------- | --------- |
| `--polvo-paper`     | `#f1faee` | `#f6f7f5` | –         | –         |
| `--polvo-bg`        | `#f1faee` | `#f6f7f5` | `#252422` | `#101110` |
| `--polvo-surface`   | `#fbfef9` | `#ffffff` | `#302f2c` | `#191b1a` |
| `--polvo-surface-2` | `#e4efe0` | `#e9ebe9` | `#1b1a19` | `#252726` |
| `--polvo-raised`    | `#fbfef9` | `#ffffff` | `#302f2c` | `#191b1a` |
| `--polvo-border`    | `#cfdacb` | `#daddda` | `#44423e` | `#363937` |
| `--polvo-text`      | `#252422` | `#141615` | `#f1faee` | `#f4f5f3` |
| `--polvo-solid`     | `#252422` | `#141615` | `#f1faee` | `#f4f5f3` |
| `--polvo-on-solid`  | `#f1faee` | `#ffffff` | `#252422` | `#101110` |

Note the dark order changes: `surface-2` (`#252726`) is now **lighter** than `bg` (`#101110`) in
dark, where it used to be darker. In dark it is "set apart", not "sunken". See the test edits
below.

### Re-toned derived values

The old ones were tuned for the green-tinted paper and the warm ink page. Each new one is neutral
and meets the ratio in the last column (all pairs in `contrast.test.ts` hold; the tightest is
quoted).

| Token                         | Old light                 | New light                 | Old dark                  | New dark                        | Must meet                                                                                                                                                                                                |
| ----------------------------- | ------------------------- | ------------------------- | ------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--polvo-border-strong`       | `#7f8a7c`                 | `#7d817e`                 | `#7a7872`                 | `#7d817e`                       | 3:1 on bg, surface, surface-2, raised. Light 3.30 (on surface-2), dark 3.80 (on surface-2)                                                                                                               |
| `--polvo-solid-hover`         | `#3b3a37`                 | `#2e312f`                 | `#ffffff`                 | `#ffffff` (unchanged)           | on-solid on it 4.5:1. Light 13.15, dark 18.92                                                                                                                                                            |
| `--polvo-solid-active`        | `#111110`                 | `#050605`                 | `#dbe6d8`                 | `#d9dcda`                       | on-solid on it 4.5:1. Light 20.3, dark 13.7                                                                                                                                                              |
| `--polvo-text-muted`          | `#4f524c`                 | `#4c504e`                 | `#c9d1c6`                 | `#d0d4d1`                       | 4.5:1 on every surface and on `accent-subtle`, at rest and under hover and active overlays. Light 5.47 (surface-2 + active), dark 4.74 (sky-tint + active)                                               |
| `--polvo-text-subtle`         | `#5b5e58`                 | `#555957`                 | `#b0b6ae`                 | `#aeb2b0`                       | 4.5:1 on every surface, at rest and under both overlays. Light 4.75 (surface-2 + active), dark 5.05 (surface-2 + active)                                                                                 |
| `--polvo-danger`              | `#a83513`                 | `#a3320f`                 | `#ff9a76`                 | `#ff9a76` (unchanged)           | 4.5:1 on every surface under both overlays. Light 4.64 (surface-2 + active); `#a83513` fails there (4.41) on the new surface-2                                                                           |
| `--polvo-danger-contrast`     | `#f1faee`                 | `#ffffff`                 | `#252422`                 | `#101110`                       | 4.5:1 on danger. Light 6.95, dark 9.13                                                                                                                                                                   |
| `--polvo-diff-add-bg`         | `#caddcb`                 | `#cfdad2`                 | `#2d342c`                 | `#364038`                       | Recipe unchanged: diff-add at 14% over surface-2. Text 4.5:1 (light 12.65, dark 9.86); diff-add 3:1 (light 4.26, dark 6.44)                                                                              |
| `--polvo-diff-del-bg`         | `#f6e5da`                 | `#f7e5db`                 | `#412820`                 | `#432b23`                       | Recipe unchanged: danger-subtle at 80% over surface-2. Text 4.5:1 (light 14.87, dark 11.94); diff-del 3:1 (light 5.01, dark 6.32)                                                                        |
| `--polvo-hover-overlay`       | `rgb(37 36 34 / 0.06)`    | `rgb(20 22 21 / 0.06)`    | `rgb(241 250 238 / 0.06)` | `rgb(244 245 243 / 0.06)`       | Ink of the theme at the same alpha. Every text token holds 4.5:1 under it (above). Selected (`sky-tint`) stays more than 8 RGB units from any surface under it                                           |
| `--polvo-active-overlay`      | `rgb(37 36 34 / 0.11)`    | `rgb(20 22 21 / 0.11)`    | `rgb(241 250 238 / 0.11)` | `rgb(244 245 243 / 0.11)`       | Same as hover overlay                                                                                                                                                                                    |
| `--polvo-overlay-scrim`       | `rgb(37 36 34 / 0.5)`     | `rgb(20 22 21 / 0.5)`     | `rgb(0 0 0 / 0.6)`        | `rgb(0 0 0 / 0.6)` (unchanged)  | The modal stands off the scrimmed page at 3:1. Light: surface on scrimmed bg 3.64. Dark: the modal's border-strong edge on scrimmed bg 5.11 (the dark surface alone is 1.17, so the hairline carries it) |
| `--polvo-shadow-color`        | `rgb(37 36 34 / 0.08)`    | `rgb(20 22 21 / 0.08)`    | `rgb(0 0 0 / 0.32)`       | `rgb(0 0 0 / 0.32)` (unchanged) | No ratio: no elevation reads it. Alpha at most 0.5 (contrast test "keeps elevation soft and low")                                                                                                        |
| `--polvo-shadow-color-strong` | `rgb(37 36 34 / 0.14)`    | `rgb(20 22 21 / 0.14)`    | `rgb(0 0 0 / 0.48)`       | `rgb(0 0 0 / 0.48)` (unchanged) | Same as shadow-color                                                                                                                                                                                     |
| `--polvo-map-marker-shadow`   | `rgb(37 36 34 / 0.35)`    | `rgb(20 22 21 / 0.35)`    | `rgb(0 0 0 / 0.6)`        | `rgb(0 0 0 / 0.6)` (unchanged)  | Decorative, no ratio; the pin's ring (`surface`) carries the edge                                                                                                                                        |
| `--polvo-map-attribution-bg`  | `rgb(241 250 238 / 0.86)` | `rgb(246 247 245 / 0.86)` | `rgb(37 36 34 / 0.86)`    | `rgb(16 17 16 / 0.86)`          | Composited over a white tile and a `#808080` tile: attribution fg (text-muted) 4.5:1 (light 6.56, dark 8.55) and link (sky-text) 4.5:1 (light 4.65, dark 6.61)                                           |
| `--polvo-site-lightbox-bg`    | `rgb(37 36 34 / 0.95)`    | `rgb(20 22 21 / 0.95)`    | –                         | –                               | Theme-independent. Lightbox fg on it over white 4.5:1: 14.69                                                                                                                                             |
| `--polvo-site-lightbox-fg`    | `#f1faee`                 | `#f4f5f3`                 | –                         | –                               | Same pair                                                                                                                                                                                                |

### What does not change

- `--polvo-ink` `#252422`, `--polvo-sky` `#48cae4`, `--polvo-lime` `#d9ed92`, `--polvo-flame`
  `#eb5e28`: the four fills and their jobs.
- `--polvo-on-sky`, `--polvo-on-lime`, `--polvo-on-flame` stay `#252422` (ink on a fill).
- All sky, lime and flame steps (`-hover`, `-active`, `-tint`, `-text`, `-line`), in both themes.
- `--polvo-danger-subtle`, `--polvo-diff-add`, `--polvo-diff-del`, `--polvo-rule-strength`,
  `--polvo-map-tile-filter`, every `--polvo-char-*` (including `--polvo-char-ink`).
- Every alias (`accent`, `selected-bg`, `focus-ring`, `bubble-*`, `presence-*`, `syntax-*`, …):
  they follow their targets.

### Outside tokens.css (step T-1)

- `apps/web/index.html` lines 9-10: `theme-color` light `#f1faee` → `#f6f7f5`, dark `#252422` →
  `#101110`.
- `apps/web/public/manifest.webmanifest` lines 9-10 (`background_color`, `theme_color`) are
  `#f1faee` too. **That file is not in T-1's artifacts.** T-1 opens an issue for it, or the
  orchestrator adds it to T-1's artifacts. Set both to `#f6f7f5`.
- The `.polvo-home` blocks (`tokens.css` after the layer) are deleted; their values are the
  defaults now. `class="polvo-a polvo-home"` in `apps/www/index.html` loses `polvo-home`. Note:
  `apps/www/src/styles/home.css` selects on `.polvo-home` throughout; removing the class without
  re-scoping those selectors would strip the landing's styles. T-1 either keeps the class on the
  root for home.css (deleting only the token overrides) or the re-scoping happens in T-2/T-3,
  which own home.css. Recommended: keep `polvo-home` on `<html>` in T-1, delete only the colour
  blocks in tokens.css; T-2 and T-3 remove what home.css sets that is now the default.
- The landing's own hero `.frame` shadow (`apps/www/src/styles/hero.css:88`, `demo.css:17`) is
  the landing's exception and stays; the app does not adopt it.

### Test edits T-1 makes

- `packages/ui/test/contrast.test.ts`, "uses direction A's exact palette": light bg `#f6f7f5`,
  light text `#141615`, dark bg `#101110`, dark text `#f4f5f3`. Sky, lime, flame unchanged.
- Same file, "orders the paper tones the same way in both themes": light keeps
  `surface > bg > surface-2` by luminance. Dark becomes `surface-2 > surface > bg`. Rename the
  test to "orders the paper tones in each theme".
- Same file: add pairs for the re-toned values not already covered: `text` on `border` (the
  pressed ghost button) 4.5; `text-muted` and `sky-text` on `map-attribution-bg` composited over
  `#ffffff` and `#808080`, 4.5; `site-lightbox-fg` on `site-lightbox-bg` over `#ffffff`, 4.5;
  `surface` on `overlay-scrim` over `bg` (light) and `border-strong` on it (dark), 3. Everything
  else in the "re-toned" table is already a pair there.
- `packages/ui/test/polvoTheme.test.ts`: `PAPER` → `#f6f7f5`, `INK_PAGE` → `#101110`. The
  silhouettes still pass: the lowest is 1.91:1 on the new paper (minimum 1.8) and 7.40:1 on the new
  dark page (minimum 5).
- `apps/www/test/tokens.test.ts`: "uses the owner's palette" gets the four new paper and ink
  values; the "homepage light" and "homepage dark" rows go (their blocks are gone). Everything in
  `TURNED_IN_DARK` still differs between themes except `border-strong`, which is now `#7d817e` in
  both: remove `border-strong` from that list.

## Type (step T-2)

Fonts: `@fontsource-variable/inter` and `@fontsource-variable/inter-tight` (the versions
`apps/www/package.json` already pins: `^5.3.2` and `^5.3.1`) become dependencies of `@polvo/ui`,
imported once in `packages/ui/src/theme/base.css` in place of `@fontsource-variable/figtree/wght.css`.
`@fontsource/dm-mono` 400 and 500 stay. The family names those packages register are
`"Inter Variable"` and `"Inter Tight Variable"`.

| Token                                     | Old                                               | New                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--polvo-font-sans`                       | `"Figtree Variable", "Figtree", ui-sans-serif, …` | `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` |
| `--polvo-font-heading` (new)              | –                                                 | `"Inter Tight Variable", "Inter Tight", var(--polvo-font-sans)`                                                               |
| `--polvo-font-mono`                       | DM Mono stack                                     | unchanged                                                                                                                     |
| `--polvo-font-display`                    | `var(--polvo-font-sans)`                          | `var(--polvo-font-heading)`                                                                                                   |
| `--polvo-font-serif`, `--polvo-font-hand` | `var(--polvo-font-sans)`                          | unchanged                                                                                                                     |
| `--polvo-heading-weight` (new)            | –                                                 | `600`                                                                                                                         |
| `--polvo-heading-tracking` (new)          | –                                                 | `-0.035em` (titles 24px and up)                                                                                               |
| `--polvo-heading-tracking-sm` (new)       | –                                                 | `-0.02em` (titles under 24px: row, card and section titles)                                                                   |
| `--polvo-heading-leading` (new)           | –                                                 | `1.08` (titles 24px and up)                                                                                                   |
| `--polvo-heading-leading-sm` (new)        | –                                                 | `1.15` (titles under 24px)                                                                                                    |
| `--polvo-display-weight`                  | `800`                                             | `var(--polvo-heading-weight)`                                                                                                 |
| `--polvo-display-tracking`                | `-0.025em`                                        | `var(--polvo-heading-tracking)`                                                                                               |
| `--polvo-display-leading`                 | `1.1`                                             | `var(--polvo-heading-leading)`                                                                                                |
| `--polvo-display-stretch`                 | `100%`                                            | unchanged                                                                                                                     |
| `--polvo-weight-heavy`                    | `800`                                             | `var(--polvo-heading-weight)` (kept so old readers lose 800; new code reads `--polvo-heading-weight`)                         |
| `--polvo-body-tracking` (new)             | –                                                 | `-0.015em` (set on `:root` in base.css with the font)                                                                         |
| `--polvo-text-control`                    | `0.9375rem` (15px)                                | `0.875rem` (14px)                                                                                                             |
| `--polvo-text-label` (new)                | –                                                 | `0.6875rem` (11px)                                                                                                            |
| `--polvo-tracking-label`                  | `0.04em`                                          | `0.1em`                                                                                                                       |
| `--polvo-label-weight` (new)              | –                                                 | `400`                                                                                                                         |

Body stays 16px / `--polvo-leading-normal` 1.55. Field text 16px (`--polvo-text-md`). Help text
14px (`--polvo-text-sm`). Mono data (ids, prices, counts) 12 to 14px, normal tracking.

Roles in `base.css`:

- `.polvo-display` (unchanged selector) reads the display tokens, so it becomes Inter Tight 600,
  -0.035em, 1.08.
- `.polvo-label`: `font-family: var(--polvo-font-mono); font-size: var(--polvo-text-label);
font-weight: var(--polvo-label-weight); letter-spacing: var(--polvo-tracking-label);
text-transform: uppercase; color: var(--polvo-text-subtle)`.
- `:root` adds `letter-spacing: var(--polvo-body-tracking)`.

Site layer: `--polvo-site-font-heading` already reads `--polvo-font-display` and
`--polvo-site-heading-weight` reads `--polvo-display-weight`, so published sites follow with no
edit. Site sizes (`--polvo-site-*-size`) do not change.

## Shape (step T-3)

### Radius

The scale is re-pinned so every role lands on the landing's three corners (9px controls, 12px
objects, 14px major frames) and full stays for status chips and avatars.

| Token                        | Old                             | New                             | For                                                                                                      |
| ---------------------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `--polvo-radius-sm`          | `6px`                           | `6px` (unchanged)               | checkbox box, inline code, swatches, map controls, the checked segment                                   |
| `--polvo-radius-md`          | `12px`                          | `9px`                           | the control corner                                                                                       |
| `--polvo-radius-lg`          | `16px`                          | `12px`                          | the object corner                                                                                        |
| `--polvo-radius-xl`          | `20px`                          | `14px`                          | the major-frame corner                                                                                   |
| `--polvo-radius-full`        | `9999px`                        | unchanged                       |                                                                                                          |
| `--polvo-radius-button`      | `var(--polvo-radius-full)`      | `var(--polvo-radius-md)` (9px)  | every button, IconButton, Fab, SegmentedControl outer edge                                               |
| `--polvo-radius-control`     | `var(--polvo-radius-md)` (12px) | `var(--polvo-radius-md)` (9px)  | fields: input, textarea, select, date and file pickers; list rows; code blocks                           |
| `--polvo-radius-card`        | `var(--polvo-radius-lg)` (16px) | `var(--polvo-radius-lg)` (12px) | `Card`, the consent card, banners                                                                        |
| `--polvo-radius-floating`    | `var(--polvo-radius-lg)` (16px) | `var(--polvo-radius-lg)` (12px) | menus, popovers, select lists, toasts                                                                    |
| `--polvo-radius-item`        | `10px`                          | `6px`                           | a row inside a floating list (floating 12px minus the list's 6px padding)                                |
| `--polvo-radius-sheet`       | `24px`                          | `var(--polvo-radius-xl)` (14px) | dialogs, sheets, side panels                                                                             |
| `--polvo-radius-pill`        | `var(--polvo-radius-full)`      | unchanged                       | status pills, badges, count badges, filter, suggestion and entity chips, switch track and thumb, avatars |
| `--polvo-radius-bubble`      | `16px`                          | `12px`                          | your chat bubble                                                                                         |
| `--polvo-radius-bubble-tail` | `4px`                           | unchanged                       |                                                                                                          |

Through aliases: `--polvo-site-radius` (`radius-md`) becomes 9px, `--polvo-site-radius-lg`
(`radius-sheet`) 14px, `--polvo-site-radius-button` 9px.

### Border width

| Token                        | Old     | New                                                                        |
| ---------------------------- | ------- | -------------------------------------------------------------------------- |
| `--polvo-control-border`     | `1.5px` | `1px`                                                                      |
| `--polvo-border-width` (new) | –       | `1px`: every hairline and edge. Nothing in the app is 1.5px after the lane |

The lime rim (`box-shadow: 0 0 0 var(--polvo-control-border) var(--polvo-lime-line)`) becomes 1px
with it. It is a ring, not a shadow.

### Controls

| Token                            | Old    | New                                                                                                                             |
| -------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `--polvo-control-h-sm`           | `34px` | unchanged (the landing's header button)                                                                                         |
| `--polvo-control-h-md`           | `44px` | unchanged (default button, field, touch target)                                                                                 |
| `--polvo-control-h-lg`           | `48px` | unchanged (hero button)                                                                                                         |
| `--polvo-item-h`                 | `40px` | unchanged                                                                                                                       |
| `--polvo-control-pad-x` (new)    | –      | `18px` (default button side padding; sm `14px`, lg `22px` written as `--polvo-control-pad-x-sm` and `--polvo-control-pad-x-lg`) |
| `--polvo-press-scale` (new)      | –      | `0.98`                                                                                                                          |
| `--polvo-disabled-opacity` (new) | –      | `0.45`                                                                                                                          |
| `--polvo-focus-width` (new)      | –      | `2px`                                                                                                                           |
| `--polvo-focus-offset` (new)     | –      | `2px`                                                                                                                           |

Button at default size: `--polvo-radius-button` 9px, `--polvo-control-border` 1px solid
`--polvo-border-strong` (outline variant; primary and the sky and flame fills have a transparent
border of the same width so heights match), `--polvo-font-sans` `--polvo-weight-semibold` (600)
`--polvo-text-control` (14px), height `--polvo-control-h-md` (44px), padding `0 18px`, gap 8px.
Primary: `--polvo-solid` under `--polvo-on-solid`; hover `--polvo-solid-hover`; press
`--polvo-solid-active` and `scale(var(--polvo-press-scale))`. Outline and ghost hover and press
keep the overlays (`--polvo-hover-overlay`, `--polvo-active-overlay` as `background-image`), not
the landing's `surface-2` and `border` fills, so a selected toggle stays selected under the
pointer. Focus: `outline: var(--polvo-focus-width) solid var(--polvo-focus-ring);
outline-offset: var(--polvo-focus-offset)`. Disabled: `opacity: var(--polvo-disabled-opacity)`,
no transform. No shadow anywhere.

### Elevation

Unchanged: `--polvo-elevation-1` is `0 0 0 1px var(--polvo-border)`, `-2` and `-3` are
`0 0 0 1px var(--polvo-border-strong)`. The landing's `.frame` drop shadow is not adopted.

## Gaps no step owns yet

- `apps/web/public/manifest.webmanifest` colours (see "Outside tokens.css").
- `Icon`'s default (`packages/ui/src/components/Icon/Icon.tsx`: bold, 18px). The landing sets
  icons beside text at 16px regular; DESIGN-A.md now says so. Changing the default touches every
  icon in the app and is in no step's artifacts: the orchestrator assigns it (T-7 is the natural
  home) or files an issue.

## Not verified

- Ratios were computed in a script that mirrors `contrast.test.ts`; the test itself was not run
  against these values (T-1 runs it).
- Nothing was rendered. Whether `#7d817e` edges and the lighter dark `surface-2` look right is for
  the batch screenshots and the owner (T-11).
