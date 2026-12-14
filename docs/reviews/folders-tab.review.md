# Folders tab: UI and code review (F-16)

Scope: every Folders commit `6396d9bf..HEAD` (phone-nav P-* and docs skipped). Owner live test
F-14 passed ("really polished"). Method: read the diff against AGENTS.md and the plan; no product
code changed. Evidence run: `packages/ui` TreeView + CodeView tests pass (16/16); `apps/web`
folders-sidebar and shell-tabs-files pass. One red test in the working tree
(`folders-viewer.test.tsx` "phone: Up from a file lands on its folder", cannot find a `/docs/`
button) is in a file the phone-nav workers have uncommitted edits to, and the phone page now
renders the Drawer; re-check on the head commit after their merge (F-17 rerun), not a Folders
defect as committed.

## Verdict

**Pass with findings.** 0 blocking, 7 should, 9 nice. No raw colours (every `.css` reads `var()`),
no bare `<select>`/`<input>`/`<button>` in `routes/folders`, Phosphor only, no nested cards, scroll
regions use `polvo-scroll`, hover vs selected composes (fill + overlay, `TreeView.css:26-34`).
Nothing found that corrupts data or leaks a path. The should-items are drift risk, one stale-data
bug, and duplicated code that will bite on the next change.

Judgements on the items the owner named:

| Item | Call |
| --- | --- |
| Engine restates DTO types and size constants | Accept the dependency rule, reject the lack of a guard. S-1. |
| Hand-built lowlight lockfile entry | Sound. `pnpm install --frozen-lockfile --offline --lockfile-only` passes; `lowlight@3.3.0` and `hast-util-to-jsx-runtime@2.3.7` already existed as snapshots (rehype-highlight, react-markdown), the commit only added the two importer rows, versions pinned equal to `package.json`. `@types/hast` is declared. No action. |
| Tab min width 176 | Intended for file tabs but it is set on the shared wrapper, so it also changes chat tabs. S-5. |
| Cache headers `/raw` vs `/disk/raw` | The difference is right in principle (disk: `no-cache` + etag; copy: `max-age`), but `max-age=300` on the copy route is wrong for a URL that does not carry the sha. S-3. |

## Should fix

### S-1 Engine restates the shared contract with nothing that fails on drift
- `packages/engine/src/sessions/actions/folder-files.ts:14-46`, `folder-disk.ts:17-23` and
  `:28-70`, `packages/engine/src/runs/space-files.ts:23-58` and `:50-56`.
- Problem: three files copy DTO types, `FOLDER_LIST_MAX`, `FOLDER_TEXT_MAX_BYTES`,
  `FOLDER_IMAGE_MAX_BYTES`, the 4096 path cap and the space-files path rules (`pathAllowed`,
  handle regex, dot-name and `-` rules) from `@polvo/shared`. The API's response schemas only catch
  a missing or mistyped field at runtime, and only on a path a test hits; they silently strip an
  extra field, and nothing compares the constants or the path predicate. `limit` in a `too_large`
  answer is the engine's copy, while the viewer prints it as the truth. Two path predicates (engine
  `pathAllowed`, shared `isSpaceFilesPathAllowed`) that disagree is a confinement bug, not a typo.
- Fix: keep the engine free of `@polvo/shared`, add one guard test in `apps/api/test/` (it depends
  on both):
  1. type equality, both directions, for each DTO, e.g.
     `expectTypeOf<Awaited<ReturnType<Engine["sessions"]["folderTree"]>>>().toEqualTypeOf<z.infer<typeof folderTreeSchema>>()`
     (same for `folderFile`, `diskTree`, `diskFile`, `source`, `spaceFiles.roots|tree|file`); make
     sure `apps/api` `tsconfig` includes `test/` so `pnpm typecheck` runs it, or use
     `vitest --typecheck`.
  2. export the three size constants and `pathAllowed` from the engine and assert
     `expect(engine.FOLDER_TEXT_MAX_BYTES).toBe(shared.FOLDER_TEXT_MAX_BYTES)` etc., plus a table
     test (`""`, `.git/x`, `a//b`, `../x`, `a\\b`, NUL, 4097 chars, `-x`, handle forms) run through
     both predicates and compared.

### S-2 Refresh does nothing in "polvo's copy" mode and fails silently on disk
- `apps/web/src/api/folderDisk.ts:129-145` (`useRefreshFolder`), `FolderTree.tsx:357-364`,
  `FileScreen.tsx:137-143`.
- Problem: when `source.source !== "disk"` the mutation returns right after refetching the source:
  the copy listings (`workspaces,<id>,tree,<path>`, 30 s stale) are not invalidated and the server
  fetch only happens on a root `tree` call, so the band's Refresh reads nothing new until staleTime
  expires. On disk, `Promise.all` over every cached listing: one folder deleted since (404/409)
  rejects the whole mutation after some listings were already `setQueryData`, and nobody reads
  `mutation.error`: the owner sees a spinner stop and stale rows.
- Fix: in the copy branch `await qc.invalidateQueries({ queryKey: spaceKey(spaceId,"workspaces",id,"tree") })`
  and `"file"`; on disk use `Promise.allSettled` (drop a failed listing from the cache instead of
  failing the batch); surface `onError` with `toast({ title: "Couldn't refresh <folder>" })`.
  Add a test for the copy-mode refresh (none exists: `folder-disk-api.test.tsx` covers disk only).

### S-3 `/raw` is cached for five minutes under a URL that does not change
- `apps/api/src/modules/settings/folder-files.routes.ts:53`.
- Problem: `cache-control: private, max-age=300` with the etag keyed on the blob. The URL is
  `?path=` only, so after the base branch moves (or the owner presses Refresh) a changed picture is
  served from the browser cache for up to five minutes with no revalidation. `/disk/raw` already
  does it correctly.
- Fix: `private, no-cache` like `/disk/raw` (the etag keeps it a cheap 304), or put the commit sha
  in the URL (`&rev=<sha>`) and keep `max-age` with `immutable`. Also compare `if-none-match` as a
  list / `*` / weak etag (`folder-files.routes.ts:56`, `folder-disk.routes.ts:94`); today only an
  exact single value matches.

### S-4 Two icon tables that disagree about the same file
- `apps/web/src/layout/TabStrip.tsx:24-73` vs `apps/web/src/routes/folders/fileKind.ts:77-88`.
- Problem: `TabStrip` keeps its own `TEXT`/`IMAGE`/`CODE` sets and `fileIconOf(name)`. The tree and
  the screen header use `fileKind.fileIconOf(path)`. They give different icons for the same file:
  `.csv` is code in the tab, text in the tree; `.svg` is an image in the tab, code in the tree;
  `.adoc`, `.lua`, `.vue`, `.graphql` have no icon in the tree. The owner sees a tab icon change
  between sidebar and tab.
- Fix: delete the table in `TabStrip.tsx`, import `fileIconOf` from `routes/folders/fileKind`
  (it takes a path or a name); one table, one test (`folders-file-kind.test.ts`) covering the
  extensions both used.

### S-5 Tab `min-width: 176px` changes every tab, and the file rules are dead weight
- `apps/web/src/layout/topbar.css:71` and `:79-90`.
- Problem: F-16 asks "chat tabs unchanged". `.shell-tabs__item` is the wrapper of every tab, so
  chats go from 112 to 176: the strip scrolls after ~4 tabs at 1024 and the phone strip fits two.
  If that is the owner's wish it needs to be stated; at the moment it reads as a side effect of
  the file-tab fix. It is also a bare magic number. In addition `.shell-tab--file[data-closable]
  { min-width: 0 }` is redundant with `.shell-tabs__item > .polvo-window-tab { min-width: 0 }`
  (line 74-78), and the `flex-shrink` pair at `:82-87` has no test or note of what it fixes.
- Fix: keep 176 only if confirmed; name it once (`--shell-tab-min`), scope it to
  `.shell-tabs__item:has(> .shell-tab--file)` if chats must stay at 112; delete the redundant rule;
  record the decision in `layout/DESIGN.md` (F-18).

### S-6 `SpaceRootTree` re-implements the open-state machinery of `treeState`
- `apps/web/src/routes/folders/SpaceRootTree.tsx:19-52`, `:176-207`, vs `treeState.ts:1-100`.
- Problem: second copy of `OPEN_CAP`, `loadOpen`, `saveOpen`, `ancestorsOf`, the toggle and the
  reveal-on-arrival code, with its own storage key. Differences already crept in: it resets state
  in an effect on space change (one frame of the previous space's open set with the new `spaceId`,
  firing `useQueries` for paths that do not exist there), where `useTreeState` adjusts during
  render; it saves inside a `setState` updater (a side effect in a reducer, double-run in Strict
  Mode); it keeps `slice(0, OPEN_CAP)` while `saveOpen` in `treeState` keeps `slice(-OPEN_CAP)` (the
  newest). Also `loadOpen` defaults the root open, which `treeState` does not.
- Fix: give `useTreeState` a `storageKey` and `initial` option, use it in `SpaceRootTree`, delete
  the copy, and drop the `eslint-disable react-hooks/exhaustive-deps` at `:236-238`.

### S-7 Dead hooks, duplicated query configs and duplicated helpers
- Dead: `useFolderTree` (`api/folders.ts:34`), `useDiskTree` (`api/folderDisk.ts:63`),
  `useSpaceTree` (`api/spaceFiles.ts:41`) are used only by their own tests; `FolderTree.tsx:264-299`
  and `SpaceRootTree.tsx:217-224` rebuild the same `queryKey`/`staleTime`/`queryFn` by hand
  (`FolderTree.tsx:268` even comments that it must equal `useDiskTree`'s key). Two definitions of
  one cache key is how a refresh stops reaching a list. Also dead: `isMarkdownPath`
  (`fileKind.ts:75`, tests only), the scaffold comment "Frozen API: later steps import these"
  (`urls.ts:2`).
- Duplicated: `reasonOf` in `FolderTree.tsx:49` and `FileScreen.tsx:34`; `useFolderImage` and
  `useDiskImage` (`api/folders.ts:61-88`, `api/folderDisk.ts:84-111`) are the same 25 lines with a
  different URL; `describeFileTab`/`describeSpaceTab` (`layout/useTabThreads.ts:123-190`) differ in
  four fields.
- Fix: export `folderTreeQuery(spaceId, id, path)` / `diskTreeQuery(...)` / `spaceTreeQuery(...)`
  option builders from the api files and use them in both the hooks and `useQueries`; delete the
  hooks that stay unused or make `FolderTree` use them; move `reasonOf` to `api/client.ts`; one
  `useRawImage(url)` in `api/`; one `describeTab` with a `kind` switch.

## Nice to have

### N-1 `CodeView` re-encodes the whole text on every render
- `packages/ui/src/components/CodeView/CodeView.tsx:48-50`. `new TextEncoder().encode(text)`
  allocates a copy (up to 1 MB) each render, and `lines.join("\n")` plus the gutter `join` run each
  render too. Wrap `withinCaps` and the two strings in `useMemo([text, ...])`; use
  `text.length > max` as a cheap first test before encoding.

### N-2 Highlight runs synchronously on the main thread up to 200 KB / 5000 lines
- `CodeView.tsx:57-72`, `lazy.ts:13-18`. The grammar is lazy (good), but `lowlight.highlight` on a
  200 KB file blocks input for a visible moment. Lower the default `highlightMaxBytes` (60-100 KB)
  or defer with `requestIdleCallback`/a `startTransition`. Measure before changing.

### N-3 `dockerfile` is mapped but not in lowlight `common`
- `fileKind.ts:15-19` maps `Dockerfile` to `dockerfile`; `lowlight`'s `common` set has no
  `dockerfile` (checked), so the file shows a code icon and plain text. Register the grammar
  (`import dockerfile from "highlight.js/lib/languages/dockerfile"`) or drop the mapping. The mocked
  `CodeView.test.tsx` cannot see this: add one test with the real `loadHighlighter` for every id in
  `fileKind.BY_EXT`/`BY_NAME`.

### N-4 Copy in `CodeView` has no failure path
- `CodeView.tsx:76-82`. `navigator.clipboard?.writeText(...).then(...)` has no `.catch` (unhandled
  rejection when the page is not a secure context or permission is refused) and gives no feedback
  when `clipboard` is undefined. `FileScreen` already has `copyText` with a fallback
  (`components/CopyLine`); the kit cannot import it, so take an `onCopyError` prop or a small
  `internal/clipboard.ts`.

### N-5 Syntax colours for `CodeView` live in `Markdown.css`, now at lower specificity
- `packages/ui/src/components/Markdown/Markdown.css:240-290`. The hljs rules moved from
  `.polvo-md .hljs-*` (0,2,0) to `:where(.polvo-md, .polvo-code) .hljs-*` (0,1,0). Any
  `.polvo-md code`/`pre code` colour rule now wins over them. Verified only by the unchanged
  Markdown tests, which do not read computed colour. Look once in light and dark with a markdown
  code fence and a `CodeView`; and move the shared token rules to their own `Syntax.css` that both
  import, so `CodeView` does not depend on the Markdown stylesheet being loaded.

### N-6 `TreeView` a11y and perf polish
- `TreeView.tsx:117-172`. Rows are a flat list with `aria-level` but no `aria-setsize`/
  `aria-posinset`, so a screen reader says "level 2" without "3 of 40". Loading and "more not
  shown" rows are `treeitem`s that cannot be used; give them `role="none"` rows or announce through
  a polite live region. Disabled "Loading..." shows `cursor: not-allowed` (`TreeView.css:46-48`),
  which reads as an error. `min-height: 32px` (`TreeView.css:19`) is under the 44px touch target
  the phone gets; use a `@media (pointer: coarse)` rule.
- Perf: a 500-entry directory renders 500 non-memoised rows, and any expand rebuilds `items` and
  re-renders every row (new icon JSX each build, inline `ref` and handlers). Fine at the 500 cap
  the engine enforces; if a larger cap or deep trees come, memoise `TreeRow` by item identity and
  window the list. One `TreeView` per folder also means one tab stop per folder, which is a
  deliberate and acceptable choice; say so in `TreeView/USAGE.md`.

### N-7 Mock tree uses the mirror when git is absent and the tree rebuilds the folder list each render
- `FolderTree.tsx:344-366`: `lists` and `items` are rebuilt on every render and the `scrollIntoView`
  effect keys on `items.length`, so it also fires when a sibling folder expands and yanks the
  selected row back into view while the owner is scrolling. Key it on `selected` and the
  loaded-state of the selected row only.

### N-8 Tests: loose assertions in the viewer and git-mark suites
- `apps/web/test/folders-viewer.test.tsx` (about 25 lines), `folders-git-mark.test.tsx:63-84`.
  `expect(screen.getByText(...)).toBeTruthy()` is tautological: `getBy*`/`findBy*` already throw.
  `getAllByText(...).length > 0` (`folders-viewer.test.tsx:77,83,89`) and
  `entries.length > 0` (`folder-disk-api.test.tsx:161`) accept any count. `shell.test.tsx:115`
  changed `links[5]` to `links[links.length - 1]` (reasonable, but it no longer proves Settings is
  last; assert the name). `CodeView.test.tsx` mocks the highlighter entirely (see N-3), and
  `apps/api` folder suites `skipIf(!reachable)`: confirm CI sets `TEST_DATABASE_URL` or
  `POLVO_TEST_DB=sqlite` so they never skip green. Replace with `toBeInTheDocument()` and exact
  counts. No test was found skipped, deleted or loosened in the Folders-owned files themselves.

### N-9 Small items
- `FileScreen.tsx:68`: `aria-current="page"` is on the `<li>`, put it on the last crumb's element.
- `layout/useTabThreads.ts`: the shell now fetches workspaces and space roots on every route
  (including chats) for the tab labels; harmless, but both refetch on window focus. Give the roots
  a longer `staleTime` when no tab uses them.
- Markdown in the viewer turns a relative link (`./docs/x.md`) into plain text (the kit's
  `SAFE_LINK` rule). Safe; opening it as a Folders tab is a follow-up issue, not a fix.
- `viewer.css`/`git-mark.css` use `0.6875rem` literals for 11px text; there is no font-size token
  that small, so add `--polvo-text-2xs` in `tokens.css` rather than repeat the literal.

## Checklist against F-16 `done_when`

| Check | Result |
| --- | --- |
| Where code goes, `@polvo/ui` only, no raw controls | Pass. `TreeView`, `CodeView` in the kit with `USAGE.md`; `AddFolderSheet` extracted and reused. |
| Tokens only, light and dark | Pass by grep (no hex/rgb/hsl in any new CSS). Contrast of `git-mark` documented in its header; N-5 asks for one visual look at the syntax colours. |
| Phosphor only, no nested cards, voice | Pass. Voice is plain ("polvo's copy", "isn't here any more"). |
| Hover vs selected in tree and tabs | Pass: fill + overlay compose (`TreeView.css:26-34`). |
| Keyboard paths | Pass: roving tab stop, arrows, Home/End, Enter/Space, Left to parent (`TreeView.tsx:63-109`). Tested in `TreeView.test.tsx`. |
| Screen-reader names | Pass: git status and rollups are spoken (`statusWords`, `sr`), marks `aria-hidden`; gap in N-6 (set size). |
| Nav order for a saved order without folders | Pass: `places-order.test.tsx` "predates it". |
| Chat tabs unchanged | Fail in part: S-5 (min width). Tab media/mark code paths for chats are untouched. |
| Mock and API answer the same shapes | Pass by schema (`apps/web` mock fixtures parsed in the api tests); long-term guard is S-1. |
| Error states | Pass: gone folder, gone file, not_git, not_ready, failed read with retry, failed picture, stale copy banner. Gap: refresh errors (S-2). |
| Phone at 390 | Not re-checked here (phone-nav in flight); F-14 owner pass stands. |
