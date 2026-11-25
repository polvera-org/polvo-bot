# Pages: build, preview, publish

Agents can build small static websites. Nothing goes live without your OK.

## The flow

1. **Build.** The agent runs `polvo-site build` in its checkout, which writes the site to
   `.polvo/out/site/`. The page template and the agent's guide are in
   [packages/site-kit](../packages/site-kit/README.md); the bundled "build a page" skill carries the
   guide.
2. **Deploy: a private preview.** `page_deploy { name, title?, dir? }` checks every file (size,
   type, paths, no secrets, no frames or inline handlers), stores the version read-only, and posts a
   **preview card** in the chat. You open the preview from the card. The agent gets back the page's
   name, title and version, never the preview link: that link works without signing in, so it is
   treated as a secret and no model ever sees it. Agents are told to point you to the card and never
   to type or invent a link. A preview lasts 7 days, and a newer one replaces it.
3. **Publish: with approval.** `page_publish { name, version? }` asks you every time. The approval
   names the exact version and its checksum; on yes, the server checks the files on disk still match
   and makes that version live in one step. The Publish button in the app goes through the same
   approval.

`page_list {}` lists the space's pages and their links. Unpublishing keeps every version, and an
older version can be restored by publishing it again.

## Delegated helpers keep their page tools

When your main agent hands a page to a helper (Pixel, by default), the helper keeps `page_deploy`,
`page_publish` and `page_list` even if the main agent has no page tools itself. The helper's preview
card is relayed into the main agent's chat, so you see it where you asked. Publishing still asks you.

## Where pages are served

On a developer machine pages are served on port 4430:

- Live: `http://localhost:4430/<space-slug>/<name>/`. It needs your session, so a published page is
  private to you. Nothing is put on the public internet.
- Preview: `http://localhost:4430/_p/<token>/`, from the card.

Whenever the pages address and the app's address have different origins (another host, or just
another port: the developer setup above, `http://localhost:4410` and `http://localhost:4430`,
counts), opening a live page without the session cookie sends the browser through the app
(`/api/pages/open/<space-slug>/<name>/…`), which checks your session and sends it back with a
12-hour link to that page. Signed out, the app shows its sign-in; open the page again after signing
in. A page that is not live there shows "This page is not published." The bounce is skipped only
when the session cookie does arrive (a listener on the app's host); on a host of its own
(`POLVO_PAGES_URL`, e.g. `https://pages.<app host>`) it never does.

Every page runs in a sandbox with an opaque origin: no cookies, no storage, no access to the app.

Detail: [packages/pages/README.md](../packages/pages/README.md).
