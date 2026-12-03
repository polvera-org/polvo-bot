# Direction A in the kit

The landing page and the app share one look and one source: `src/theme/tokens.css`. It is the only file with raw colour values. Everything else reads `var(--polvo-*)`. Light is the default; dark is the same tokens under `data-theme="dark"` or `prefers-color-scheme`.

Flat. No shadows: `--polvo-elevation-*` are hairlines. Pills for buttons and chips. Figtree speaks (`--polvo-font-sans`), DM Mono counts and labels (`--polvo-font-mono`).

## Colour: four colours, one job each

| Colour | Token | Job | Never |
| --- | --- | --- | --- |
| Paper `#f1faee` | `--polvo-bg` | the page. `--polvo-surface` lifts off it, `--polvo-surface-2` sinks under it | |
| Ink `#252422` | `--polvo-text`, `--polvo-solid` + `--polvo-on-solid` | words, and **consent**: Allow, Save, Confirm are solid ink (`Button variant="primary"`) | |
| Sky `#48cae4` | `--polvo-sky` + `--polvo-on-sky`, `--polvo-sky-tint`, `--polvo-sky-text` | **Polvo and the conversation**, work in motion: Send, Ask, the selected row (`--polvo-selected-bg`), "working…" | consent |
| Lime `#d9ed92` | `--polvo-lime` + `--polvo-on-lime`, `--polvo-lime-line`, `--polvo-lime-tint`, `--polvo-lime-text` | **your turn**: something waits on the owner | decoration |
| Flame `#eb5e28` | `--polvo-flame` + `--polvo-on-flame`, `--polvo-danger`, `--polvo-danger-subtle` | **it failed**, or **this cannot be undone** | warnings, emphasis |

Rules that follow:

- Sky and lime are fills. They sit under ink (`--polvo-on-sky`, `--polvo-on-lime`) and never carry words on paper. For sky or lime words use `--polvo-sky-text` and `--polvo-lime-text`. A lime fill on paper gets a rim: `box-shadow: 0 0 0 1.5px var(--polvo-lime-line)`.
- Flame words are `--polvo-danger`; the flame fill is `--polvo-flame` under `--polvo-on-flame`.
- `--polvo-accent` is ink, not a brand colour. Links are `--polvo-sky-text`, underlined (`.polvo-link`).
- The old semantic names still work and map onto these: `warning` → lime text and tint, `success` → ink, `accent-subtle` → sky tint.
- Text: `--polvo-text` to read, `--polvo-text-muted` for secondary words, `--polvo-text-subtle` for times, labels and placeholders. Dividers `--polvo-border`; edges of controls `--polvo-border-strong`.
- Hover and pressed: a filled button changes fill (`--polvo-solid-hover`, `--polvo-sky-hover`, …), because an ink tint over ink does not show. Everything else lays `--polvo-hover-overlay` / `--polvo-active-overlay` as a `background-image` on top of its fill, so selected + hover still reads as selected. Check each new `:hover` against its selected state in both themes.

## Shape and type

| Token | Value | For |
| --- | --- | --- |
| `--polvo-radius-button`, `-pill` | full | buttons, chips, badges |
| `--polvo-radius-control` | 12px | fields |
| `--polvo-radius-card`, `-floating` | 16px | a card, a menu |
| `--polvo-radius-sheet` | 24px | dialogs, sheets |
| `--polvo-control-h-sm` / `-md` / `-lg` | 34 / 44 / 48px | control heights |
| `--polvo-control-border` | 1.5px | the edge of a button or chip |
| `--polvo-text-control` | 15px | button text |
| `--polvo-weight-heavy` | 800 | titles |
| `--polvo-tracking-label` | 0.04em | mono uppercase labels (`.polvo-label`) |

Titles are Figtree 800 with tight tracking. Small labels over a group are DM Mono, uppercase, subtle.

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

`Icon` is bold, 18px, in the text colour, and decorative unless you pass `label`. Use `weight="fill"` for the current item of a set (the dock) and `weight="regular"` at 40px and up. Do not import from the package root (it pulls every icon) and do not add `lucide-react` imports.

## Agents

`AgentAvatar` draws with the Polvo character engine. Props are unchanged; `state`, `look` and the auto `animated` are new. See `src/components/AgentAvatar/USAGE.md`.

- "Polvo" is two things. The product's mascot (loading, sign-in, an empty roster, a new space) is always Polvo's own look. The space's main agent is drawn from the seed the owner chose at setup wherever the screen means *your* main agent (in the app, `LeadAvatar`); Polvo's look is only its default.
- Every agent, Polvo too, is a seeded blob: a body grown from its seed, small nubs for tentacles, the face kept clear in the middle, sometimes two-toned or with a rare quirk. The main agent wears Polvo's look by default, whatever its name (Ori on a new install): a sky blob, no accessory (`look="polvo"`, or the seeds `otto-lead` and empty). Every other agent is one of eight crayons with one accessory. `POLVO_PRESETS` holds the bundled team's looks.
- `state`: `idle`, `thinking`, `working`, `needs-you`, `done`, `failed`, `sleeping`, `talking`. Each is a face, a pose and a glyph. At 28px and under there is no glyph; up to 44px only needs-you (lime), done and failed (flame) keep one.
- Avatars up to 44px are still by default, so a list does not move. Larger ones breathe and blink. "Reduce motion" stops all of it and the state still shows.
- One shared frame loop draws every moving character, and only what is on screen in a visible tab. A character that is only breathing is drawn at `POLVO_IDLE_FPS` (15), and after `POLVO_SLEEP_AFTER` (8s) of that it holds still and the loop sleeps; a new state, an emote, a glance, a pointer or a line wakes it at full rate. A working state moves every frame.
- Say the state in words next to the avatar as well, with `StatusPill`: the lime pill (rim at `--polvo-control-border`) for your turn, flame words with a cross for a failure, sky words for working, ink for done, muted for nothing to say. The same component on every screen; only the type (a mono label under a name) changes with the place. Under an avatar that already wears the state's glyph, pass `icon={null}`.

`Polvera` (the wizard octopus) is still exported for existing imports. New screens use `PolvoCharacter`, `PolvoIcon` and `PolvoWordmark`.

## Known limits

- The budget bar in Settings turns lime near the limit. That is lime's job stretched on purpose: the owner decides whether to raise the limit.
- Contrast is asserted in `test/contrast.test.ts`. Every ink is AA (4.5:1) on every paper tone, at rest and while a row is hovered or pressed. `text-muted`, `text-subtle` and light `danger` were darkened to hold that, so in light muted and subtle sit closer than before (about 7.5 and 6.3:1 on the page): keep subtle for times, labels and placeholders, not for a second level of reading text.
