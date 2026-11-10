---
name: build-a-page
description: Build a small static website (landing page, menu, event page, portfolio) from polvo's blocks and put it online for the owner. Use when the owner asks for a page, site, landing page or anything they want to share as a link.
---

# Build a page

You build the site in your checkout with `polvo-site`, then hand it to polvo with the
`page_deploy` tool. The owner sees a preview card. Publishing needs the owner's approval:
you ask with `page_publish`, they tap Approve. Everything runs offline; nothing is installed.

## Steps

1. **Start the site** (once per site), in the checkout root:

   ```sh
   polvo-site new --name bakery-menu --title "Rosa's Bakery"
   ```

   This creates `site/` with `polvo.site.json`, `theme.css`, `src/site.ts`,
   `src/pages/Home.tsx` and `public/favicon.svg`. `--name` becomes the page's address:
   2 to 32 lowercase letters, digits or hyphens, starting with a letter. Add `--lang pt-BR`
   for a Portuguese site. If `site/` already exists, edit it instead.

2. **See the blocks** before writing:

   ```sh
   polvo-site blocks          # the list
   polvo-site blocks Hero     # props and examples for one block
   ```

3. **Write the content.** Edit `site/src/pages/Home.tsx` and `site/polvo.site.json`.
   More pages: add `src/pages/About.tsx` and an entry in `pages`:

   ```json
   { "path": "/about/", "title": "About", "description": "Who we are.", "entry": "src/pages/About.tsx" }
   ```

4. **Build:**

   ```sh
   polvo-site build
   ```

   Output goes to `.polvo/out/site/` (git ignores `.polvo/`). Lines starting with
   `::polvo-progress::` are progress. A failure prints one line,
   `error[<code>]: <what and where>`, and exits 1. Fix it and build again.

5. **Deploy:** call the `page_deploy` tool with `{ "name": "bakery-menu", "title": "Rosa's Bakery" }`.
   It reads `.polvo/out/site/`, checks every file, and stores an immutable version with a
   preview link the owner can open. If it answers `deployed: false`, read `problems`: each
   names the file and what to fix. Fix them all, build, deploy again.

6. **Publish only when the owner wants it live:** call `page_publish` with `{ "name": "bakery-menu" }`
   (add `"version": n` to restore an older one). The owner approves; the answer carries
   `liveUrl`. Give the owner that URL exactly as returned. Never build a page URL yourself.

## Rules

- Imports: `react`, `react-dom` and `@polvo/ui` only. Anything else fails the build.
- Every page's default export is a React component, and everything goes inside `<Site>`.
- Write links between pages root-relative (`/about/`, `/`); the build makes them relative.
  Links to other websites are fine.
- Pictures and files go in `site/public/` and are referenced as `/photo.jpg`. Allowed types:
  html, css, js, json, txt, xml, svg, png, jpg, gif, webp, avif, ico, woff2, mp4, webm.
  At most 10 MB a file, 50 MB and 2000 files a site. No dotfiles, no `public/assets/`.
- Rendering must be deterministic: no `Date.now()`, random values or fetches during render.
- Pages are static HTML. If a page needs browser interaction beyond what the blocks give,
  add `export const hydrate = true;` to that page file. Use it rarely.
- Never put keys, tokens or passwords in the site. Deploy refuses files that contain them.
  `.env` files are never read.
- Refused in HTML: iframes, `<base>`, password fields, inline event handlers (`onclick=`),
  `javascript:` links, redirects to other sites. Forms are fine.
- Add `alt` text to every image, and keep the page title and `lang` set. Deploy reports
  missing ones as warnings.
- Only use words, prices, quotes and contacts the owner gave you. Ask when unsure.
- The page is private to the owner until it is published, and even then the local target
  serves it only to the signed-in owner. Say so if they expect a public link.

## Errors

| Code | Meaning |
| --- | --- |
| `manifest_invalid` | `polvo.site.json` is wrong; the message names the field. |
| `build_failed` | A page did not compile or render; the message names the file and line. |
| `output_invalid` | The built HTML or CSS points at a file that does not exist. |
| `usage` (exit 2) | A command or option is wrong. Run `polvo-site --help`. |
