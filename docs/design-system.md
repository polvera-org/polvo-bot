# Design system: direction A

This page summarises the current app kit in `packages/ui`. See
[packages/ui/DESIGN-A.md](../packages/ui/DESIGN-A.md) and the
[theme tokens](../packages/ui/src/theme/README.md) for details.

The app and the landing page follow one design system. Its source is the
[landing design system](landing-design-system.html) (open it locally in a browser), with one
exception the app keeps on purpose: **no shadows**, not even the landing's soft frame shadow.
Where its token table and `tokens.css` differ (the neutral greys were re-toned for the app),
`tokens.css` is right. The values, old and new, are in
[the theme lane's token table](plans/ui-qol-pass-theme.tokens.md).

## The rules

- **Tokens only.** `packages/ui/src/theme/tokens.css` is the only file with raw colour values.
  Everything else reads `var(--polvo-*)`.
- **Neutral paper.** The page is `#f6f7f5` (dark `#101110`), objects and fields `#ffffff`
  (`#191b1a`), ink `#141615` (`#f4f5f3`). No tint in the paper or the greys.
- **Four colours, one job each.** Paper is the page. Ink is words and consent (Allow, Save, Confirm
  are solid ink). Sky is Polvo and the conversation, work in motion. Lime means something waits on
  you. Flame means it failed, or it cannot be undone.
- **Light by default.** Dark is the second theme, from the same tokens. Both must be correct,
  including every hover against its selected state. An owner who picks a theme by hand keeps it.
- **Flat.** No shadows: elevation is a 1px hairline, floating layers included. Every edge is 1px.
- **Type.** Inter for words and controls (16px / 1.55 body, 14px 600 buttons), Inter Tight 600 for
  titles (-0.035em at 24px and up), DM Mono for numbers and labels (labels 11px uppercase, 0.1em).
- **Shape.** Buttons and fields 9px, cards and menus 12px, dialogs and sheets 14px. Full rounding
  only for status pills, badges, chips and avatars. Controls 44px tall by default.
- **Focus and press.** A 2px ink outline 2px off the edge; solid buttons darken on hover and press
  and scale to 0.98; disabled is 45% opacity.
- **No nested cards.** If something can be printed on the page without a border or a card, it is.
  Lists are rows ruled by hairlines. A card is an object you can pick up, something floating (menu,
  dialog, sheet, toast), or the one thing waiting on a yes or no. Never a card inside a card. Every
  hard-delete confirm wears the flame edge; nothing else does.
- **The kit's own components.** Never a raw `<select>` or an unstyled control; scroll areas use the
  kit's scrollbar.
- **Phone width.** 360 px with no horizontal scroll.

## Icons: Phosphor

One set, `@phosphor-icons/react`, drawn through the kit's `Icon`. Import each glyph from its own file
(`@phosphor-icons/react/dist/csr/<Name>`), never from the package root. lucide is no longer used.

## Agents: the Polvo character engine

Every agent is drawn by one engine, `@polvo/character`; the kit wraps it and re-exports it.
`PolvoCharacter` is the character; `AgentAvatar` draws an agent from its saved avatar seed, so the
same seed gives the same face on every screen.

- Every agent is a seeded blob: a body grown from its seed, small nubs for tentacles, a face kept
  clear in the middle, sometimes a second colour or a rare quirk (blush, freckles, brows, a mole).
- The main agent wears Polvo's look by default (a sky blob, no accessory), whatever its name (Ori
  on a new install). Every other agent is one of eight crayons with one accessory. If you gave
  your main agent another look at setup, the app draws that.
- `state` shows what an agent is doing as a face, a pose and a glyph: `idle`, `thinking`, `working`,
  `needs-you`, `done`, `failed`, `sleeping`, `talking`. The state is also said in words next to it
  (`StatusPill`), so the drawing is never the only signal.
- Small avatars in lists stay still; larger ones breathe and blink. "Reduce motion" stops all of it
  and the state still shows.
- There is one style, `polvo`, and no choice of it in the editor. The engine keeps a style contract
  ([packages/character](../packages/character/README.md)); an agent saved with the removed
  `dither` style (_Portrait_) is drawn as the octopus.

The old wizard-octopus character (`Polvera`) is no longer used in the app. The kit still exports it
for older imports; new screens use `PolvoCharacter`, `PolvoIcon` and `PolvoWordmark`.

## No mascot on consent surfaces

Approval cards, delete dialogs, the Market's update sheet and other places where you say yes or no
are plain: no character, no expressions. You read the question, not the mascot. A plugin has no face
either: it is not an agent.
