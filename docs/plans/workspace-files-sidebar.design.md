# Workspace view and the files right sidebar (v0.5.5) — Design

- **Context scope:** `polvo-bot`, `v0.5.5` (follow-up to epic #496, read against `origin/v0.5.5` at
  `c07014021` on 2026-12-18).
- **Decision:** Folders stops being a place on the left strip and moves to a resizable **Files
  right sidebar** on desktop (`>= 1100px`) and a **slidable right drawer** on phone and tablet
  (`< 1100px`). The **Chats** place is renamed **Workspace** (label only; internal id `"chats"`
  stays, zero DB migration). Agents stay on the left, files sit on the right, and either can be
  dragged into the stage's panes to build mosaics. The top bar's `+` menu drops its folder
  drill-down and ends with **"Or browse your files"**, the same action as the empty pane.
- **Supersedes (without editing them):** `docs/plans/multiplexing-blueprint.md` section 2.12 (`+`
  folder drill-down and `/tabs/<id>/files`) and 2.13 (phone Folders back/entry); `docs/plans/chat-shell.design.md`
  ("Chats" place label and left sidebar naming).

Design only: no product code, tests or config are in this change.

---

## 0. What the code is today (read, not assumed)

| Fact | Where |
| --- | --- |
| 3-column grid: `56px var(--shell-side-w, 304/320px) minmax(0, 1fr)`; `"strip roster bar"` / `"strip roster stage"` | `apps/web/src/layout/Shell.tsx`, `layout/layout.css` |
| Left sidebar switches by `placeOf(pathname)`: `folders` swaps out the agents for `FoldersSidebar`; `settings` shows `SettingsSidebar`; all others show `Roster`. `/tabs/<id>` currently maps to `null`; `/tabs/<id>/files` is special-cased to `"folders"` at `places.ts:111`. | `apps/web/src/layout/sidebars.tsx`, `layout/places.ts` |
| Left aside `aria-label` defaults to `"Chats"` in both `Shell.tsx:99` and `NavDrawer.tsx:176`; `JumpSheet.tsx:85` builds place search haystacks from `place.label` only (`Place` has no `keywords` field). | `apps/web/src/layout/Shell.tsx`, `layout/NavDrawer.tsx`, `layout/JumpSheet.tsx` |
| File tree body is `FoldersPane` (currently `{ menu?: ReactNode }`), rendering `SpaceRootTree` + one `FolderTree` per workspace, `AddFolderSheet`, refresh. `TreeView` renders `<div role="treeitem">` rows; `FolderTree.tsx:386,396` and `SpaceRootTree.tsx:259` call `navigate` directly. | `apps/web/src/routes/folders/FoldersSidebar.tsx`, `FolderTree.tsx`, `SpaceRootTree.tsx`, `packages/ui/src/components/TreeView/TreeView.tsx` |
| Resizable left sidebar: `SidebarHandle` (`clientX - aside.left`, right edge) + `sidebarWidth.ts` (`SIDEBAR_MIN = 264`, `SIDEBAR_MAX = 480`, `MAX_SHARE = 0.4`, key `polvo.sidebar.width`, try/catch read/write at `:67-87`). | `apps/web/src/layout/SidebarHandle.tsx`, `layout/sidebarWidth.ts` |
| Phone navigation drawer: history-backed `useNavDrawerControl` + left-edge swipe (`16..40 px`, distance `56 px`) + `@polvo/ui` `Drawer` (currently start-edge only, no `side` prop). | `apps/web/src/layout/NavDrawer.tsx`, `packages/ui/src/components/Drawer/Drawer.tsx` |
| Stage & panes: `ops.ts` (`openContent` supports `tab`/`right`/`below`/`here`, not `left`/`top`; `dropLeaf` moves an existing tab or pane); `dragState.ts` tracks one active `DragSource`; `guard.ts:74` defines `ask` (called at `usePanes.ts:212,294`; only panes of the tab on stage are mounted, so only they can be dirty); `TabStage` measures stage width via `ResizeObserver` (`useStageBox`) and sets `SplitView` `minPx={{ row: 200, col: 120 }}` (`TabStage.tsx:131`). | `apps/web/src/layout/panes/{ops.ts,dragState.ts,guard.ts,usePanes.ts,TabStage.tsx,PaneFrame.tsx,DropPreview.tsx}` |
| Empty pane's `"Or browse your files"` navigates to `/tabs/<tabId>/files` (hidden on phone). `PhoneHeader` (`PhoneStage.tsx:373`) renders only when `phone && tabs.length > 0 && contentOfPath(pathname) !== null`. | `apps/web/src/layout/panes/EmptyPane.tsx`, `layout/panes/address.ts`, `layout/panes/PhoneStage.tsx` |
| `+` menu (`NewChatMenu.tsx`, 286 lines) lists agents then an inline folder drill-down (`useFolderTree` + split buttons). | `apps/web/src/layout/NewChatMenu.tsx`, `layout/topbar.css` |
| Saved strip order: `NAV_SECTION_IDS = ["overview", "chats", "review", "automations", "folders", "github"]`; `GET /api/me/nav-prefs` (`me.routes.ts:20`) already filters stored rows against `new Set(NAV_SECTION_IDS)`; `orderPlaces` ignores unknown ids. Mock `navPrefs.ts` only writes validated `PUT`s and seeds no `"folders"` fixture. | `packages/shared/src/nav-prefs.ts`, `apps/api/src/modules/me/me.routes.ts`, `apps/web/src/mock/domains/navPrefs.ts` |
| Server SPA fallback serves `index.html` for dotted file paths under `/folders/` only. | `apps/api/src/static.ts` (`FILE_ROUTE_PREFIX`) |

---

## 1. Shapes considered and trade-offs

### 1.1 The Folders place, `/folders*` routes and `NAV_SECTION_IDS`

- **Shape A (Chosen): Remove `"folders"` from `PLACES`, `PLACE_SIDEBARS` and `NAV_SECTION_IDS`; fold file and empty-pane URLs into Workspace; redirect bare `/folders*` deep links.**
  - In `places.ts`: delete the `/tabs/<id>/files` special case at line 111, re-map `SEGMENTS.folders` from `"folders"` to `"chats"`, and **add** `SEGMENTS.tabs = "chats"` (new behaviour: `/tabs/<id>` previously mapped to `null`, so adding `tabs` keeps **Workspace** lit on the strip and keeps the desktop Files sidebar docked on empty panes).
  - Bare routes `/folders`, `/folders/:workspaceId` and `/folders/space` stay in `routes/folders/index.tsx` as `FoldersRedirect` (replacing `FoldersHome`): on mount it opens the Files sidebar/drawer, requests `revealWorkspaceId` if `:workspaceId` is present, and replaces the URL with `"/"`. If `:workspaceId` names a deleted workspace, `FoldersPane`'s reveal-by-key is intentionally a silent no-op (Files opens on `"/"`, matching existing `FoldersPane` behaviour; deep links to a specific file `/folders/:id/path` still hit `FilePane` and show `FolderGone`).
  - File pane URLs (`/folders/:workspaceId/*`, `/folders/space/*`, `/folders/chat/:threadId/changes/:folder/*`, `/folders/chat/:threadId/:attachmentId`) do **not** change, so `apps/api/src/static.ts` (`FILE_ROUTE_PREFIX = "/folders/"`) and every file deep link keep working untouched.
  - `NAV_SECTION_IDS` drops `"folders"`. **Zero database migration:** `me.routes.ts:20` already filters `p.sectionOrder` against `SECTIONS` on `GET /api/me/nav-prefs`, so existing user rows containing `"folders"` read cleanly without error and drop `"folders"` on the next `PUT` (`PUT` with `"folders"` returns `400 validation_error` via zod). `mock/domains/navPrefs.ts` needs no change (its rows only enter via validated `PUT` and no fixture seeds `"folders"`).
  - Fallbacks and phone Back targets change from `/folders*` to `"/"`:
    - `useStage.ts:261` (`useStage().close` when closing the last open tab, if it was a file or space file): `"/"` instead of `"/folders"`.
    - `PhoneStage.tsx:349` (`upOf` for phone group Back on a file/space pane): `"/"` instead of `"/folders"`.
    - `FileScreen.tsx`: `FolderFile` (`:145`, previously `back={phone ? \`/folders/${id}\` : "/folders"}`) **changes** phone Back from the workspace tree to `"/"` with `backOn="phone"` (matching `ThreadScreen`; wide screens show no Back arrow now that `SidebarRoot` is no longer `"/folders"`). `NotAFolderFile` (`:112,:116`) and `FolderGone` (`:217`) change `"/folders"` / `"Back to Folders"` to `"/"` / `"Back to Workspace"`. `FileGone` (`:255`, the `"Close tab"` button) keeps its `"Close tab"` label and changes `navigate("/folders")` to `navigate("/")`.
    - **Folder breadcrumb (`FileScreen.tsx:185`) keeps the open file on stage:** previously `FileBody` passed `{ label, to: \`/folders/${encodeURIComponent(id)}\` }` to `FileHeader` (`:67-70`), which navigated to `FoldersHome`. Routing that click through `FoldersRedirect` to `"/"` would unmount `TabStage` and lose the open file (and any open mosaic). Instead, extend `FileHeader`'s crumb item with `onClick?: () => void` (rendering `<button type="button" className="polvo-link file-head__crumb-btn">` in `FileScreen.tsx` + reset rule in `viewer.css`) and wire `FileBody`'s folder crumb (`:185`) to `onClick: () => filesPanel?.open({ revealWorkspaceId: id })` without navigating — opening the Files sidebar/drawer on that workspace while keeping the file open. (`FoldersRedirect` remains for bookmarks and Settings › Folders' `"Browse files"` link at `WorkspacesSettings.tsx:150`, which intentionally leave Settings for Workspace.)
    - `SpaceFileScreen.tsx`: `SpaceFile` (`:432,:508,:537`, previously `phone ? "/folders/space" : "/folders"`) **changes** phone Back and post-delete redirect to `"/"` with `backOn="phone"`; `backToFolders` (`:43-47`) and `NotASpaceFile` (`:52`) change to `"/"` / `"Back to Workspace"` (`backOn="phone"`).
    - `ChatFileScreen.tsx`: both invalid-URL fallbacks at `:33` (`PageScaffold back`) and `:39` (`Link to`) change from `"/folders"` / `"Back to Folders"` to `"/"` (`backOn="phone"`) / `"Back to Workspace"`. (Valid chat files already go back to `/chat/:threadId`.)
    - `SpaceRootTree.tsx:274` (`onDeleted` when the open file or its folder is deleted): `"/"` instead of `"/folders"`.
- **Shape B (Rejected): Keep `FoldersHome` at `/folders` as an unlinked screen, or keep `"folders"` in `NAV_SECTION_IDS`.**
  - Leaves a dead empty screen (`"Pick a file on the left"` in `FoldersHome.tsx:40`) on desktop, creates two competing ways to browse files on a phone (full screen vs right drawer), and keeps a phantom id in `NAV_SECTION_IDS` that `PUT` would still accept.

### 1.2 Where the Files sidebar shows, how it toggles, state ownership, and `/tabs/<id>/files`

- **Shape A (Chosen): Workspace place only (`placeOf(pathname) === "chats"`), toggled from `TopBar`, persisted per device in `localStorage`, default open on desktop.**
  - On desktop (`>= 1100px`) inside Workspace: docked right column in `.shell` (`.shell--files`), toggled by a `Files` icon button at the far right of `TopBar` (`aria-pressed={filesShown}`).
  - Outside Workspace (Home/Office, Review, Automations, GitHub, Settings): `.shell--files` is **not** set (so the grid drops back to 3 columns with no empty 280px track), preserving full width for PR diffs, automation graphs and Settings. Clicking `TopBar`'s `Files` button or `+` → `"Or browse your files"` from outside Workspace opens Files **and** navigates to Workspace (last-seen tab if any, else `"/"`) — one click from anywhere, matching the old left-strip reach.
  - State: `polvo.files.open` in `localStorage` (`"1"` | `"0"`, per device, using try/catch like `sidebarWidth.ts:67-87` and `state/theme.ts:4`). Default when unset: **open (`true`)** on desktop so the owner gets `[Agents | Stage | Files]` immediately (and mock-mode screenshots capture it with no localStorage seeding). Not stored in `tab_layouts` (a 27" monitor and a 13" laptop want independent sidebar state) and not in the URL query (avoids carrying `?files=1` across every link and Back step).
  - While `filesOpen` is `true` on desktop and the owner visits Review or Settings, `<aside className="shell__files" hidden={!inWorkspace}>` stays mounted with `hidden`, preserving expanded tree scroll without extra queries when closed (`filesOpen === false` unmounts `FoldersPane`). Because `.shell__files` sets `display: flex` (and there is no global `[hidden]` reset in CSS), `layout.css` MUST include `.shell__files[hidden] { display: none; }`.
  - `/tabs/<tabId>/files`: `EmptyPane`'s `"Or browse your files"` no longer navigates; it calls `focusPane(leafId)` and `filesPanel.open()`. `tabsUrl(tabId)` drops its `files` parameter. Legacy bookmarks to `/tabs/<tabId>/files` still match `STAGE_ROUTE.tabs = "tabs/:tabId/files?"` and `tabAddressOf`: `resolveArrival` returns `{ kind: "replace", to: tabsUrl(tab.id) }` (or focus pane's content URL / `"/"`), and `Shell`'s `Frame` opens Files when `tabAddressOf(pathname)?.files === true`.
- **Shape B (Rejected): Show the Files sidebar on every non-Settings place, or store open/closed on the server (`tab_layouts`).**
  - Crowds Review diffs, Automations canvas and Office with a 280px file tree; clicking any file leaves those places anyway. Server sync would fight across desktop and laptop screens. (Raised as **Q1** for the owner.)

### 1.3 Phone ("slidable right pane")

- **Shape A (Chosen): Mirrored right `FilesDrawer` built on `@polvo/ui` `Drawer` (`side="end"`).**
  - Extend `@polvo/ui` `Drawer` with `side?: "start" | "end"` (default `"start"`): right-anchored panel, `border-inline-start`, safe-area-inset-right, slide-in from right, swipe **rightward** (`dx > 0`, LTR) to close. Reuses focus trap, `inert`, Escape, scrim and portal with zero duplication.
  - History-backed `useFilesDrawerControl` (sibling of `NavDrawer.tsx`, state flag `filesDrawer`), so system/browser Back closes only the drawer. Mutually exclusive with `NavDrawer`.
  - **Four ways to open on a phone:**
    1. Right-edge swipe (`window.innerWidth - 40` to `window.innerWidth - 16`, clear of iOS Safari forward swipe and Android gesture inset; swipe left `> 56 px`, mostly horizontal; ignored if touch starts on `.pane__head`, `.phone-pairs` or `.phone-header__tabs` so pair-swiping never collides).
    2. `Files` icon button in `.roster__bar` on Workspace home (`/`).
    3. `Files` icon button at the end of `PhoneHeader` on any open tab (chat, file, change, or group — wherever `PhoneHeader` renders per `PhoneStage.tsx:373`).
    4. `"Or browse your files"` in `EmptyPane` (previously hidden on phone; now enabled, covering empty panes `/tabs/<id>` where `PhoneHeader` does not render).
  - **Closing on pick:** Because `TreeView` rows are `<div role="treeitem">` (not `<a>`), `FoldersPane` accepts `onOpenFile?: (url: string) => void` and `onClose?: () => void`, threading both into **`FolderTree` and `SpaceRootTree`**. Inside `FilesDrawer`, `onOpenFile` calls `go(url)` (`navigate(url, { replace: true })`), closing the drawer and opening the file as a pane (filling an active empty pane, or opening/focusing its tab via `resolveArrival`), and also handles `~settings:` (`FolderTree.tsx:386`). On tablet, the row `⋯` menu (`OpenItems`) calls `onClose?.()` after `choices.open(...)` so the drawer still closes even if the chosen file is already active on stage. Folder expand/collapse, Refresh and Add a folder keep the drawer open.
  - `NavDrawer` uses `PlaceStrip`, so `"folders"` leaves the left phone drawer too: left drawer = places + agents (or Settings), right drawer = files.
- **Shape B (Rejected): Full-screen `/folders` route on phone plus a swipe gesture to navigate there.**
  - Navigating away to `/folders` unmounts the active chat/group stage, breaks the "slidable right pane" model, and loses the live backdrop of the tab you were working in.

### 1.4 Resizable right sidebar, split capacity, and clamp order

- **Shape A (Chosen): Parameterize `SidebarHandle` and `sidebarWidth.ts` with `side: "left" | "right"`, enforce a shared `STAGE_MIN = 360` floor, and clamp right-yields-first on shrink.**
  - One `SidebarHandle` component with `side?: "left" | "right"`. On `side="right"`: handle sits on the **left** edge of `.shell__files` (`left: -5px`, coarse `left: -13px`), pointer width is `asideRect.right - e.clientX`, **`ArrowLeft` widens and `ArrowRight` narrows** (spatial splitter direction), `Home` = min, `End` = max, double-click/Enter resets.
  - Separate device keys: `polvo.sidebar.width` (left: min `264`, max `480`, default `320` desktop / `304` tablet) and `polvo.files.width` (right: min `220`, max `480`, default `280` desktop).
  - **Width budget and split capacity cost:**
    - `roomToSplit` (`geometry.ts:28,124`) requires each half of a horizontal split to be `>= SPLIT_MIN_W (240px)`; `SplitView` `minPx.row` is `200px` (`TabStage.tsx:131`), so `240px` is the binding limit for creating splits.
    - **With both sidebars open at defaults (`56 + 320 + 280 = 656px` chrome):**
      - At `1100px` (desktop floor): stage is `444px`. `56 + 264 + 220 + 360 = 900 <= 1100`, so `STAGE_MIN = 360` always holds. However, **between `1100px` and `1135px` no horizontal split is possible** (`stage < 480px`) until the owner narrows a sidebar or closes Files (vertical splits still work when height `>= 300px`).
      - **2 horizontal panes (`stage >= 480px`):** requires window `>= 1136px` (was `856px` without Files).
      - At `1280px`: stage is `624px` — fits **exactly one** horizontal split (two panes at `312px`, above `240px`), which **cannot** split horizontally again (`312 / 2 = 156 < 240`, though either pane can still split vertically).
      - **3 horizontal panes from an equal 50/50 split (`0.25 * stage >= 240` → `stage >= 960px`):** requires window `>= 1616px` (was `1336px` without Files).
    - Closing Files via `TopBar` immediately returns `280px` to the stage (`1280px` → `904px`, `1336px+` → 3 columns). This trade-off is surfaced directly in **Q2**.
  - **Shared budget invariant & clamp order on shrink:**
    - `STRIP_W (56) + leftShown + rightShown + STAGE_MIN (360) <= windowWidth` holds at every desktop width (`>= 1100px`, where `budget >= 684 >= 264 + 220 = 484`).
    - **Order when both are stored wide and the window shrinks:** **right (Files) yields to left (Agents) first** down to `FILES_MIN (220px)`; only once Files is at `220px` does left (Agents) yield down to `SIDEBAR_MIN (264px)`. Both clamp in render via `resolveSidebarWidths` without overwriting `localStorage`, so widening restores saved widths. When a default (unstored) right width is clamped below `280px` (e.g. `win = 1100`, `leftStored = 480` → `left = 440`, `right = 244`), `Shell` still writes `--shell-files-w: 244px` on the frame so CSS never overrides the clamp.
- **Shape B (Rejected): Duplicate `FilesSidebarHandle.tsx` + independent 40% cap per sidebar.**
  - Two 40% sidebars on a `1100px` window would leave only `164px` for the stage, and duplicates pointer-capture, unmount cleanup and keyboard logic.

### 1.5 Dragging from sidebars into panes

- **Shape A (Chosen): Reuse `Reorderable`'s `onDropOutside` for `Roster`, add lightweight pointer-drag props to `@polvo/ui` `TreeView` for files, and add `dropContent` to `panes/ops.ts`.**
  - **Left sidebar (`Roster.tsx`):** `Roster` already wraps agent rows in `<Reorderable axis="vertical">`. Passing `onDragMove` and `onDropOutside` (desktop only) lets an agent row be dragged right onto the stage while preserving vertical reorder inside the list, keyboard `Space`+arrows reorder, and right-click `ContextMenu`. `onLiftChange` composes `holdThreadsPoll(on)` with `if (!on) dragEnd()`. Dragging an agent row drags its active/last chat (`last?.id ?? main.id`, matching plain click) with `keep: true` (#799); for a `NewAgentRow` (no main chat yet), `useOpenAgentChat` is called **only on a valid drop**, never on drag start. Individual rows in `AgentChatsFold` can also be dragged using the same pointer-drag helper (`stopPropagation` on `mousedown` so the parent agent doesn't lift).
  - **Right sidebar (`FolderTree.tsx`, `SpaceRootTree.tsx`):** Files are sorted, never reordered. Add optional `draggable?: boolean` on `TreeItem` and `onDragMove` / `onDrop` on `TreeView` (`packages/ui/src/components/TreeView/TreeView.tsx`): mouse `button === 0` with `6 px` activation threshold (matching `ReorderMouseSensor`), ignoring `.polvo-tree__actions`, `button`, `a`, `input`; swallows the trailing click on release; cancels on `Escape`, `blur`, or unmount. Preserves `role="tree"` ARIA semantics, keyboard navigation (`Arrow*`, `Enter`, `Space`, `Shift+F10`), and every file's `⋯` / Delete menu.
  - **Drop rules (desktop only):**

| Dragged item | Drop target | Zone | Action | Drop preview |
| --- | --- | --- | --- | --- |
| Sidebar agent or file | Empty pane (`leaf.c === null`) | Any (whole pane) | Fill that pane (`dropContent` `"center"`) | Full pane: `"Open here"` |
| Sidebar agent or file | Filled pane in a group | Edge (`left`/`right`/`top`/`bottom`) | Split that pane on that edge (`insertBeside`, 8-pane + 240×150 guards) | That half |
| Sidebar agent or file | Filled pane in a group | Centre | Replace that pane's content (dirty-pane `ask` guard first) | Full pane: `"Replace"` |
| Sidebar agent or file | Filled plain tab (1 pane) | Edge (`left`/`right`/`top`/`bottom`) | Split into a 2-pane group on that edge | That half |
| Sidebar agent or file | Filled plain tab (1 pane) | Centre | No-op (enforced in `ops.dropContent` and `dragState.hoverFor`) | None |
| Sidebar agent or file | Stage with no panes (`/` Workspace home) | Anywhere in `#shell-stage` | Open as a new tab (`usePanes.dropContent` with `targetLeafId = null` → `open(content, "tab")`) | Full stage: `"Open in new tab"` |
| Sidebar agent or file | Outside stage / back inside sidebar | — | Cancel (Roster reorders if released inside Roster) | None |

  - `dropContent` in `panes/ops.ts` shares an internal helper (`placeInTab`) with `openContent`, reusing its `"here"` fill/replace, `away = closeLeaf`, `splitRefusal`, and `insertBeside` for all 4 edges via `dirOf(zone)` — zero duplicated refusal logic. Agents pass `{ keep: true }`; files pass `{ keep: false }` (matching their existing `⋯` / right-click menus).
- **Shape B (Rejected): Wrap every file row in single-item `<Reorderable>` (as `PaneHeader` does), or disallow centre drop on filled group panes.**
  - Mounting a `<DndContext>` + `<SortableContext>` per file row breaks `role="tree"` DOM nesting and allocates hundreds of dnd-kit contexts in large directories. Disallowing centre replace in a group forces close-then-re-split whenever swapping a file in a mosaic (offered as **Q3** if the owner prefers edge-only on filled panes).

### 1.6 The `+` menu (`NewChatMenu.tsx`)

- **Decision (directly requested):** Delete the folder drill-down (`Level`, `Drill`, `FileRow`, `FolderLevel`, `useFolderTree`, `useWorkspaces`, `useOpenChoices` imports, and `.new-menu__*` drill CSS in `topbar.css`). `NewChatMenu` lists talkable agents (active tab's agent first, as today), a `<MenuSeparator />`, and one `<MenuItem icon={<Icon icon={FolderIcon} />} onSelect={openFiles}>Or browse your files</MenuItem>`.
- Always shown even with zero git workspaces (because the Files sidebar always holds `SpaceRootTree` and `"Add a folder"`).
- On tablet/desktop, `openFiles` calls `filesPanel.openAndShow()` (opens the right sidebar/drawer, focuses it if already open, and switches to Workspace if triggered from another place). Phone has no `TopBar`; phone uses the Files button, right-edge swipe, or `EmptyPane`'s button.

### 1.7 Naming: `"Chats"` → `"Workspace"`

- **Shape A (Chosen): Rename user-facing labels to `"Workspace"`; keep `PlaceId` `"chats"` internal.**
  - Mirrors `"overview"` → `"Home"` already in `places.ts:37-39`. Zero DB migration, zero breaking API change, zero loss of saved strip orders.
  - Changes: `PLACES` (`id: "chats", label: "Workspace", keywords: "chats"`), `AREA_NAMES.home = "Workspace"`, `Home.tsx` `useTabTitle("Workspace")`, and `JumpSheet.tsx:85` builds each place's haystack as `` `${place.label} ${place.keywords ?? ""}`.toLowerCase() `` so typing `"chats"` still finds Workspace.
  - Sidebar landmarks: left aside `aria-label` in `Shell.tsx:99` and left drawer region `aria-label` in `NavDrawer.tsx:176` become `"Agents"` (when not Settings, matching `<ChatList aria-label="Agents">`), right aside `aria-label` is `"Files"`, right sidebar heading is `"Files"` (disambiguating it from Settings › Folders).
  - Keep `TabStrip` / `OpenChatsMenu` `aria-label="Open chats"` unchanged in this release to avoid gratuitous churn across ~20 existing tab tests.
- **Shape B (Rejected): Rename `PlaceId` `"chats"` → `"workspace"` across DB, shared schemas and API.**
  - Needs a landlord migration on both Postgres and SQLite (or permanent aliasing in `me.routes.ts`) for an internal id nobody sees.

### 1.8 Tablet (`768–1099px`)

- **Shape A (Chosen): Right `FilesDrawer` overlay (same as phone), toggled from `TopBar` / `+` / `EmptyPane` / right-edge swipe; no docked third column and no sidebar drag.**
  - At `768px`: `56` (strip) + `304` (left roster) leaves `408px` for the stage. A docked `220px` right column would crush the stage to `188px` and break tablet side-by-side pairs (`PairsStage data-side`).
  - Matches `useIsDesktop()` (`viewport.ts:42`), which already gates pane splitting and drag-to-split to `>= 1100px`. Shrinking from desktop to tablet hides the docked column without clobbering `polvo.files.open` in `localStorage`.
- **Shape B (Rejected): Docked right column on tablet, or auto-hiding the left roster when Files opens.**
  - Either crushes the stage or recreates the exact "one sidebar hides the other" friction the owner asked to fix.

---

## 2. Frozen contracts and boundaries

Names, files and signatures below are fixed for Steps 1–3.

### 2.1 `@polvo/ui` additions

| Component | File | Contract |
| --- | --- | --- |
| `Drawer` | `packages/ui/src/components/Drawer/{Drawer.tsx,Drawer.css,USAGE.md}` | Add `side?: "start" \| "end"` (default `"start"`). `.polvo-drawer__panel--end` anchors `inset-inline-end: 0`, `border-inline-start: 1px solid var(--polvo-border)`, `padding-inline-end: env(safe-area-inset-right)`, slides from `+100%` (RTL: `-100%`), and closes on a swipe toward the end edge (`dx > 0` in LTR, `dx < 0` in RTL; check `getComputedStyle(panel).direction === "rtl"`). |
| `TreeView` | `packages/ui/src/components/TreeView/{TreeView.tsx,TreeView.css,USAGE.md}` | Add `draggable?: boolean` on `TreeItem`, and `onDragMove?: (id: string, point: { x: number; y: number } \| null) => void` + `onDrop?: (id: string, point: { x: number; y: number }) => void` on `TreeViewProps`. Mouse `button === 0`, `6 px` activation threshold, ignores `.polvo-tree__actions, button, a, input`, adds `.polvo-tree__row--dragging`, swallows trailing click on that row (copy `useSwallowClick` from `Reorderable.tsx:165`), cancels on `Escape` / `blur` / unmount with `onDragMove(id, null)`. |

### 2.2 Shared & places contract (`@polvo/shared`, `apps/api`, `apps/web`)

- `packages/shared/src/nav-prefs.ts`:
  ```ts
  export const NAV_SECTION_IDS = ["overview", "chats", "review", "automations", "github"] as const;
  ```
- `apps/api/src/modules/me/me.routes.ts`: unchanged in logic (line 20 already filters `p.sectionOrder` by `new Set(NAV_SECTION_IDS)`); add a contract test in `apps/api/test/contract/nav-prefs.test.ts` seeding a stale `"folders"` row directly in the DB via `@polvo/db` (`putNavPrefs((await getSpace(m.spaceId))!.ownerUserId, m.spaceId, { sectionOrder: ["folders", "chats"] })`, since `PUT` now rejects `"folders"` with `400 validation_error`) and proving `GET` strips `"folders"` cleanly.
- `apps/web/src/layout/places.ts`: add `keywords?: string` to `Place` (mirroring `Destination.keywords` in `destinations.ts:45`), set `keywords: "chats"` on `{ id: "chats", label: "Workspace", ... }`, drop `"folders"` from `PlaceId` / `PLACES`, re-map `SEGMENTS.folders = "chats"`, add `SEGMENTS.tabs = "chats"`, delete line 111's `/tabs/<id>/files` branch, set `AREA_NAMES.home = "Workspace"`.
- `apps/web/src/layout/JumpSheet.tsx:85`: `haystack: \`${place.label} ${place.keywords ?? ""}\`.toLowerCase()`.

### 2.3 Sidebar widths & handle (`apps/web/src/layout/`)

- `apps/web/src/layout/sidebarWidth.ts`:
  ```ts
  export const STRIP_W = 56;
  export const STAGE_MIN = 360;
  export const FILES_MIN = 220;
  export const FILES_MAX = 480;
  export const FILES_DEFAULT = 280;
  export const FILES_WIDTH_KEY = "polvo.files.width";

  export interface SidebarSpec {
    key: string;
    min: number;
    max: number;
    defaultDesktop: number;
    defaultTablet: number;
  }
  export const LEFT_SIDEBAR: SidebarSpec = {
    key: SIDEBAR_WIDTH_KEY, min: SIDEBAR_MIN, max: SIDEBAR_MAX, defaultDesktop: 320, defaultTablet: 304,
  };
  export const RIGHT_FILES_SIDEBAR: SidebarSpec = {
    key: FILES_WIDTH_KEY, min: FILES_MIN, max: FILES_MAX, defaultDesktop: FILES_DEFAULT, defaultTablet: FILES_DEFAULT,
  };

  export function defaultWidth(
    viewport: Exclude<Viewport, "phone">,
    spec: SidebarSpec = LEFT_SIDEBAR,
  ): number;
  export function maxWidthFor(
    windowWidth: number,
    spec: SidebarSpec = LEFT_SIDEBAR,
    otherWidth = 0,
  ): number;
  export function clampWidth(
    width: number,
    windowWidth: number,
    spec: SidebarSpec = LEFT_SIDEBAR,
    otherWidth = 0,
  ): number;
  export function widthAfterKey(
    width: number,
    key: string,
    shift: boolean,
    windowWidth: number,
    opts?: { spec?: SidebarSpec; otherWidth?: number; side?: "left" | "right" },
  ): number | null;
  /** Reads `spec.key` from localStorage and clamps to `[spec.min, spec.max]` (try/catch). */
  export function readStoredWidth(spec: SidebarSpec = LEFT_SIDEBAR): number | null;
  /** Writes or removes `spec.key` in localStorage (try/catch). */
  export function storeWidth(width: number | null, spec: SidebarSpec = LEFT_SIDEBAR): void;

  /** Deterministic dual-sidebar resolution: right yields to left first, then left yields. */
  export function resolveSidebarWidths(
    windowWidth: number,
    leftStored: number | null,
    rightStored: number | null,
    viewport: Exclude<Viewport, "phone">,
    filesDocked: boolean,
  ): {
    leftShown: number;
    leftMax: number;
    rightShown: number;
    rightMax: number;
  };

  /** Backwards-compatible single-sidebar hook (defaults to LEFT_SIDEBAR, otherWidth = 0). */
  export function useSidebarWidth(
    viewport: Exclude<Viewport, "phone">,
    spec: SidebarSpec = LEFT_SIDEBAR,
    otherWidth = 0,
  ): SidebarWidth;

  /** Dual-sidebar hook for Shell: one resize listener, resolved through resolveSidebarWidths. */
  export function useSidebarWidths(
    viewport: Exclude<Viewport, "phone">,
    filesDocked: boolean,
  ): { left: SidebarWidth; right: SidebarWidth };
  ```
  - Existing exports (`SIDEBAR_MIN`, `SIDEBAR_MAX`, `SIDEBAR_WIDTH_KEY`, and all functions above) remain backwards-compatible with default `spec = LEFT_SIDEBAR`, `otherWidth = 0`, `side = "left"`.
  - `maxWidthFor` returns `Math.max(spec.min, Math.min(spec.max, Math.floor(win * 0.4), win - STRIP_W - STAGE_MIN - otherWidth))`.
  - `resolveSidebarWidths` when `filesDocked === false`: `leftMax = maxWidthFor(win, LEFT_SIDEBAR, 0)`, `leftShown = clamp(leftStored ?? defaultWidth(viewport), LEFT_SIDEBAR.min, leftMax)`, `rightShown = 0`, `rightMax = 0`.
  - `resolveSidebarWidths` when `filesDocked === true`:
    1. `leftCap = maxWidthFor(win, LEFT_SIDEBAR, RIGHT_FILES_SIDEBAR.min)`
    2. `leftShown = clamp(leftStored ?? LEFT_SIDEBAR.defaultDesktop, LEFT_SIDEBAR.min, leftCap)`
    3. `rightMax = maxWidthFor(win, RIGHT_FILES_SIDEBAR, leftShown)`
    4. `rightShown = clamp(rightStored ?? RIGHT_FILES_SIDEBAR.defaultDesktop, RIGHT_FILES_SIDEBAR.min, rightMax)`
    5. Interactive handle limits: `leftMax = maxWidthFor(win, LEFT_SIDEBAR, rightShown)`, `rightMax` from step 3.
  - `useSidebarWidths` sets `left.picked = leftStored === null ? null : leftShown` (likewise `right.picked`), clamps `left.set` / `right.set` against `rightShown` / `leftShown`, and persists via `storeWidth(next, spec)`. `Shell` sets `--shell-side-w` whenever `left.picked !== null || left.shown !== leftDefault`, and `--shell-files-w` whenever `right.picked !== null || right.shown !== FILES_DEFAULT`, without writing clamped values back to `localStorage`.
  - `widthAfterKey`: when `opts?.side === "right"`, `ArrowLeft` adds `step` and `ArrowRight` subtracts `step`; `Home` returns `spec.min` and `End` returns `maxWidthFor(windowWidth, spec, otherWidth)`.
- `apps/web/src/layout/SidebarHandle.tsx`:
  - Adds optional props `side?: "left" | "right"` (default `"left"`), `spec?: SidebarSpec`, `otherWidth?: number`, `label?: string` (default `"Resize the sidebar"`, right passes `"Resize the files sidebar"`).
  - Class: `shell__resize` + `side === "right" && "shell__resize--right"`.

### 2.4 Files panel state, drawer, `FoldersPane`, and grid (`apps/web/src/`)

- New `apps/web/src/layout/filesPanel.ts` (no cycle with `Shell`, `TopBar`, `NewChatMenu`, `EmptyPane`, `FileScreen`, mirroring `navDrawerContext.ts`):
  ```ts
  export const FILES_OPEN_KEY = "polvo.files.open";

  export interface FilesPanelControl {
    /** True when the files sidebar (desktop in Workspace) or files drawer (phone/tablet) is visible. */
    isOpen: boolean;
    /** Drawer/aside element id, for aria-controls. */
    id: string;
    /** Open the files sidebar or drawer (and focus its header/tree if already open). */
    open: (opts?: { revealWorkspaceId?: string }) => void;
    /** Open and, if outside Workspace, navigate to the last tab or "/". */
    openAndShow: (opts?: { revealWorkspaceId?: string }) => void;
    close: () => void;
    toggle: () => void;
    /** Pending workspace id to reveal once FoldersPane reads it (cleared on consumption). */
    revealWorkspaceId: string | null;
    clearReveal: () => void;
  }
  export const FilesPanelContext: React.Context<FilesPanelControl | null>;
  export function useFilesPanel(): FilesPanelControl | null;
  ```
- New `apps/web/src/layout/FilesDrawer.tsx`:
  - `useFilesDrawerControl(enabled: boolean, onSwipeAllowed: boolean)` mirrors `useNavDrawerControl` (`NavDrawer.tsx:36-116`, flag `"filesDrawer"`, right-edge swipe `win - 40 .. win - 16`, `dx < -56`, ignoring `.pane__head, .phone-pairs, .phone-header__tabs` and `[aria-modal="true"]`).
  - `FilesDrawer` renders `<Drawer open side="end" id={control.id} label="Files" onClose={onClose} className="files-drawer">` containing `<FoldersPane variant="drawer" onClose={onClose} onOpenFile={onGo} />`.
- Updated `FoldersPane`, `FolderTree`, and `SpaceRootTree` contracts (`apps/web/src/routes/folders/`):
  ```ts
  // FoldersSidebar.tsx (replaces `{ menu?: ReactNode }`; removes unused `FoldersSidebar` wrapper)
  export interface FoldersPaneProps {
    /** Defaults to "sidebar" (sunken top band, no band close button); "drawer" uses drawer header styling and renders a close IconButton when onClose is given. */
    variant?: "sidebar" | "drawer";
    /** Close button handler in the drawer band (and passed to trees so tablet ⋯ menu closes the drawer). */
    onClose?: () => void;
    /** Replaces default `navigate(url)` on file or settings activation (drawer passes `onGo`). */
    onOpenFile?: (url: string) => void;
  }
  export function FoldersPane(props?: FoldersPaneProps): JSX.Element;

  // FolderTree.tsx — adds to existing props:
  onOpenFile?: (url: string) => void;
  onClose?: () => void;

  // SpaceRootTree.tsx — adds props:
  export function SpaceRootTree(props?: {
    onOpenFile?: (url: string) => void;
    onClose?: () => void;
  }): JSX.Element;

  // FileScreen.tsx — FileHeader crumb type adds optional in-place action:
  crumbs: readonly { label: string; to?: string; onClick?: () => void; truncate?: boolean }[];
  ```
  - `FoldersPane` reads `useFilesPanel()`: an effect watching `revealWorkspaceId` calls `state.reveal([rootKey(id)])`, scrolls that workspace's tree container (`data-workspace-id={w.id}`) into view if present (silent no-op if deleted), and calls `clearReveal()`. Delete `folderOnly(pathname)` (`FoldersSidebar.tsx:18-26`) and dead `.folders-home--phone` rules (`folders-sidebar.css:12-21,38-45`).
  - `variant` (`"sidebar" | "drawer"`, default `"sidebar"`): `"sidebar"` adds `.folders-side--sidebar` (sunken band matching `.roster__bar` / `.shell__bar`: `height: var(--shell-bar-h)`, `var(--polvo-surface-2)`, bottom border, `.on-band` buttons, no close button); `"drawer"` adds `.folders-side--drawer` (drawer header styling without `--shell-bar-h` sunken fill, plus an `X` close `IconButton` in `.folders-side__actions` calling `onClose` when provided).
  - `FolderTree`: `onActivate` calls `onOpenFile ? onOpenFile(url) : void navigate(url)` at both `:386` (`~settings:`) and `:396` (file row); `OpenItems` at `:375` (`onOpen` at `:377`) calls `choices.open(...)` then `onClose?.()`.
  - `SpaceRootTree`: `onActivate` calls `onOpenFile ? onOpenFile(url) : void navigate(url)` at `:259`; `OpenItems` at `:192` (`onOpen` at `:194`) calls `choices.open(...)` then `onClose?.()`; `onDeleted` at `:274` navigates to `"/"`.
- `apps/web/src/layout/layout.css` desktop 4-column grid when `.shell--files` (`desktop && inWorkspace && filesOpen`):
  ```css
  .shell__stage {
    grid-area: stage;
    position: relative;
    min-width: 0;
    min-height: 0;
  }
  @media (min-width: 1100px) {
    .shell--files {
      grid-template:
        "strip roster bar files" var(--shell-bar-h)
        "strip roster stage files" minmax(0, 1fr)
        / 56px var(--shell-side-w, 320px) minmax(0, 1fr) var(--shell-files-w, 280px);
    }
  }
  .shell__files {
    grid-area: files;
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-left: 1px solid var(--polvo-border);
  }
  .shell__files[hidden] {
    display: none;
  }
  ```
  - Off-Workspace, `.shell--files` is omitted (grid reverts to 3 columns) and `<aside className="shell__files" hidden>` is hidden by `.shell__files[hidden] { display: none; }`. (Desktop band styling comes from `.folders-side--sidebar` above so `.roster__bar`, `.shell__bar` and `.folders-side__bar` form one continuous top band.)

### 2.5 Drag-and-drop contracts (`apps/web/src/layout/panes/`)

- `apps/web/src/layout/panes/ops.ts`:
  ```ts
  export function dropContent(
    layout: TabLayout,
    content: string,
    target: Place,
    zone: DropZone,
    at: number,
    opts?: OpenOptions,
  ): OpResult;
  ```
  - **Shared implementation:** extract `openContent`'s in-tab branch (`ops.ts:436-464`) into one internal helper `placeInTab(layout, content, tab, leaf, zone: DropZone, at, opts)` called by both `openContent` (passing `"center"` / `"right"` / `"bottom"`) and `dropContent` (passing any `DropZone` and `dirOf(zone)` into `splitRefusal` and `insertBeside`). Zero duplicated refusal logic.
  - **Plain-tab centre no-op (enforced here):** if `zone === "center" && !isGroup(tab) && leaf.c !== null`, `dropContent` returns `ok(layout)` (exact same object reference).
  - **Content already in `tab`:** focuses that existing pane via `touch` (matching `openContent` — never duplicates content in a tab and never unmounts or replaces another pane in that tab).
  - **Empty stage (`"/"`):** not expressible at the `ops.ts` level because there is no `Place`; lives in `usePanes.dropContent` with `targetLeafId === null`.
  - Enforces all 7 invariants of `multiplexing-blueprint.md` 2.2: refuses `"bad-content"`, `"cap"`, `"no-room"`; never closes the old off-stage pane (`!opts.keep`) when the split is refused.
- `apps/web/src/layout/panes/dragState.ts` (strictly backwards-compatible for Step 1 — `TabStrip.tsx`, `PaneFrame.tsx`, `DropPreview.tsx` and `panes-drag.test.tsx` compile and pass with zero edits in Step 1):
  ```ts
  /** A sidebar item (agent chat or file) dragged onto a pane or onto the empty stage ("/"). */
  export interface ContentDrag {
    kind: "content";
    /** Content id to open on drop, or null for a newcomer agent whose chat is created on drop. */
    content: string | null;
    label: string;
    /** Never set on a content drag; keeps `drag?.source.leafId` sound in PaneFrame.tsx:165. */
    leafId?: never;
  }

  /** Anything dragged onto the stage: an existing tab/pane (`DragSource`) or a sidebar item. */
  export type DragItem = DragSource | ContentDrag;

  export const isContentDrag = (item: DragItem): item is ContentDrag =>
    "kind" in item && item.kind === "content";

  export interface PaneHover {
    leafId: string;
    zone: DropZone;
    /** Centre label ("Swap" | "Open here" | "Replace"). */
    word?: string;
  }

  export interface StageHover {
    leafId: null;
    zone: "center";
    word: "Open in new tab";
  }

  export type Hover = PaneHover | StageHover;

  export interface DragNow {
    source: DragItem;
    hover: Hover | null;
  }

  export function hoverFor(source: DragSource, x: number, y: number, root?: ParentNode): PaneHover | null;
  export function hoverFor(source: ContentDrag, x: number, y: number, root?: ParentNode): Hover | null;
  export function hoverFor(source: DragItem, x: number, y: number, root?: ParentNode): Hover | null;

  export function dragOver(
    source: DragItem,
    point: { x: number; y: number } | null,
    previews?: boolean,
  ): void;

  export function dragDrop(source: DragSource, point: { x: number; y: number }): PaneHover | null;
  export function dragDrop(source: ContentDrag, point: { x: number; y: number }): Hover | null;
  export function dragDrop(source: DragItem, point: { x: number; y: number }): Hover | null;

  export function dragEnd(): void;
  /** Synchronous read for non-React listeners (`useTabKeys.ts` `somethingOpen`). */
  export function isDragging(): boolean;
  export function useDrag(): DragNow | null;
  ```
  - **Overload & `dragOver` guarantee:** `TabStrip.tsx:189-190` and `PaneFrame.tsx:114-115` pass `DragSource` to `dragDrop`, getting `PaneHover | null` (`leafId: string`), so `drop(source, hover.leafId, hover.zone)` typechecks unchanged. `PaneFrame.tsx:165` (`drag?.source.leafId === info.leafId`) typechecks because `ContentDrag` declares `leafId?: never`. Inside `dragState.ts`, `dragOver` replaces `was?.tabId === source.tabId && was.leafId === source.leafId` (`:97-98`, which does not compile on `DragItem`) with a `sameSource(was, source)` helper branching on `isContentDrag` (`ContentDrag`: `a.content === b.content && a.label === b.label`; `DragSource`: `a.tabId === b.tabId && a.leafId === b.leafId`), and `sameHover` (`:81-82`) also checks `a.word === b.word`.
  - **`hoverFor` branching:** checks `isContentDrag(source)` **first** so a `ContentDrag` never falls into `source.leafId === undefined` (the plain-tab branch). For `ContentDrag`:
    - Over an empty `[data-leaf][data-empty="true"]`: `{ leafId, zone: "center", word: "Open here" }` anywhere inside the pane.
    - Over a filled `[data-leaf]` edge: `{ leafId, zone }`.
    - Over a filled `[data-leaf][data-grouped="true"]` centre: `{ leafId, zone: "center", word: "Replace" }`.
    - Over a filled plain tab (`!grouped`) centre: `null` (no preview).
    - When `root.querySelector("[data-leaf]") === null` (empty stage on `"/"`) and `(x, y)` lies inside `#shell-stage`: `{ leafId: null, zone: "center", word: "Open in new tab" }`.
  - `PaneFrame` (Step 3) adds `data-empty={pane?.content === null ? "true" : undefined}` and `data-grouped={info.grouped ? "true" : undefined}` on `<section data-leaf>`.
  - `DropPreview` (Step 3) widens its prop to `{ leafId: string | null }` and prints `hover.word ?? "Swap"` on centre. `Shell.tsx` mounts `<DropPreview leafId={null} />` directly inside `<main className="shell__stage">` (needed because `TabStage` is unmounted on `"/"`).
- `apps/web/src/layout/panes/usePanes.ts` (`PaneActions`):
  ```ts
  /** A sidebar item (agent chat or file) dropped onto a pane, or onto the empty stage (targetLeafId = null). */
  dropContent: (
    content: string,
    targetLeafId: string | null,
    zone: DropZone,
    opts?: { keep?: boolean },
  ) => void;
  ```
  - When `targetLeafId === null`: calls `open(content, "tab")`.
  - When `targetLeafId !== null`: if `zone === "center"` AND `stageTab` exists AND `isGroup(stageTab)` AND target leaf is filled (`leaf.c !== null`) AND `content` is not already in `stageTab` (since if it is, `ops.dropContent` only focuses it and replaces nothing), calls `ask([targetLeafId], activeLeafId, ...)` first so an unsaved space file is never overwritten without `LeaveDialog`.

### 2.6 Existing patterns builders must copy

| Pattern | Copy from |
| --- | --- |
| History-backed phone drawer & edge swipe | `apps/web/src/layout/NavDrawer.tsx` (`useNavDrawerControl`, `EDGE_MIN`, `EDGE_MAX`) |
| Context without circular imports | `apps/web/src/layout/navDrawerContext.ts` |
| Resizable handle & zero-render preview | `apps/web/src/layout/SidebarHandle.tsx` (`onPreview` setting CSS custom property) |
| LocalStorage persistence with try/catch | `apps/web/src/layout/sidebarWidth.ts:67-87`, `apps/web/src/state/theme.ts:4` |
| Trailing-click suppression after drag | `packages/ui/src/components/Reorderable/Reorderable.tsx:165` (`useSwallowClick`) |
| Pure layout op returning same reference on no-op | `apps/web/src/layout/panes/ops.ts:516` (`dropLeaf`) |
| Dirty-pane confirmation before replacing/closing | `apps/web/src/layout/panes/guard.ts:74` (`ask`, called from `usePanes.ts:212,294`) |
| Legacy search keywords field & haystack | `apps/web/src/layout/destinations.ts:45` (`Destination.keywords`), `JumpSheet.tsx:97` |

---

## 3. Failure modes and invariants

| Area | Invariant / mitigation |
| --- | --- |
| Existing `nav_prefs` DB rows | Stored rows with `"folders"` in `section_order` never 500 or fail schema validation on `GET /api/me/nav-prefs` (`me.routes.ts:20` filters by `SECTIONS`). No DB migration needed. |
| Two sidebars on narrow desktops | `56 + leftShown + rightShown + 360 <= window.innerWidth` always holds at `>= 1100px`. Right (Files) yields before left (Agents); clamping on shrink never overwrites `localStorage`; `Shell` writes `--shell-files-w` even when a default right width is clamped below `280px`. |
| Off-Workspace hidden right aside | `.shell--files` is removed off-Workspace (reverting to 3-column grid) and `.shell__files[hidden] { display: none; }` overrides `.shell__files { display: flex; }`, so no phantom 280px track or overlapping aside ever shows. |
| Unsaved text in a space file (target & already-open) | Only panes of the tab on stage are mounted (`guard.ts:7-8`; leaving a dirty tab is already blocked by `StageGuard`'s `useBlocker` at `TabStage.tsx:333`), so an off-stage pane closed by `keep: false` (`closeLeaf`) is unmounted and cannot hold unsaved text. If a dirty space file is already in the active tab on stage and dragged from the Files sidebar onto any pane of that tab, `ops.dropContent` hits `here` and focuses it via `touch` without `closeLeaf`/unmount (its draft survives intact). Dropping a *different* item onto the centre of a dirty group pane (`"Replace"`) runs `ask([targetLeafId], ...)` before mutating; cancelling `LeaveDialog` leaves the layout unchanged. |
| Newcomer agent drag | Dragging an agent with no main chat (`NewAgentRow`) creates **nothing** during hover or cancelled drag. `useOpenAgentChat` runs only on a valid drop; if the target leaf vanished while the request was in flight, falls back to `open(threadId, "tab")`. |
| Swipe collision on phone | Right-edge swipe ignores touches starting inside `.pane__head`, `.phone-pairs`, `.phone-header__tabs` or while any `[aria-modal="true"]` is open, so pair-swiping and `NavDrawer` never fight `FilesDrawer`. |
| Tree menus & keyboard nav | `TreeView` drag ignores `.polvo-tree__actions`, `button`, `a`, `input`, activates only on mouse `button === 0` after `6 px`, and leaves `Arrow*`/`Enter`/`Space`/`Shift+F10`/right-click untouched. |
| Roster reorder | `Reorderable` calls `onDropOutside` only when released outside `<ul>`; drops inside `Roster` still reorder vertically; drops in dead space outside panes change nothing. |
| Legacy URLs & deleted workspaces | `/folders`, `/folders/:workspaceId`, `/folders/space` redirect to `"/"` and open Files (a deleted `:workspaceId` is intentionally a silent no-op reveal on `"/"`, while `/folders/:id/path` still shows `FolderGone`); `/tabs/:tabId/files` opens Files and replaces to `/tabs/:tabId`; all dotted `/folders/...` file URLs keep working through `apps/api/src/static.ts`. |
| Keyboard shortcuts during drag | `useTabKeys.ts`'s `somethingOpen()` checks synchronous `isDragging()` from `dragState.ts` (never calling the `useDrag()` hook inside a keydown listener), ignoring `Alt+*` while a drag is in flight, and removes the stale `"Not guarded: a drag in flight"` comment at `useTabKeys.ts:53-54`. |
| What must not break | Settings keeps its own left sidebar; `SplitView` pane resizing and `TabStrip`/`PaneFrame` dragging keep working; `TabStage` `ResizeObserver` continues updating `roomOn(stageSize)`; plain tabs keep their exact look; `CallBar` and `ScreenReport` keep working. |

---

## 4. Implementation steps (3 steps)

Every step targets `v0.5.5`, passes `pnpm check:changed` green on its own, and is verified by Vero.

| # | Step | Size | Builder | Waits for |
| --- | --- | --- | --- | --- |
| 1 | **Kit & model foundations:** `Drawer` `side="end"`, `TreeView` drag, dual-sidebar `sidebarWidth`/`SidebarHandle`, `dropContent` & `DragItem` | **M** | Ayan | none |
| 2 | **Workspace layout & Files right sidebar/drawer:** remove Folders from strip, rename Chats → Workspace, 4-column desktop grid + resize, phone/tablet `FilesDrawer`, simplify `+` menu, redirect `/folders*` & `/tabs/:id/files` | **L** | Ayan | Step 1 |
| 3 | **Drag from sidebars into panes:** drag agents (`Roster` + `AgentChatsFold`) and files (`FolderTree` + `SpaceRootTree`) onto panes or empty stage, `DropPreview` words, dirty-pane replace guard, docs & changelog | **M** | Ayan | Step 1, Step 2 |

### Step 1 — Kit & model foundations (Size: M · Builder: Ayan · Waits for: none)

- **Goal:** Land all reusable UI primitives and pure layout/drag logic with zero visible change to the running app and zero caller edits in `TabStrip`/`PaneFrame`/`DropPreview`.
- **Files:**
  - `packages/ui/src/components/Drawer/{Drawer.tsx,Drawer.css,USAGE.md}`, `packages/ui/test/drawer.test.tsx`
  - `packages/ui/src/components/TreeView/{TreeView.tsx,TreeView.css,USAGE.md}`, `packages/ui/test/TreeView.test.tsx`
  - `apps/web/src/layout/{sidebarWidth.ts,SidebarHandle.tsx}`, `apps/web/src/layout/filesPanel.ts` (new)
  - `apps/web/src/layout/panes/{ops.ts,dragState.ts}`
  - `apps/web/test/{sidebar-width.test.ts,panes-ops.test.ts,panes-properties.test.ts,panes-drag.test.tsx}` (additive unit cases)
- **Changes:**
  1. Add `side?: "start" | "end"` to `Drawer` (CSS, RTL, end-edge swipe-to-close).
  2. Add `draggable` + `onDragMove` / `onDrop` to `TreeView` (6 px mouse threshold, actions excluded, trailing click swallowed, Escape/blur/unmount cancel).
  3. Extend `sidebarWidth.ts` and `SidebarHandle.tsx` with `side`, `SidebarSpec`, `LEFT_SIDEBAR`, `RIGHT_FILES_SIDEBAR`, `STAGE_MIN = 360`, `resolveSidebarWidths` (right-yields-first clamp order), `useSidebarWidths`, and `spec`/`otherWidth` params on `defaultWidth`/`maxWidthFor`/`clampWidth`/`widthAfterKey`/`readStoredWidth`/`storeWidth`/`useSidebarWidth`; keep existing exports backwards-compatible. Add `filesPanel.ts` (`FILES_OPEN_KEY`, `FilesPanelContext`, `useFilesPanel`).
  4. Extract `placeInTab` in `panes/ops.ts`, add `dropContent` (reusing `openContent`'s `"here"` and `insertBeside`, enforcing plain-tab centre no-op returning the same `layout` object), and generalize `dragState.ts` (`ContentDrag`, `DragItem`, `PaneHover`, `StageHover`, `Hover`, overloaded `hoverFor`/`dragDrop`, `sameSource` branching on `isContentDrag` in `dragOver`, `sameHover` checking `word`, `isDragging`) so `TabStrip` and `PaneFrame` compile and behave unchanged.
- **Done-checks & tests:** `pnpm --filter @polvo/ui test`, `pnpm --filter @polvo/web exec vitest run test/sidebar-width.test.ts test/panes-ops.test.ts test/panes-properties.test.ts test/panes-drag.test.tsx`, then `pnpm check:changed`. Zero existing tests modified to weaken assertions.

### Step 2 — Workspace layout, right Files sidebar/drawer, `+` menu, and `/folders` cutover (Size: L · Builder: Ayan · Waits for: Step 1)

- **Goal:** Ship the new Workspace frame across desktop, tablet and phone, retire the Folders left-strip place, and replace the `+` folder drill-down with `"Or browse your files"`.
- **Files:**
  - `packages/shared/src/nav-prefs.ts`, `packages/shared/test/folder-files.test.ts`
  - `apps/api/test/contract/nav-prefs.test.ts`
  - `apps/web/src/layout/{places.ts,sidebars.tsx,Shell.tsx,layout.css,TopBar.tsx,topbar.css,NewChatMenu.tsx,NavDrawer.tsx,JumpSheet.tsx}`, `apps/web/src/layout/FilesDrawer.tsx` (new)
  - `apps/web/src/layout/panes/{EmptyPane.tsx,address.ts,useStage.ts,PhoneStage.tsx,phone-stage.css}`
  - `apps/web/src/routes/chat/Home.tsx`
  - `apps/web/src/routes/folders/{FoldersSidebar.tsx,folders-sidebar.css,FolderTree.tsx,SpaceRootTree.tsx,index.tsx,FileScreen.tsx,viewer.css,SpaceFileScreen.tsx,ChatFileScreen.tsx}`, replace `FoldersHome.tsx` with `FoldersRedirect.tsx`
  - Tests listed in section 5.2 (Step 2).
- **Changes:**
  1. Remove `"folders"` from `NAV_SECTION_IDS`, `PLACES`, `PLACE_SIDEBARS`; re-map `SEGMENTS.folders = "chats"`, add `SEGMENTS.tabs = "chats"`, remove `places.ts:111`'s `/tabs/<id>/files` branch; rename `"Chats"` place label, `AREA_NAMES.home` and `Home` tab title to `"Workspace"`; add `Place.keywords = "chats"` and wire `place.keywords` in `JumpSheet.tsx:85`; update left aside/drawer `aria-label` from `"Chats"` to `"Agents"` in `Shell.tsx:99` and `NavDrawer.tsx:176`.
  2. Wire the 4-column desktop grid (`.shell--files` in Workspace only, `.shell__files[hidden] { display: none; }`, `.shell__stage { position: relative; }`), right `<aside className="shell__files" aria-label="Files">` with `SidebarHandle side="right"`, `useSidebarWidths` clamping, `FoldersPane` (`variant="sidebar"`, heading `"Files"`, consuming `revealWorkspaceId` from `useFilesPanel()`), continuous top band styling, and `TopBar` Files toggle button.
  3. Wire `FilesDrawer` for phone and tablet (`useFilesDrawerControl`, right-edge swipe, `Files` button in `.roster__bar` on phone `/` and in `PhoneHeader`, `onOpenFile` + `onClose` threaded through `FoldersPane` (`variant="drawer"`) into both `FolderTree` and `SpaceRootTree`).
  4. Replace `NewChatMenu`'s folder drill-down (and delete dead `.new-menu__*` CSS in `topbar.css`) with `"Or browse your files"` calling `filesPanel.openAndShow()`. Update `EmptyPane` to call `focusPane(leafId)` + `filesPanel.open()` (enabled on phone too).
  5. Replace `FoldersHome` with `FoldersRedirect` (opens Files, sets `revealWorkspaceId`, replaces to `"/"`); drop `tabsUrl`'s `files` param, have `resolveArrival` replace `/tabs/:id/files` to `/tabs/:id` (and `Shell`'s `Frame` open Files on `tabAddressOf(pathname)?.files`); extend `FileHeader` with `onClick` so `FileScreen.tsx:185`'s folder crumb opens Files on that workspace without leaving the open file; switch `useStage.ts:261`, `PhoneStage.tsx:349`, `FileScreen.tsx:112,116,145,217` (and `FileGone` `"Close tab"` at `:255` to `navigate("/")`), `SpaceFileScreen.tsx:44,52,432`, `ChatFileScreen.tsx:33,39`, and `SpaceRootTree.tsx:274` fallbacks/phone Back to `"/"` (`backOn="phone"`, `"Back to Workspace"` where applicable).
- **Done-checks & tests:** `pnpm --filter @polvo/shared test`, `POLVO_TEST_DB=sqlite pnpm --filter @polvo/api exec vitest run test/contract/nav-prefs.test.ts`, targeted web tests (section 5.2), `pnpm check:changed`, plus full screenshot & `agent-browser` pass (section 5.3).

### Step 3 — Drag from sidebars into panes (Size: M · Builder: Ayan · Waits for: Step 1, Step 2)

- **Goal:** Enable dragging agents (left) and files (right) onto panes or the empty `/` stage to build mosaics of agents and files, and finish docs + changelog.
- **Files:**
  - `apps/web/src/layout/{Shell.tsx,Roster.tsx,AgentChatsFold.tsx,useTabKeys.ts}`
  - `apps/web/src/layout/panes/{usePanes.ts,PaneFrame.tsx,DropPreview.tsx,panes.css}`
  - `apps/web/src/routes/folders/{FolderTree.tsx,SpaceRootTree.tsx}`
  - `apps/web/src/layout/DESIGN.md`, `changes/<issue>-workspace-files-sidebar.md`
  - `apps/web/test/{panes-drag.test.tsx,sidebar-drag.test.tsx}` (new)
- **Changes:**
  1. Wire `PaneActions.dropContent` in `usePanes.ts` (including `ask` dirty-pane guard on `"center"` replace when target is a filled pane of a group and `content` is not already in that tab, and empty-stage `"tab"` open when `targetLeafId === null`).
  2. Add `data-empty` / `data-grouped` on `PaneFrame`, widen `DropPreview` to `{ leafId: string | null }` printing `hover.word ?? "Swap"`, and mount `<DropPreview leafId={null} />` inside `<main className="shell__stage">` in `Shell.tsx` for empty-stage `"Open in new tab"` previews on `"/"`.
  3. Wire `onDragMove`, `onDropOutside` and composed `onLiftChange` on `Roster`'s `<Reorderable>` (desktop only; deferred `useOpenAgentChat` for `NewAgentRow`) and drag-out on `AgentChatsFold`'s `FoldRow`.
  4. Wire `draggable={e.kind === "file" && desktop}`, `onDragMove` and `onDrop` in `FolderTree` and `SpaceRootTree`.
  5. Guard `useTabKeys.ts`'s `somethingOpen()` with `isDragging()` and update/remove the stale `"Not guarded: a drag in flight"` comment at `useTabKeys.ts:53-54` (plus `:9-10`); update `apps/web/src/layout/DESIGN.md`; add changelog fragment.
- **Done-checks & tests:** `pnpm --filter @polvo/web exec vitest run test/panes-drag.test.tsx test/sidebar-drag.test.tsx test/panes-open-from-lists.test.tsx test/roster-fold.test.tsx test/folders-sidebar.test.tsx test/panes-keys.test.tsx`, `pnpm check:changed`, and live `agent-browser` drag verification (section 5.3).

### Parallelism note

Run strictly sequentially **`1 → 2 → 3`**. Steps 2 and 3 overlap on three files (`apps/web/src/layout/Shell.tsx`, `apps/web/src/routes/folders/FolderTree.tsx`, and `apps/web/src/routes/folders/SpaceRootTree.tsx`), and live browser verification of dragging a file beside a chat requires Step 2's right sidebar.

---

## 5. Reviews, tests, screenshots and live-check plan

### 5.1 What Vero checks

| Step | Checks |
| --- | --- |
| 1 | `Drawer` `side="end"` in LTR and RTL, focus trap, Escape, scrim, right-swipe close. `TreeView` drag ignores `.polvo-tree__actions`, doesn't fire under 6 px, swallows post-drag click, leaves `Arrow*`/`Space`/`Enter`/`Shift+F10` intact. `resolveSidebarWidths` never lets `56 + left + right + 360 > win`, right yields before left on shrink, right-side `ArrowLeft` widens / `ArrowRight` narrows. `dropContent` shares `placeInTab` with `openContent`, is property-checked against all 7 `TabLayout` invariants, and returns the exact same `layout` object on plain-tab `"center"`. `dragState.ts` leaves `TabStrip`/`PaneFrame`/`DropPreview` compiling and passing unchanged. |
| 2 | Zero DB migrations; `GET /api/me/nav-prefs` drops stale `"folders"` cleanly (seeded directly via `@polvo/db`) and `PUT` rejects it with `400`. Left strip has no Folders icon; Workspace is lit on `/`, `/chat/*`, `/folders/*`, `/tabs/*`; agents stay visible when clicking a file pane. Files sidebar is hidden on Review, Office, Automations, GitHub, Settings with `.shell--files` removed and `.shell__files[hidden]{display:none}`; clicking Files in `TopBar` from Review switches to Workspace with Files open. Both sidebars resize independently, respect `STAGE_MIN = 360`, and clamp right-first without overwriting `localStorage`. Phone has Files button on `/` and `PhoneHeader`, right-edge swipe opens `FilesDrawer`, picking a file (from `FolderTree` or `SpaceRootTree`) closes it, Back closes it, pair swipe doesn't collide. Tablet opens `FilesDrawer` as overlay without crushing the stage and closes it after `⋯` menu open. `+` has no folder drill-down and opens Files via `"Or browse your files"`. Clicking the folder breadcrumb in `FileScreen` opens Files on that workspace without leaving the open file; `/folders`, `/folders/:id` (incl. deleted id), `/tabs/:id/files` redirect cleanly. Screenshots checked in light and dark at all widths, zero console/page errors. |
| 3 | Dragging an agent row (with or without a main chat), fold row, or file row onto a pane edge splits on all 4 edges (`left`, `right`, `top`, `bottom`); onto an empty pane fills it (`"Open here"`); onto a filled group pane centre replaces it (`"Replace"`) and asks `LeaveDialog` if dirty; dragging an already-open dirty file onto its own tab focuses it without losing the draft; onto a filled plain tab centre is a no-op with no preview; onto empty `/` stage opens a new tab (`"Open in new tab"`). Cancelled drag on a newcomer agent makes zero `POST` requests. `Alt+*` shortcuts are ignored mid-drag. Roster vertical reorder (pointer and keyboard), agent right-click menu, and file tree `⋯` / Delete menus still pass every existing test. |

### 5.2 Existing tests that change + new tests

Verified against `origin/v0.5.5` (`c07014021`). Unchanged after verification (not in table): `packages/db/test/nav-prefs.test.ts` (no `"folders"` hits), `apps/web/test/call-screen-report.test.tsx` (`:86` only checks `AREA_NAMES[area]` is non-empty), `apps/web/test/panes-split.test.tsx` (no `+` drill-down or `/folders` landing assertions).

| Test file | Step | What changes |
| --- | --- | --- |
| `packages/ui/test/drawer.test.tsx`, `TreeView.test.tsx` | 1 | New cases for `Drawer side="end"` and `TreeView` drag props |
| `apps/web/test/sidebar-width.test.ts` | 1 | Add right-sidebar defaults, `STAGE_MIN` budget, `resolveSidebarWidths` right-first clamp, right-side key direction |
| `apps/web/test/panes-ops.test.ts`, `panes-properties.test.ts` | 1 | Add `dropContent` unit + invariant tests (all 4 edges, centre empty/group, plain-tab centre returns exact same `layout`, `keep`, already-in-tab focus, refusals) |
| `apps/web/test/panes-drag.test.tsx` | 1, 3 | Step 1: unit tests for `hoverFor`/`dragDrop`/`isDragging` with `ContentDrag`. Step 3: integration tests alongside new `sidebar-drag.test.tsx` |
| `packages/shared/test/folder-files.test.ts` | 2 | `:70` update `NAV_SECTION_IDS` assertion (no `"folders"`) |
| `apps/api/test/contract/nav-prefs.test.ts` | 2 | `:81-84` replace `"saves the folders section"` with `400` on `PUT` + tolerant `GET` over a stale `"folders"` row seeded directly via `putNavPrefs((await getSpace(m.spaceId))!.ownerUserId, m.spaceId, ...)` (`@polvo/db`) |
| `apps/web/test/nav-prefs.test.tsx` | 2 | `:51-54,73` stop sending `"folders"` to mock `PUT` (now 400); use another valid `NavSectionId` |
| `apps/web/test/routes.test.tsx` | 2 | `:33` `sidebarOf(path)?.label ?? "Agents"`; `:40` strip href list drops `"/folders"` |
| `apps/web/test/shell.test.tsx` | 2 | `:22,573` aside `"Agents"`; `:54` `isRoot("/folders")` is `false`; `:97,110,161,204` `"Workspace"` label; `:133,144` phone drawer strip drops `"/folders"`; `:175-188` replace phone Folders-in-drawer with `FilesDrawer` and update phone file Back check |
| `apps/web/test/places-order.test.tsx`, `github-page.test.tsx` | 2 | Drop `"folders"` from expected place lists, stored order fixtures, keyboard reorder target, and `github-page.test.tsx:201` strip order |
| `apps/web/test/contextual-sidebar.test.tsx` | 2 | `:91,179,186` aside `"Agents"`; `:285-293` (`1024px` single-sidebar 40% cap) stub `viewport: "tablet"` or test on `/review` since desktop `/` now docks Files; add right `"Files"` aside + dual-sidebar clamp tests |
| `apps/web/test/phone-drawer.test.tsx`, `panes-phone.test.tsx`, `folders-sidebar.test.tsx` | 2 | Remove `"folders"` from `NavDrawer` (`phone-drawer.test.tsx:32,60,72-83`, `"Chats"` region → `"Agents"`); switch `panes-phone.test.tsx:304` off `"/folders"`; update `folders-sidebar.test.tsx:102-116,268` for `"Files"` heading + `FoldersRedirect`; add `FilesDrawer` button, swipe, close-on-pick, Back, and tablet overlay tests |
| `apps/web/test/open-flows.test.tsx` | 2 | `:33-132` replace all 7 `+` folder drill-down tests (the only file with `+` drill-down tests) with `+` → `"Or browse your files"`; `:134-197` update `EmptyPane` tests for opening Files without `/files` suffix, legacy `/tabs/:id/files` redirect, and phone enabled |
| `apps/web/test/panes-address.test.ts` | 2 | `:114,121` drop `tabsUrl`'s `files` param (`:122-123` `tabAddressOf` assertions stay valid for legacy `/tabs/:id/files`); `:283-285` assert `resolveArrival` on `/tabs/:id/files` (empty focus pane) returns `{ kind: "replace", to: tabsUrl(tid(2)) }` (`:290-293` already asserts `{ kind: "replace", to: "/chat/c-solo" }`) |
| `apps/web/test/panes-open-from-lists.test.tsx` | 2 | `:88,102,120` start on `"/"` instead of `"/folders"`; `:129-147` open `FilesDrawer` on phone/tablet; `:192,320` aside/drawer `"Agents"` |
| `apps/web/test/shell-tabs-files.test.tsx`, `folders-viewer.test.tsx`, `space-file-screen.test.tsx`, `space-root-tree.test.tsx`, `panes-stage.test.tsx`, `panes-dirty.test.tsx` | 2 | Closing last file tab (`shell-tabs-files.test.tsx:80`), phone Back (`folders-viewer.test.tsx:114`, `space-file-screen.test.tsx:90`), delete (`space-file-screen.test.tsx:378`, `space-root-tree.test.tsx:239`), and `NotAFolderFile` link (`panes-stage.test.tsx:43-46`) land on `"/"` / `"Back to Workspace"`; add breadcrumb-click test in `folders-viewer.test.tsx` (opens Files on that workspace, stays on file); `space-file-screen.test.tsx:261` (`router.navigate("/folders")`) needs no change (`StageGuard`'s `useBlocker` intercepts before `FoldersRedirect` mounts); `panes-dirty.test.tsx:76` uses `"/"` or `"/review"` as Back entry instead of `"/folders"` |
| `apps/web/test/shell-tabs.test.tsx`, `roster-open-chat.test.tsx`, `roster-fold.test.tsx`, `chat-flow.test.tsx`, `orchestration.test.tsx`, `call-anywhere.test.tsx` | 2 | Update left-aside lookup `{ name: "Chats" }` → `{ name: "Agents" }` (`shell-tabs.test.tsx:40` — note its `+` menu test at `:251-278` checks agent items only, no drill-down; `roster-open-chat.test.tsx:12`, `roster-fold.test.tsx:11`, `chat-flow.test.tsx:29`, `orchestration.test.tsx:10`, `call-anywhere.test.tsx:231`) |
| `apps/web/test/sidebar-drag.test.tsx` (new) | 3 | Dragging agent rows, newcomer agents, fold rows, folder files and space files onto edges, empty panes, filled group centres (incl. dirty guard & already-open dirty file survival), plain tabs (centre no-op), empty `/` stage, and dead space; `Alt+*` ignored during drag; roster reorder & tree menus unchanged |

### 5.3 Mock-mode screenshots and `agent-browser` live checks

Run `pnpm web:screenshot` in light and dark at `1280x800` (desktop), `1024x768` (tablet) and `390x844` (phone):

```sh
pnpm web:screenshot \
  / \
  /chat/0000000f-0000-4000-8000-000000000204 \
  /folders/00000004-0000-4000-8000-000000000201/src/index.ts \
  /folders/space/shared/INDEX.md \
  /review \
  /settings/general \
  --widths 1280x800,1024x768,390x844
```

| Route | What to verify visually |
| --- | --- |
| `/` | Desktop: 4 columns (`strip \| Agents \| Workspace home \| Files`) with one unbroken sunken top band. Tablet: 3 columns, no right column. Phone: Agents home with Files button in `.roster__bar`. |
| `/chat/0000000f-0000-4000-8000-000000000204` | Desktop: Zine Editor chat with Agents left AND Files right; hover vs active contrast on both sidebars and `TopBar` Files toggle. Phone: `PhoneHeader` with Files button. |
| `/folders/00000004-0000-4000-8000-000000000201/src/index.ts` | Desktop: File pane active, **Workspace** lit on strip, Agents still visible on left, `src/index.ts` highlighted in Files on right, no Back arrow. |
| `/folders/space/shared/INDEX.md` | Same for a space file (Edit/Save actions in bar, highlighted under `SpaceRootTree`). |
| `/review` and `/settings/general` | Desktop: Files right sidebar hidden (no empty right column); Settings keeps its own left sidebar. |

Interactive `agent-browser` checks (both themes, checking `console` and `errors`, ending with `agent-browser close`):
1. **Desktop `1280x800` and `1100x800`:** toggle Files off/on via `TopBar` button (verify persistence across reload); drag left and right resize handles to limits and shrink window with both wide (verify right clamps before left and stage never drops below `360px`); open `+` menu and click `"Or browse your files"`; split right into an empty pane and click `"Or browse your files"`; click Files from `/review` (lands in Workspace with Files open); navigate to `/folders`, `/folders/00000000-0000-4000-8000-00000000dead` and `/tabs/<id>/files` (clean redirects).
2. **Desktop `1280x800` (Step 3):** drag an agent row onto a file pane's left edge, drag a file row onto a chat pane's bottom edge, drag a file onto an empty pane (`"Open here"`), drag a file onto a filled group pane's centre (`"Replace"`), drag a file onto a plain tab's centre (no preview / no-op), drag a file onto empty `/` (`"Open in new tab"`), reorder two agents inside `Roster`, and open a file's `⋯` menu.
3. **Tablet `1024x768` & Phone `390x844`:** open `FilesDrawer` via Files button, expand a folder, pick a file (drawer closes, file pane opens), press Back after opening drawer without picking (drawer closes, stays on page). On tablet, also pick `⋯` → `"Split right"` inside `FilesDrawer` (drawer closes, pair opens).

---

## 6. Risks

1. **Horizontal split capacity while Files is open.** Default widths (`320 + 280`) push 2-column horizontal splits to `1136px+` (leaving `1100–1135px` without horizontal splits) and 3-column horizontal splits to `1616px+` (vs `1336px`). Mitigation: one-click `TopBar` toggle immediately frees `280px`; surfaced to the owner in **Q2**.
2. **Top bar crowding at `1100–1279px` when both sidebars are open.** At `1100px` with `320 + 280` sidebars, `TopBar` is `444px` wide. Mitigation: keep `.shell-tabs` shrinking/scrolling cleanly (`min-width: 0`), hide `.stage-tools__count` when `.shell--files` is active under `1240px` (or container-query `.shell__bar`), and verify at `1100x800` in `agent-browser`.
3. **Hidden right aside CSS trap.** `.shell__files { display: flex }` overrides the browser default `[hidden]` rule (there is no global `[hidden]` rule in the app). Mitigation: explicit `.shell__files[hidden] { display: none; }` AND dropping `.shell--files` off-Workspace so the 4th grid column disappears.
4. **File-tree row dragging vs text selection or accidental drags.** Mitigation: `TreeView` already sets `user-select: none` on `.polvo-tree__row`, requires a `6 px` pointer move before activating, and ignores `.polvo-tree__actions`.
5. **Old browser tabs still loaded during rollout.** A tab loaded before upgrade that reorders the strip could `PUT` `"folders"` and get a 400 until refreshed. Acceptable for a single-owner self-hosted app; `GET` is fully tolerant.
6. **Tests referencing `"Chats"`, `/folders`, and `1024px` desktop sidebar width.** Section 5.2 enumerates every affected test file and line range so Step 2 updates them cleanly without weakening coverage.

---

## 7. Questions only the owner can decide

Each has a starred recommendation (**★**) that the build uses unless changed.

**Q1. Should the Files right sidebar show only in Workspace, or on every place except Settings?** *(Step 2)*
- **(a) ★ Workspace only (`placeOf === "chats"`):** Workspace is `[Agents | Stage | Files]`; Review, Automations, Office, GitHub and Settings keep their full width. Clicking the Files toggle in the top bar from another place jumps to Workspace with Files open.
- **(b) Every place except Settings:** Files stays docked beside Review, GitHub and Office when toggled open (like the left Agents sidebar today), though picking a file still opens it in Workspace.

**Q2. On desktop, should the Files right sidebar start open or closed on a fresh browser?** *(Step 2)*
- **(a) ★ Open by default on desktop (`>= 1100px`), closed on tablet/phone:** Shows the full Workspace (`[Agents | Stage | Files]`) immediately, and toggling off remembers the choice per device (`polvo.files.open`). *Split-capacity cost while open at default widths (`320 + 280`):* a 2-column horizontal split needs a `1136px+` window (so `1100–1135px` windows cannot split horizontally until Files is narrowed or closed), and a 3-column horizontal split (`stage >= 960px`) moves from `1336px` to `1616px`. Closing Files from the top bar frees `280px` in one click.
- **(b) Closed by default everywhere:** Keeps full split capacity (`856px` for 2 columns, `1336px` for 3 columns) on 1100–1440px laptops until the owner clicks Files open.

**Q3. Dropping a file or agent onto the centre of a pane that already has content:** *(Step 3)*
- **(a) ★ In a group, replace that pane's content (`"Replace"`, asking first if dirty); on a plain 1-pane tab, edges only:** Lets you swap files inside a mosaic without losing split ratios, while preventing an accidental wipe of a plain tab. Empty panes always fill (`"Open here"`).
- **(b) Edges only on all filled panes (empty panes still fill on centre):** Matches plain-tab dragging from the strip; zero chance of replacing a pane by mistake.

**Q4. Strip icon for Workspace and heading for the right sidebar:** *(Step 2)*
- **Workspace strip icon:** **(a) ★ Keep `ChatCircleIcon`** for now (familiar) vs **(b) switch to `SquaresFourIcon` / layout glyph** (reflects mosaics of agents + files).
- **Right sidebar heading:** **(a) ★ `"Files"`** (matches `"Or browse your files"` and stops colliding with Settings › `"Folders"`) vs **(b) keep `"Folders"`**.

### Defaults taken without asking (say if any is wrong)

- Internal `PlaceId` stays `"chats"` (zero DB migration, preserves saved strip orders); `"chats"` stays a search keyword for Workspace in `Ctrl+K`.
- Right sidebar default width `280px` (`min 220px`, `max 480px`), shared stage floor `360px`; when both sidebars are wide and the window shrinks, right (Files) clamps first down to `220px` before left (Agents) clamps.
- Tablet (`768–1099px`) opens Files as the same right-hand `FilesDrawer` overlay as phone, with no docked third column and no sidebar drag.
- Dragging an agent row opens its last-active chat (matching plain click) with `keep: true`; expanding the agent's fold lets you drag any specific chat.
- File pane URLs stay under `/folders/...` so `apps/api/src/static.ts` and existing bookmarks keep working; `/folders/:workspaceId` for a deleted workspace silently opens Files on `"/"`.
