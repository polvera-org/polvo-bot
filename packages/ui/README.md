# @polvo/ui

The Polvo design kit (direction A): UI components, static-page blocks, design tokens, and the
Polvo character components over the engine in [`@polvo/character`](../character/README.md), which
the kit re-exports. Used by `apps/web` and `apps/www`.

The design authority is [DESIGN-A.md](DESIGN-A.md); token semantics live in
[src/theme/README.md](src/theme/README.md); the short guide is
[docs/design-system.md](../../docs/design-system.md).

## Exports

| Import | What is in it |
| --- | --- |
| `@polvo/ui` | Components, page blocks, `PolvoCharacter`, `AgentAvatar`, `PolvoIcon`, `PolvoWordmark`, and the engine's exports from `@polvo/character` |
| `@polvo/ui/styles.css` | Combined token and component stylesheet (copied into `dist/` by `scripts/copy-css.mjs`) |

## Layout

| Folder | What lives there |
| --- | --- |
| `src/theme/` | `tokens.css` (the only file with raw colour values), base reset, fonts and `README.md` |
| `src/components/<Name>/` | App UI components: `<Name>.tsx`, `<Name>.css`, `index.ts` and `USAGE.md` (template: [USAGE.template.md](USAGE.template.md)) |
| `src/blocks/<Name>/` | Static-site blocks (`Hero`, `Section`, `CardGrid`, `FAQ`, `Footer` and others), each with its own `USAGE.md` |
| `src/internal/` | Shared private utilities |
| `test/` | Component tests, `contrast.test.ts` (WCAG contrast assertions across light and dark), `polvoTheme.test.ts` (the character tokens, and the moodboard prototype's palette) and `agent-presets.test.ts`. The engine's own tests are in `packages/character/test` |

## Reorderable lists

`Reorderable` (`src/components/Reorderable/`, built on `@dnd-kit/core` and `@dnd-kit/sortable`, a
dependency of this package only) makes a list draggable by pointer, by touch after a short press
and from the keyboard, with pinned ids that cannot move and a live-region announcement per move.
It can also report an item carried out of the list (`onDragMove`, `onDropOutside`).
See its [USAGE.md](src/components/Reorderable/USAGE.md).

## Split panes

`SplitView` (`src/components/SplitView/`) draws panes in a row or a column with draggable,
keyboard-movable borders; nest one in a child of another for a tree. See its
[USAGE.md](src/components/SplitView/USAGE.md).

## Rules

- **Tokens only:** Raw colour values belong in `src/theme/tokens.css` only. Every component reads
  `var(--polvo-*)` for colours, spacing, radii and motion durations.
- **Light and dark:** Every component must pass contrast and visual checks in both themes. Keep
  selection on `background-color` and hover/pressed overlays on `background-image` so `:hover`
  never overrides selected contrast.
- **Icons:** Phosphor only (`@phosphor-icons/react`), rendered via `Icon`, imported per glyph
  (`@phosphor-icons/react/dist/csr/<Name>`).
- **Adding a component:** Create `src/components/<Name>/` with the component, CSS, `index.ts` and
  `USAGE.md`, export it from `src/index.ts`, include its CSS in `src/styles.css`, and add a test
  in `test/`.

## Commands

```sh
pnpm --filter @polvo/ui build             # tsc + scripts/copy-css.mjs
pnpm --filter @polvo/ui typecheck
pnpm --filter @polvo/ui lint
pnpm --filter @polvo/ui test
pnpm --filter @polvo/ui preview:avatars   # interactive preview of PolvoCharacter / AgentAvatar
```
