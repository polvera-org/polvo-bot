# @polvo/site-kit

The page template and the `polvo-site` CLI an agent runs in its checkout to build a static site from `@polvo/ui` blocks (architecture 13.1). The agent-facing instructions are in [AGENT_GUIDE.md](./AGENT_GUIDE.md), written to be bundled as the "build a page" skill.

```sh
polvo-site new [dir] --name my-page --title "My Page" [--lang en|pt-BR]
polvo-site blocks [Name]
polvo-site build [dir] [--out .polvo/out/site]
polvo-site package [--file .polvo/out/site.tar.gz]   # only for an HTTP upload
```

Exit codes: 0 ok, 1 failed (`error[<code>]: …` on stderr), 2 usage. Progress lines on stdout start with `::polvo-progress::`.

## How it builds offline

Nothing is installed in the checkout. vite, React, react-dom and `@polvo/ui` resolve from **the kit's own install**:

- `kitResolve` (a Vite plugin) resolves every bare import from a site file, and every `react*` import anywhere, with the kit's entry file as the importer. A site file importing anything else fails with `build_failed` naming the file.
- Two Vite builds, both `configFile: false`, `envDir` pointed at an empty folder under `.polvo/cache/site` (no `.env` is ever read), cache in the same folder:
  1. **SSR**: a virtual entry imports every page, bundles everything (`ssr.noExternal: true`), and is imported in-process to render each page with `react-dom/server` plus a 404 page.
  2. **Client** (`base: "./"`): the CSS, and a hydrate entry only when some page has `export const hydrate = true`.
- HTML is written with root paths, then `relativizeHtml` rewrites `href`/`src`/`srcset`/`poster`/`action`/`data` for the file's depth. The output works under any URL prefix: `/_v/<token>/<space>/<page>/`, `/_p/<token>/` or a domain root.
- `public/` is copied as is (`public/assets/` is reserved). Every local reference in the HTML and CSS is checked to exist (`output_invalid` otherwise).
- `leanImports` stubs on-demand heavy modules `@polvo/ui` may reference (mermaid, katex, leaflet and similar). `woff2Only` drops the woff fallbacks from the bundled CSS and the files.
- `.polvo/.gitignore` is `*`: output and cache stay out of git without touching the checkout's own `.gitignore`.

`package` writes a deterministic `.tar.gz` (sorted entries, fixed mtimes and modes) and prints `{ file, bytes, sha256, files }`.

## Using it from the harness

Put `packages/site-kit/bin` (or the installed package's `bin`) on the agent's `PATH`. The bin imports `dist/cli.js`, so build the package first. The kit must be installed with its dependencies wherever it lives; the checkout needs nothing.

polvo does this itself: a `polvo-site` wrapper first on every run's `PATH`. Under `POLVO_ISOLATION=sandcrab` a run cannot see the app's install, so the workspace image carries a self-contained copy of this package (`pnpm deploy`, in `deploy/workspace/Dockerfile`) that the API copies into the harness root at start. [docs/pages.md](../../docs/pages.md#where-polvo-site-comes-from) has both layouts. Whatever this package needs at run time must be in `files` or a production dependency, or the copy will not have it.

## Template

`template/` is copied by `new`: `polvo.site.json`, `theme.css` (token overrides, loaded after the blocks' CSS), `src/site.ts`, `src/pages/Home.tsx`, `public/favicon.svg`.

## Not ported from ref-a

The font picker and the sharp image pipeline. Images are used as given; `Image` never resizes.

## Tests

`pnpm test` scaffolds, builds (including a hydrating page and a refused import), and packages in a temp directory with no `node_modules` above it.
