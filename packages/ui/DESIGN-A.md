# Direction A in the kit

The landing page and the app share one look and one source: `src/theme/tokens.css`. It is the only file with raw colour values. Everything else reads `var(--polvo-*)`. Light is the default; dark is the same tokens under `data-theme="dark"` or `prefers-color-scheme`.

The look follows [docs/landing-design-system.html](../../docs/landing-design-system.html): neutral paper, Inter and Inter Tight, DM Mono labels, 9px controls, 12px objects, 1px edges. **One exception, on purpose: no shadows.** The landing gives its product frame (`.frame`) a soft drop shadow; the app does not adopt it. Elevation in the app is a hairline (`--polvo-elevation-*`), everywhere, floating layers included. Its token table predates the re-toned neutral greys (`border-strong`, `text-muted`, `text-subtle`, the `solid` steps, the overlays); where the two differ, `tokens.css` is right. The token values, old and new, are in [docs/plans/ui-qol-pass-theme.tokens.md](../../docs/plans/ui-qol-pass-theme.tokens.md).

## Colour: four colours, one job each

| Colour | Token | Job | Never |
| --- | --- | --- | --- |
| Paper `#f6f7f5` (dark `#101110`) | `--polvo-bg` | the page. `--polvo-surface` (`#ffffff` / `#191b1a`) lifts off it for objects and fields; `--polvo-surface-2` (`#e9ebe9` / `#252726`) sets things apart: your bubble, tracks, code | green or warm tints |
| Ink `#141615` (dark `#f4f5f3`) | `--polvo-text`, `--polvo-solid` + `--polvo-on-solid` | words, and **consent**: Allow, Save, Confirm are solid ink (`Button variant="primary"`) | |
| Sky `#48cae4` | `--polvo-sky` + `--polvo-on-sky`, `--polvo-sky-tint`, `--polvo-sky-text` | **Polvo and the conversation**, work in motion: Send, Ask, the selected row (`--polvo-selected-bg`), "working…" | consent |
| Lime `#d9ed92` | `--polvo-lime` + `--polvo-on-lime`, `--polvo-lime-line`, `--polvo-lime-tint`, `--polvo-lime-text` | **your turn**: something waits on the owner | decoration |
| Flame `#eb5e28` | `--polvo-flame` + `--polvo-on-flame`, `--polvo-danger`, `--polvo-danger-subtle` | **it failed**, or **this cannot be undone** | warnings, emphasis |

The paper is neutral: no hue in the page, the surfaces, the rules or the greys. Sky, lime and flame are the only colour on a screen, so each one means something. `--polvo-ink` (`#252422`) is the character ink and the words on a sky, lime or flame fill (`--polvo-on-sky`, `--polvo-on-lime`, `--polvo-on-flame`); it stays the same in both themes. In dark, `surface-2` is lighter than the page, not darker: it is the tone that sets a thing apart in both themes.

Rules that follow:

- Sky and lime are fills. They sit under ink (`--polvo-on-sky`, `--polvo-on-lime`) and never carry words on paper. For sky or lime words use `--polvo-sky-text` and `--polvo-lime-text`. A lime fill on paper gets a 1px rim: `box-shadow: 0 0 0 var(--polvo-control-border) var(--polvo-lime-line)` (a ring, not a shadow).
- Flame words are `--polvo-danger`; the flame fill is `--polvo-flame` under `--polvo-on-flame`.
- `--polvo-accent` is ink, not a brand colour. Links are `--polvo-sky-text`, underlined (`.polvo-link`).
- The old semantic names still work and map onto these: `warning` → lime text and tint, `success` → ink, `accent-subtle` → sky tint.
- Text: `--polvo-text` to read, `--polvo-text-muted` for secondary words, `--polvo-text-subtle` for times, labels and placeholders. Dividers `--polvo-border`; edges of controls `--polvo-border-strong`.
- Hover and pressed: a filled button changes fill (`--polvo-solid-hover`, `--polvo-sky-hover`, …), because an ink tint over ink does not show. Everything else lays `--polvo-hover-overlay` / `--polvo-active-overlay` as a `background-image` on top of its fill, so selected + hover still reads as selected. (The landing fills a hovered outline button with `surface-2` and a pressed one with `border`; the overlays over the page give the same tones, about `#e9eae8` and `#dddedc`, and also work over a selected fill.) Check each new `:hover` against its selected state in both themes.

## Type

Three faces, each with one job. Inter Tight sets a title, Inter carries the words and the controls, DM Mono lets a reader compare ids, prices, times and counts.

| Role | Tokens | Value |
| --- | --- | --- |
| Body | `--polvo-font-sans`, `--polvo-text-md`, `--polvo-leading-normal`, `--polvo-body-tracking` | Inter 400, 16px / 1.55, -0.015em |
| Title, 24px and up | `--polvo-font-heading`, `--polvo-heading-weight`, `--polvo-heading-tracking`, `--polvo-heading-leading` | Inter Tight 600, -0.035em, 1.08 |
| Title under 24px (row, card, section) | `--polvo-font-heading`, `--polvo-heading-weight`, `--polvo-heading-tracking-sm`, `--polvo-heading-leading-sm` | Inter Tight 600, -0.02em, 1.15 |
| Control (button, chip, tab) | `--polvo-text-control`, `--polvo-weight-semibold` | Inter 600, 14px |
| Field | `--polvo-text-md` | 16px, with 14px help text under it (`--polvo-text-sm`) |
| Label (group title, eyebrow, name of a fact) | `.polvo-label`: `--polvo-font-mono`, `--polvo-text-label`, `--polvo-tracking-label`, `--polvo-label-weight` | DM Mono 400, 11px, uppercase, 0.1em, `--polvo-text-subtle` |
| Data (money, time, ids, counts) | `--polvo-font-mono`, `.polvo-num` | DM Mono 400, 12 to 14px, normal tracking, tabular figures |

Nothing is 800 any more: `--polvo-weight-heavy` and `--polvo-display-weight` resolve to the heading weight, 600. Task titles in the app sit at 22 to 28px, work rows at 14 to 16px, mono metadata at 12 to 13px. Display sizes and staggered entrances are for introductions, not for the working screens.

## Shape

| Token | Value | For |
| --- | --- | --- |
| `--polvo-radius-button` | 9px | every button, IconButton, Fab, the segmented control's outer edge |
| `--polvo-radius-control` | 9px | fields (input, textarea, select, date and file pickers), list rows, code blocks |
| `--polvo-radius-card`, `-floating` | 12px | a card, the consent card, a banner; menus, popovers, select lists, toasts |
| `--polvo-radius-item` | 6px | a row inside a floating list (concentric with the 12px list and its 6px padding) |
| `--polvo-radius-sheet` | 14px | dialogs, sheets, side panels |
| `--polvo-radius-pill` | full | status pills, badges, chips, the switch, avatars: only things that are a state or a tag, never a button |
| `--polvo-radius-sm` | 6px | small marks inside things: the checkbox box, inline code, swatches |
| `--polvo-radius-bubble` | 12px | your chat bubble, with a 4px tail corner |
| `--polvo-control-border`, `--polvo-border-width` | 1px | every edge and hairline. Nothing is 1.5px |
| `--polvo-control-h-sm` / `-md` / `-lg` | 34 / 44 / 48px | control heights. 44px is the default and the touch target |

## Controls

- **Button**: 9px corners, a 1px `--polvo-border-strong` edge (filled variants keep a transparent edge of the same width), Inter 600 14px, 44px tall, 18px side padding, 8px between icon and label. One solid-ink action per decision; an outline button for the alternative; a ghost button for navigation.
- **Pointer**: `--polvo-solid-hover` on hover; `--polvo-solid-active` and `scale(var(--polvo-press-scale))` (0.98) on press. Other variants use the overlays.
- **Focus**: a 2px ink outline 2px off the edge: `outline: var(--polvo-focus-width) solid var(--polvo-focus-ring); outline-offset: var(--polvo-focus-offset)`. Every focusable thing, the same way.
- **Disabled**: the shape stays, at `--polvo-disabled-opacity` (45%), with no press transform.
- **Fields**: 16px text, 9px corners, 1px `--polvo-border-strong` edge on `--polvo-surface`, a persistent label above, help at 14px below. An invalid field takes a `--polvo-danger` edge and a specific correction in words; its value stays.
- **Shadows**: none. Not on buttons, not on menus, not on dialogs. A layer over the page is told apart by its hairline and its surface.

## No nested cards

If it can be printed directly on the page without a border or a card, it should be. Group with space, a mono label and hairlines.

- A list is rows ruled by hairlines (`RowGroup`, `ChatList`, `ListGroup`), not a box around rows.
- A number is printed on the page (`Stat`), an icon on its row (`NavRow`, `EntityChip`): no tile behind it.
- A side panel at full width is a column of the page behind one hairline.
- A confirm that cannot be undone (every hard delete) wears the flame edge: `Dialog tone="danger"` or `ConfirmDialog irreversible`. Nothing else does: archive, stop, take down and switch off can be taken back.
- A card has to earn its place: an object you can pick up (`Card`), something floating over the page (menu, dialog, sheet, toast), or the one thing waiting on a yes or a no: `<Card variant="consent">`, the ink edge. Never a card inside a card.

## Tabs: sections or open work

`Tabs` switches sections of one page: an underline, panels, arrows that select at once.
`WindowTabs` is the working set the owner opens and closes (the open chats in the top bar):
browser-style tabs on a sunken band, the selected one paper and joined to the content under it,
a state mark and a close cross on each, arrows that only move focus. Each tab is a route the app
navigates to; there are no panels.

## Icons: Phosphor

One set, `@phosphor-icons/react` (same exact version in the kit and the app). Import each glyph from its own file and draw it through `Icon`:

```tsx
import { Icon } from "@polvo/ui";
import { PaperPlaneRightIcon } from "@phosphor-icons/react/dist/csr/PaperPlaneRight";

<IconButton variant="sky" aria-label="Send" icon={<Icon icon={PaperPlaneRightIcon} />} />
```

Next to text, an icon is 16px in the regular (outline) weight, as on the landing; on its own (an icon button, the dock) it is 18px. It is in the text colour and decorative unless you pass `label`. (`Icon`'s default is still bold 18px until the kit changes it; pass `size` and `weight` meanwhile.) Use `weight="fill"` for the current item of a set (the dock) and `weight="regular"` at 40px and up. Do not import from the package root (it pulls every icon) and do not add `lucide-react` imports.

## Agents

`AgentAvatar` draws with the Polvo character engine. Props are unchanged; `state`, `look` and the auto `animated` are new. See `src/components/AgentAvatar/USAGE.md`.

- "Polvo" is two things. The product's mascot (loading, sign-in, an empty roster, a new space) is always Polvo's own look. The space's main agent is drawn from the seed the owner chose at setup wherever the screen means *your* main agent (in the app, `LeadAvatar`); Polvo's look is only its default.
- Every agent, Polvo too, is a seeded blob: a body grown from its seed, small nubs for tentacles, the face kept clear in the middle, sometimes two-toned or with a rare quirk. The main agent wears Polvo's look by default, whatever its name (Ori on a new install): a sky blob, no accessory (`look="polvo"`, or the seeds `otto-lead` and empty). Every other agent is one of eight crayons with one accessory. `POLVO_PRESETS` holds the bundled team's looks.
- `state`: `idle`, `thinking`, `working`, `needs-you`, `done`, `failed`, `sleeping`, `talking`. Each is a face, a pose and a glyph. At 28px and under there is no glyph; up to 44px only needs-you (lime), done and failed (flame) keep one.
- Avatars up to 44px are still by default, so a list does not move. Larger ones breathe and blink. "Reduce motion" stops all of it and the state still shows.
- One shared frame loop draws every moving character, and only what is on screen in a visible tab. A character that is only breathing is drawn at `POLVO_IDLE_FPS` (15), and after `POLVO_SLEEP_AFTER` (8s) of that it holds still and the loop sleeps; a new state, an emote, a glance, a pointer or a line wakes it at full rate. A working state moves every frame.
- Say the state in words next to the avatar as well, with `StatusPill`: the lime pill (1px rim at `--polvo-control-border`) for your turn, flame words with a cross for a failure, sky words for working, ink for done, muted for nothing to say. The same component on every screen; only the type (a mono label under a name) changes with the place. Under an avatar that already wears the state's glyph, pass `icon={null}`.

`Polvera` (the wizard octopus) is still exported for existing imports. New screens use `PolvoCharacter`, `PolvoIcon` and `PolvoWordmark`.

## Known limits

- The budget bar in Settings turns lime near the limit. That is lime's job stretched on purpose: the owner decides whether to raise the limit.
- Contrast is asserted in `test/contrast.test.ts`. Every ink is AA (4.5:1) on every paper tone, at rest and while a row is hovered or pressed. In light, muted and subtle sit close together (about 7.6 and 6.6:1 on the page, 5.5 and 4.75:1 on surface-2 while pressed): keep subtle for times, labels and placeholders, not for a second level of reading text.
- In dark, a modal's surface is barely lighter than the scrimmed page behind it (1.2:1); its `--polvo-border-strong` hairline (5.1:1) is what sets it off. Never drop the edge of a dialog or sheet in dark.
