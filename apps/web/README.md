# @polvo/web

The Polvo web app: React 19, Vite, React Router 7 and TanStack Query. It imports `@polvo/shared`
and `@polvo/ui`, and never imports a server package.

## Commands

```sh
pnpm --filter @polvo/web dev         # http://localhost:4410 against the in-browser mock (VITE_MOCK=1)
VITE_MOCK=0 pnpm --filter @polvo/web dev   # against a running API on :4420
pnpm --filter @polvo/web build       # production build (real API, mock tree-shaken out)
pnpm --filter @polvo/web typecheck
pnpm --filter @polvo/web lint
pnpm --filter @polvo/web test        # Vitest + jsdom + Testing Library
```

Use `pnpm dev:stack` from the repository root to run the web app alongside the containerised API
and Postgres ([docs/dev.md](../../docs/dev.md)).

## Layout

| Folder | What lives there |
| --- | --- |
| `src/api/` | The only layer that talks to the network: `client.ts` (`request()`), `sse.ts` (`subscribeRun()`), `transport.ts` (real vs mock switch), `hooks.ts` (`useSpaceQuery`, `useInvalidateSpace`) and one file per domain |
| `src/routes/<area>/` | One folder per feature area (`agents`, `auth`, `automations`, `call`, `chat`, `market`, `office`, `plugins`, `review`, `settings`, `skills`, `team`): screens, area-only components, hooks, CSS, an `index.tsx` exporting `<area>Routes`, and a `DESIGN.md` where present |
| `src/layout/` | The app shell, navigation strip/dock (`places.ts`, `MainDock.tsx`), the sidebar each place brings on tablet and desktop (`sidebars.tsx`; the agents when it brings none) and its drag-to-resize edge (`SidebarHandle.tsx`, limits and per-device width in `sidebarWidth.ts`), Settings destinations (`destinations.ts`), run slot meter (`SlotMeter.tsx`), the live voice call (`LiveCall.tsx`: the call above the routes, `useLiveCall()`), its call bar (`CallBar.tsx`) and what it tells the call's agent about the screen (`ScreenReport.tsx`, with `areaOf` in `places.ts`) |
| `src/components/` | Shared app components (`PageScaffold`, `QueryView`, `BackButton` and friends) |
| `src/lib/` | Shared helpers (viewport media queries, tab title, back navigation) |
| `src/state/` | Client-side UI state (active space, theme, the way to end the live call: `liveCall.ts`) |
| `src/mock/` | In-browser mock server and fixtures ([src/mock/README.md](src/mock/README.md)) |
| `src/router.tsx` | Central route table mounting every area's `<area>Routes` |
| `public/sw.js` | Service worker for Web Push notifications |
| `public/icon.svg`, `public/icon-maskable.svg`, `public/icons/` | The favicon and install icons: Polvo as the character engine draws it. Generated: after a change to Polvo's drawing or the character colours, run `node scripts/app-icons.mjs` (needs `rsvg-convert` from librsvg for the PNGs; it also writes `apps/www/public/favicon.svg`). `node scripts/app-icons.mjs --check` fails when the committed SVGs are stale |

## Rules for changes

- **API boundary:** Views (`src/routes`, `src/components`, `src/layout`) reach the server only
  through `src/api` and never import `src/mock` (enforced by ESLint). Use `useSpaceQuery` for
  space-scoped reads and `useInvalidateSpace` after mutations.
- **Screen frame:** Use `PageScaffold` (`src/components/PageScaffold.tsx`) for title, back link
  and primary action, and `QueryView` (`src/components/QueryView.tsx`) for loading, error and
  empty states.
- **Design kit only:** Use components from `@polvo/ui` and tokens (`var(--polvo-*)`) from
  `packages/ui/src/theme/tokens.css`. Never add raw `<select>`, unstyled inputs, raw colour values
  or nested cards. Import Phosphor icons per glyph (`@phosphor-icons/react/dist/csr/<Name>`). See
  [docs/design-system.md](../../docs/design-system.md) and
  [docs/coding-standards.md](../../docs/coding-standards.md#frontend-rules).
- **Keep the mock in step:** Any API shape or route change updates `packages/shared`,
  `src/api/<domain>.ts`, `src/mock/domains/<domain>.ts` (plus fixtures) and tests together.
- **Add a screen:** Follow [docs/patterns.md](../../docs/patterns.md#add-a-web-screen).

## Tests

Tests live in `test/` and run under Vitest with jsdom and Testing Library against the in-browser
mock (`test/helpers.tsx` provides `startMockServer`, `renderApp`, `mountApp` and `stubViewport`).
Do not add browser automation suites; check visual and interactive changes in light and dark mode
and at phone width (360 px) manually or with `agent-browser` (see [AGENTS.md](../../AGENTS.md)).

For the visual check, `pnpm web:screenshot [route ...]` from the repository root shoots each route
in light and dark at 1280x800 and 360x800 against the mock dev server, then stops the server and the
browser. It needs the workspace packages built first
(`pnpm turbo run build --concurrency=1 --filter=@polvo/web^...`) and `agent-browser` on `PATH`
(install it without root with `bash deploy/agent/install-browser.sh`). The PNGs land in
`apps/web/test/screenshots/` (gitignored), named `<route>-<theme>-<w>x<h>.png`;
`pnpm web:screenshot --help` lists the options.

The mock's automation fixtures (the editor catalog, the bundled automations and the validation
goldens) are generated from the real packages: after a change to a bundled automation or a step,
run `pnpm web:fixtures` from the repository root. `test/automation-fixtures.test.ts` fails until the
committed files match.
