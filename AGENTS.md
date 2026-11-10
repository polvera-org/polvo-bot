# polvo-bot: agent brief

`polvo-bot` (placeholder name) is a chat app for directing a team of agents across companies. Nicolas defines and plans the work; agents execute it on existing harnesses (Claude Code, Cursor). The app never runs the agent loop itself. It will be offered through polvera and wears polvera's brand.

Read first: `docs/plans/polvo-bot.brief.md`, then `docs/plans/polvo-bot.flow.yaml`.

## Where the code comes from

| Source | Path | Role |
| --- | --- | --- |
| dex-assistant | `/Users/nicolas/workspace/code/dex/dex-assistant` | Shell: web app, UI kit, API, auth, spaces, agents, skills, sites |
| company-in-a-box | `/Users/nicolas/workspace/code/polvera-org/company-in-a-box` | Engine: `apps/agentd` (harness contract, worktrees, MCP proxy, scheduler, budget, redaction), pulse, research. Also the polvera brand: `brands/polvera/guidelines/brandbook.md`, `packages/engine` (character rig) |

Both are read-only references. Copy and adapt; never edit them from here. When copying from dex, rename `dex` to `polvo` (`@dex/*` → `@polvo/*`, `--dex-*` → `--polvo-*`, `.dex-*` → `.polvo-*`).

## Rules

- Work on a feature branch, never on `main`. Atomic commits. Never push.
- Nicolas reviews visual and interactive work himself in the browser. Do not run Playwright or any browser automation. Hand over the URL and say what has not been looked at. Never describe something as visually checked unless a person looked at it.
- Unit tests and builds that run without a browser are expected: `pnpm --filter <pkg> test`, `pnpm --filter <pkg> build`, `pnpm --filter <pkg> typecheck`.
- Never use a raw HTML control where `@polvo/ui` has a component (no bare `<select>`, unstyled inputs or default scrollbars). If a component is missing, add it to `@polvo/ui` and use it everywhere.
- `packages/ui/src/theme/tokens.css` is the only file with raw colour values. Everything else reads tokens through `var()`.
- Every UI works in light and dark. Check each `:hover` against its active or selected state for contrast.
- Secrets never enter model context, logs, fixtures or git. Do not read `.env` files.
- This machine has little free disk. No Docker builds here.

## Brand

The name is `polvera`, lowercase. Palette: cobalt `#0B4A9E`, cream `#F5EBD3`, night `#0B1C3D`, crayon `#D6402F` (rare), secondary paper `#EBDFC2`. Type: Archivo 900 condensed for headlines, Newsreader for reading, Fragment Mono for technical labels, Gochi Hand for a rare handwritten note.

The page is paper. Art sits on it directly: no pasted cards, decorative borders, drop shadows or white image backgrounds. Functional controls and diagram boundaries may carry meaning. Character art is flat, solid ink: no gradients, partial opacity, dots or ground shadows.

polvera is the teacher octopus with a crooked wizard hat and round glasses. The hat and glasses belong to polvera alone. Agents in the app are plain, minimal octopuses.

Voice: direct, curious, specific. No hype, no unsupported claims. Say what is uncertain.

The full brandbook is the authority: `/Users/nicolas/workspace/code/polvera-org/company-in-a-box/brands/polvera/guidelines/brandbook.md`. Applying it to an app is a proposal until Nicolas accepts it.

## Dev ports

| App | Port |
| --- | --- |
| `apps/www` (landing) | 4400 |
| `apps/web` (app) | 4410 |
| `apps/api` | 4420 |
