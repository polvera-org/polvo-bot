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

## Where `polvo-site` comes from

The agent finds `polvo-site` first on its `PATH`; nothing is installed in its checkout, and the
toolchain is read-only to it. Where the command lives depends on the isolation
(`harnessBuildPath` in `apps/api/src/compose/build-path.ts`):

- **`users`** (and `none`): a small wrapper at `<data dir>/tools/polvo-site/bin/polvo-site`, written
  at every start, runs the site-kit inside the app (`/opt/polvo/current` in the workspace image).
- **`sandcrab`**: a run's sandbox has the image's `base` stage only, without the app, and mounts
  only polvo's data folders and the harness root. So the image carries a self-contained copy of
  the kit, `/opt/polvo/site-kit/kit` (`pnpm deploy` output with `@polvo/ui`, `@polvo/character`,
  react and vite inside it), and at start the API copies it to
  `/opt/polvo-harness/polvo-site/<build id>/kit`, with the wrapper in
  `/opt/polvo-harness/polvo-site/<build id>/bin` (`apps/api/src/compose/site-kit-export.ts`). The
  harness root is mounted read-only into every sandbox at the same path. A build already there is
  kept; older builds are removed, and one that cannot be removed is left with a warning in the
  log. Then the API runs `polvo-site --help` in a sandbox as the first
  agent pool uid. If that fails (no export in the image, a missing file, a sandbox that cannot run
  it), the log has an error and `polvo verify` fails with a line that says why:
  `FAIL  polvo-site in a sandbox: agents cannot build pages. …`. The API still starts. The check
  runs only at start, and `polvo verify` shows the result of the last start: after a Sandcrab
  server that did not answer in time, restart polvo to check again. The
  development image (`--target base` with the source mounted) has no export, so under `sandcrab`
  there agents cannot build pages.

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
