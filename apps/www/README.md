# @polvo/www

The Polvo landing page (Vite + React 19). Depends on `@polvo/ui` and serves on port `4400` in
development (`pnpm dev:stack` starts it alongside the app unless port 4400 is already taken).

## Layout

| File | What it does |
| --- | --- |
| `src/content.ts` | All landing-page copy in one place, so wording can be reviewed together |
| `src/cast.ts` | The bundled agent cast shown on the page (checked against `packages/bundles/content/agents` by `test/cast.test.ts`) |
| `src/App.tsx`, `src/shell.tsx`, `src/theme.tsx` | Page layout, chrome and light/dark theme toggle |
| `src/demos.tsx`, `src/diagrams.tsx`, `src/market.tsx`, `src/team-chart.tsx`, `src/team-model.ts`, `src/mocks.tsx`, `src/script.ts` | Interactive product previews and diagrams built on `@polvo/ui` |
| `src/www.css` | Page styles using `@polvo/ui` tokens only |

## Commands

```sh
pnpm --filter @polvo/www dev        # http://localhost:4400
pnpm --filter @polvo/www build
pnpm --filter @polvo/www typecheck
pnpm --filter @polvo/www lint
pnpm --filter @polvo/www test
```
