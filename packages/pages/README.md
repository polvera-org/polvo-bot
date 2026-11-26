# @polvo/pages

Static pages an agent builds and the owner publishes (architecture 13). Validation, an immutable deploy store with an atomic live pointer, publish targets, previews, the page tools, the API routes and the sandboxed pages listener.

Imports `@polvo/kernel`, `@polvo/db`, `@polvo/base`, `zod`, node builtins and (types only, optional peer) `fastify`. Never the engine or `apps/*`.

| Import | What is in it |
| --- | --- |
| `@polvo/pages` | `createPagesService`, `pagesHost`, `pageTools`, `pagesRoutes`, `createPagesServer`, the store, repo, targets, validation |
| `@polvo/pages/testing` | `createMemoryPagesRepo`, `createMemorySpaceResolver`, `createTestPages` |

## Flow

1. The agent runs `polvo-site build` in its checkout → `.polvo/out/site/` (see `@polvo/site-kit`).
2. `page_deploy { name, title?, dir? }` (effect `write`): the host walks that folder with `lstat`, validates every file into `staging/`, then, under the page's lock, creates the page (draft) and a deployment row (next version) and renames the folder to `deploys/<id>` read-only. Returns the name, title and version to the agent, never the preview URL: that is a bearer secret, carried only by the `page` card it emits (the owner opens it there).
3. `page_publish { name, version? }` (effect `outward`): `confirm` describes the change and returns the binding `{ pageId, deploymentId, version, checksum }`; the approval stores it. `execute` acts on the approved binding only, re-hashes the deploy on disk and refuses a mismatch, then in one transaction sets the page live and swaps `current` → `deploys/<id>` (temp symlink + `rename`). Rollback is a publish of an older version ("Restore page version").
4. `page_list {}` (read): the space's pages with their server-built URLs.

Unpublish removes the pointer and keeps every deploy. Delete removes the page, its rows and files. At boot `reconcile(spaces)` makes the links match the database (the database wins).

## Validation (every deploy, folder or archive)

| Rule | Default |
| --- | --- |
| File size / total / files / entries | 10 MB / 50 MB / 2000 / 4000 |
| Depth / path bytes / all paths | 12 / 200 / 256 KB |
| Archive bytes / unpacked bytes | 51 MB / total + entries·1 KB + 1 MB (zip-bomb guard), 120 s overall, 15 s idle |
| Paths | relative only; no `..`, `.`, empty, absolute, backslash, NUL or control characters; no dotfiles except `.well-known`; `_polvo`, `_v`, `_p` reserved; case-folded duplicates refused |
| Entry types | regular files and folders. Symlinks, hardlinks (and `nlink > 1` on disk), devices, FIFOs refused. Folders walked with `O_NOFOLLOW` and inode checks; the folder's realpath is checked before and after |
| File types | by extension: html css js mjs json webmanifest txt xml svg png jpg jpeg gif webp avif ico woff woff2 mp4 webm. Binary types must match their magic bytes; text must be UTF-8; executables refused |
| HTML / SVG | no frames, `<base>`, password fields, card autocomplete, `on*` handlers, `javascript:`/`vbscript:` URLs, offsite meta refresh; SVG also no scripts or `foreignObject` |
| Secrets | PEM keys and common API key shapes; plus the space's own secrets through the kernel's `Redact` (non-JS text) |
| Accessibility | static checks reported as warnings only: `html-lang`, `document-title`, `meta-viewport`, `image-alt` |

A rejected deploy throws `DeployRejected` with up to 20 issues `{ path, reason, message }` and writes nothing. Archives are read by an in-process tar reader (ustar, GNU, PAX; gzip detected); no system `tar` runs, so macOS and Linux behave the same.

## Store layout

```
<root>/staging/<random>/                              validated, not yet committed
<root>/spaces/<spaceId hex>/<pageId>/deploys/<id>/    immutable, 0555 / 0444
<root>/spaces/<spaceId hex>/<pageId>/current -> deploys/<id>
```

Pruning is data only: `prunable(deployments, liveId, rules)` with `DEFAULT_PRUNE_RULES` (keep the latest 10, anything newer than 30 days, the live one and any with an active preview). Nothing deletes on its own.

## Targets

`PublishTarget { kind, available, liveUrl, previewUrl, activate, deactivate, remove }`. `createLocalTarget(store, { baseUrl })` is implemented: live `${baseUrl}/<space-slug>/<name>/`, preview `${baseUrl}/_p/<token>/`. `domain` and `external` are declared (`createUnavailableTarget`) and refuse.

## Pages listener (`createPagesServer`, 127.0.0.1:4430)

- Every response: `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups` (opaque origin: no cookies, no storage, no app access), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: private…`. File responses add `Access-Control-Allow-Origin: *`, because an opaque-origin document loads module scripts and fonts in CORS mode.
- `/<slug>/<name>/…`: resolves the live page, then needs `verifySession(req, spaceId)` (a session that is a member of the page's space), then 302 to `/_v/<exp>.<hmac>/<slug>/<name>/…`. A missing page and a foreign one answer the same: 404 with a session (`verifySession(req)`), 401 without. The token is bound to space and page and lasts 12 hours; a bad or expired one redirects to the entry URL (after one lookup past the short cache, so a page made again under the same name still opens).
- Sign-in hand-off: whenever `pagesUrl` and `appUrl` have different origins (a different port counts, so the default dev setup, app on 4410 and pages on 4430, hands off too), a live entry without a session is a 302 to `${appUrl origin}${APP_OPEN_PATH}/<slug>/<name>/…?…` (`/api/pages/open`) instead of the 401. The app checks its session there and redirects back to `liveTokenPath(secret, { spaceId, pageId, slug, name, rest, search })` under `pagesUrl`, minted with the same `secret`; a page that is not live (or in a space the caller is not a member of) is an HTML 404 from `messageHtml`, like the listener's. `verifySession` still runs first, so a listener on the app's host skips the bounce only when the session cookie arrives.
- `/_p/<token>/…`: a deployment's preview, no session; 410 once expired or replaced. Tokens are 80 hex (space id + random), stored hashed, 7 days by default.
- GET and HEAD only. Folders redirect to a trailing slash; missing files serve the deploy's own `404.html`. The raw request path is checked (dot segments, encoded slashes, NUL, backslash, dotfiles → 404) before any normalisation. `current` is read once per request, so a reader sees one whole version.

## API routes (`pagesRoutes`)

Mount under a prefix, e.g. `/api/pages`. `resolve(req)` returns `{ space, userId }` or throws with a `statusCode`.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/` | `{ pages }` |
| GET | `/:name` | `{ page, deployments }` |
| POST | `/:name/deployments` | tar or tar.gz body, `?title=`. `201` deploy result, `422 { error, issues }` |
| POST | `/:name/deployments/:version/preview` | `{ previewUrl, previewExpiresAt }` |
| POST | `/:name/publish` | `{ version?, approvalId? }`. `202 { status: "needs_approval", approvalId }`, then with the id `200 { status: "ok", liveUrl, version }` |
| POST | `/:name/unpublish` | `{ page }` |
| DELETE | `/:name` | `204` |

Errors are `{ error: { code, message } }`. Every URL comes from the server.

## Wiring (apps/api)

```ts
const store = createDeployStore(join(dataDir, "pages"));
const service = createPagesService({
  repo: createDbPagesRepo(),
  spaces: createDbSpaceResolver(),
  store,
  target: createLocalTarget(store, { baseUrl: "http://127.0.0.1:4430" }),
  log,
});
await service.init();
await service.reconcile(activeSpaces);
// kernel host contributions: pagesHost(service)  (registers the tools, finishes owner publishes on approval)
app.register(pagesRoutes, { prefix: "/api/pages", service, resolve, tools: () => services.get(Tools), approvalBinding });
const listener = createPagesServer({ service, verifySession, secret, appUrl, pagesUrl });
await listener.listen(4430, "127.0.0.1");
```

The owner's Publish button goes through the same tool pipeline as an agent: `requestOwnerPublish` raises the approval; `pagesHost` finishes it when the approval resolves, and the route can finish it explicitly after a restart.

## Tests

`pnpm test`. Database cases run on Postgres when `TEST_DATABASE_URL` is set (never the `polvo` database), or on SQLite with `POLVO_TEST_DB=sqlite`; otherwise they use the memory repo. The end-to-end test scaffolds, builds and packages with the real `polvo-site` bin in a temp dir, deploys with the tool, publishes through the fake approvals and fetches the page, CSS and a font from the listener on a random port.
