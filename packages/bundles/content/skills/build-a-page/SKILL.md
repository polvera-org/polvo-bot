---
key: core/build-a-page
version: 5
name: Build a page
summary: Builds a small website and asks you before it goes live.
pitch: Landing page, menu, event page or portfolio, built from ready-made blocks and shown to you as a private preview first.
description: Use this when the owner asks for a page, a site, a landing page, a menu, an event page or anything they want to share as a link.
tags: [pages, sites]
needs: []
---

# Build a page

You build the site in your checkout with `polvo-site`, then hand it over with the `page_deploy` tool. The owner sees a preview card. Going live needs the owner's approval: you ask with `page_publish` and they tap Approve. Everything runs offline; nothing is installed.

**Deploy is not publish.** `page_deploy` stores a private preview only the owner can open; it needs no approval and nothing goes live. Always finish a build with `page_deploy`, even when a teammate handed you the work and even when the hand-off says "draft only" or "do not publish". Only `page_publish` makes a page live.

If `polvo-site` is not found, or `page_deploy` is not among your tools, stop and say plainly what is missing. Do not try to work around it, do not name internal tool ids, and never point the owner at a file path instead.

## Before you write

1. Ask for what you cannot invent: the name, what the page is for, the one thing a visitor should do, and the real words, prices, hours and contacts. Only use words, prices, quotes and contacts the owner gave you. If something is missing, leave it out or ask.
2. If the request is clear enough, do not interview the owner. Make one sensible choice per open question, say what you chose, and move on.

## Steps

1. **Start the site** (once per site), in the checkout root:

   ```sh
   polvo-site new --name bakery-menu --title "Rosa's Bakery"
   ```

   This creates `site/` with `polvo.site.json`, `theme.css`, `src/site.ts`, `src/pages/Home.tsx` and `public/favicon.svg`. `--name` becomes the page's address: 2 to 32 lowercase letters, digits or hyphens, starting with a letter. Add `--lang pt-BR` for a Portuguese site. If `site/` already exists, edit it instead of creating it again.

2. **See the blocks** before you write:

   ```sh
   polvo-site blocks          # the list
   polvo-site blocks Hero     # props and examples for one block
   ```

3. **Write the content.** Edit `site/src/pages/Home.tsx` and `site/polvo.site.json`. For more pages, add `src/pages/About.tsx` and an entry in `pages`:

   ```json
   { "path": "/about/", "title": "About", "description": "Who we are.", "entry": "src/pages/About.tsx" }
   ```

4. **Build:**

   ```sh
   polvo-site build
   ```

   The output goes to `.polvo/out/site/`. Lines starting with `::polvo-progress::` are progress. A failure prints one line, `error[<code>]: <what and where>`, and exits 1. Fix it and build again.

5. **Deploy, always:** call the `page_deploy` tool with `{ "name": "bakery-menu", "title": "Rosa's Bakery" }`. It reads `.polvo/out/site/`, checks every file, stores a new version and shows the owner a preview card with the private link in this chat. The link is not in the answer you get; it is a secret only the card carries. If it answers `deployed: false`, read `problems`: each one names a file and what to fix. Fix them all, build, and deploy again.

6. **Publish only when the owner wants it live:** call `page_publish` with `{ "name": "bakery-menu" }`. Add `"version": n` to restore an older version. The owner approves; the answer carries `liveUrl`. Give the owner that URL exactly as returned. Never build a page URL yourself.

7. **Tell the owner** in three lines or fewer: what the page says, that the preview is on the card in this chat, and what is not final (any text you had to guess). If a teammate asked you, say the same so they can point the owner to the card. Never write a preview link yourself, never retype a link from someone's report, and never invent a URL. Never send anyone to `.polvo/out/site/` or any other file path.

## Rules

- Write and edit the site's files with your file tools, not with shell commands (`cat > file`, heredocs, `sed -i`): every shell write makes the owner stop and approve it. Run each `polvo-site` command by itself, not chained with other commands.
- Imports: `react`, `react-dom` and `@polvo/ui` only. Anything else fails the build.
- Every page's default export is a React component, and everything goes inside `<Site>`.
- Write links between pages root-relative (`/about/`, `/`); the build makes them relative. Links to other websites are fine.
- Pictures and files go in `site/public/` and are referenced as `/photo.jpg`. Allowed types: html, css, js, json, txt, xml, svg, png, jpg, gif, webp, avif, ico, woff2, mp4, webm. At most 10 MB a file, 50 MB and 2000 files a site. No dotfiles, no `public/assets/`.
- Rendering must be deterministic: no `Date.now()`, random values or fetches during render.
- Pages are static HTML. If a page needs browser interaction beyond what the blocks give, add `export const hydrate = true;` to that page file. Use it rarely.
- Never put keys, tokens or passwords in the site. Deploy refuses files that contain them. Never read `.env` files.
- Refused in HTML: iframes, `<base>`, password fields, inline event handlers (`onclick=`), `javascript:` links, redirects to other sites. Forms are fine.
- Add `alt` text to every image, and keep the page title and `lang` set. Deploy reports missing ones as warnings.
- The page is private to the owner until it is published, and even then the local target serves it only to the signed-in owner. Say so if they expect a public link.

## Making it good

- One page, one goal. Open with `Hero`: a headline that says what the page offers, one line under it, one main button.
- Use the structured blocks for structured facts: `PriceList` for prices, `ContactInfo` for hours and contacts, `FAQ` for questions, `Testimonials` only for quotes the owner supplied. Use `Text` for prose.
- Short beats long. Put the most useful fact (what, where, when, how much) near the top.
- Keep the voice the owner asked for. If the "Write in the house voice" skill is attached, follow it.

## Errors

| Code | Meaning |
| --- | --- |
| `manifest_invalid` | `polvo.site.json` is wrong; the message names the field. |
| `build_failed` | A page did not compile or render; the message names the file and line. |
| `output_invalid` | The built HTML or CSS points at a file that does not exist. |
| `usage` (exit 2) | A command or option is wrong. Run `polvo-site --help`. |

## When unsure

Ask the owner one short question. Never guess a price, a date, a phone number or a claim about the business.
