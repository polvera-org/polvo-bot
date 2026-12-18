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
| Left sidebar switches by `placeOf(pathname)`: `folders` swaps out the agents for `FoldersSidebar`; `settings` shows `SettingsSidebar`; all others show `Roster` | `apps/web/src/layout/sidebars.tsx`, `layout/places.ts` |
| File tree body is `FoldersPane` (`SpaceRootTree` + one `FolderTree` per workspace, `AddFolderSheet`, refresh); `TreeView` renders `<div role="treeitem">` rows, not `<a>` links | `apps/web/src/routes/folders/FoldersSidebar.tsx`, `FolderTree.tsx`, `SpaceRootTree.tsx`, `packages/ui/src/components/TreeView/TreeView.tsx` |
| Resizable left sidebar: `SidebarHandle` (`clientX - aside.left`, right edge) + `sidebarWidth.ts` (`SIDEBAR_MIN = 264`, `SIDEBAR_MAX = 480`, `MAX_SHARE = 0.4`, key `polvo.sidebar.width`) | `apps/web/src/layout/SidebarHandle.tsx`, `layout/sidebarWidth.ts` |
| Phone navigation drawer: history-backed `useNavDrawerControl` + left-edge swipe (`16..40 px`, distance `56 px`) + `@polvo/ui` `Drawer` (currently start-edge only, no `side` prop) | `apps/web/src/layout/NavDrawer.tsx`, `packages/ui/src/components/Drawer/Drawer.tsx` |
| Stage & panes: `ops.ts` (`openContent` supports `tab`/`right`/`below`/`here`, not `left`/`top`; `dropLeaf` moves an existing tab or pane); `dragState.ts` tracks one active `DragSource`; `TabStage` measures stage width via `ResizeObserver` (`useStageBox`) | `apps/web/src/layout/panes/{ops.ts,dragState.ts,usePanes.ts,TabStage.tsx,PaneFrame.tsx,DropPreview.tsx}` |
| Empty pane's `"Or browse your files"` navigates to `/tabs/<tabId>/files` (hidden on phone), which `places.ts` maps to `"folders"` | `apps/web/src/layout/panes/EmptyPane.tsx`, `layout/panes/address.ts`, `layout/panes/index.tsx` |
| `+` menu (`NewChatMenu.tsx`, 286 lines) lists agents then an inline folder drill-down (`useFolderTree` + split buttons) | `apps/web/src/layout/NewChatMenu.tsx`, `layout/topbar.css` |
| Saved strip order: `NAV_SECTION_IDS = ["overview", "chats", "review", "automations", "folders", "github"]`; `GET /api/me/nav-prefs` already filters stored rows against `new Set(NAV_SECTION_IDS)`; `orderPlaces` ignores unknown ids | `packages/shared/src/nav-prefs.ts`, `apps/api/src/modules/me/me.routes.ts`, `apps/web/src/mock/domains/navPrefs.ts` |
| Server SPA fallback serves `index.html` for dotted file paths under `/folders/` only | `apps/api/src/static.ts` (`FILE_ROUTE_PREFIX`) |

---

## 1. Shapes considered and trade-offs

### 1.1 The Folders place, `/folders*` routes and `NAV_SECTION_IDS`

- **Shape A (Chosen): Remove `"folders"` from `PLACES`, `PLACE_SIDEBARS` and `NAV_SECTION_IDS`; fold file URLs into Workspace; redirect bare `/folders*` deep links.**
  - `SEGMENTS.folders` and `SEGMENTS.tabs` both map to `"chats"` (Workspace), so clicking a file pane or empty pane keeps **Workspace** lit on the strip and keeps the agents sidebar on the left.
  - Bare routes `/folders`, `/folders/:workspaceId` and `/folders/space` stay in `routes/folders/index.tsx` as `FoldersRedirect` (replacing `FoldersHome`): on mount it opens the Files sidebar/drawer, reveals the named workspace root if `:workspaceId` is present, and replaces the URL with `"/"`.
  - File pane URLs (`/folders/:workspaceId/*`, `/folders/space/*`, `/folders/chat/:threadId/changes/:folder/*`, `/folders/chat/:threadId/:attachmentId`) do **not** change, so `apps/api/src/static.ts` (`FILE_ROUTE_PREFIX = "/folders/"`) and every deep link keep working untouched.
  - `NAV_SECTION_IDS` drops `"folders"`. **Zero database migration:** `me.routes.ts:20` already filters `p.sectionOrder` against `SECTIONS` on `GET /api/me/nav-prefs`, so existing user rows containing `"folders"` read cleanly without error and drop `"folders"` on the next `PUT`. `mock/domains/navPrefs.ts` adds the same `GET` filter for parity.
  - Closing the last open tab (file or chat), `PhoneStage.upOf` for file/space panes, and deleted-file fallbacks go to `"/"` instead of `"/folders"`. `FileScreen` and `SpaceFileScreen` set `back="/"` with `backOn="phone"` (matching `ThreadScreen`), so desktop file tabs show no back arrow while phone file screens keep Back to Workspace home.
- **Shape B (Rejected): Keep `FoldersHome` at `/folders` as an unlinked screen, or keep `"folders"` in `NAV_SECTION_IDS`.**
  - Leaves a dead empty screen ("Pick a file on the right") on desktop, creates two competing ways to browse files on a phone (full screen vs right drawer), and keeps a phantom id in `NAV_SECTION_IDS` that `PUT` would still accept.

### 1.2 Where the Files sidebar shows, how it toggles, state ownership, and `/tabs/<id>/files`

- **Shape A (Chosen): Workspace place only (`placeOf(pathname) === "chats"`), toggled from `TopBar`, persisted per device in `localStorage`, default open on desktop.**
  - On desktop (`>= 1100px`) inside Workspace: docked right column in `.shell`, toggled by a `Files` icon button at the far right of `TopBar` (`aria-pressed={filesShown}`).
  - Outside Workspace (Home/Office, Review, Automations, GitHub, Settings): the docked right column is not shown (preserving full width for PR diffs, automation graphs and Settings). Clicking `TopBar`'s `Files` button or `+` → `"Or browse your files"` from outside Workspace opens Files **and** navigates to Workspace (last-seen tab if any, else `"/"`) — one click from anywhere, matching the old left-strip reach.
  - State: `polvo.files.open` in `localStorage` (`"1"` | `"0"`, per device, mirroring `polvo.sidebar.width` and `polvo.theme`). Default when unset: **open (`true`)** on desktop so the owner gets `[Agents | Stage | Files]` immediately (and mock-mode screenshots capture it with no localStorage seeding). Not stored in `tab_layouts` (a 27" monitor and a 13" laptop want independent sidebar state) and not in the URL query (avoids carrying `?files=1` across every link and Back step).
  - While `filesOpen` is `true` on desktop and the owner visits Review or Settings, the right `<aside>` stays mounted with `hidden` (mirroring `<Roster />` behind Settings in `Shell.tsx:182`), preserving expanded tree scroll without extra queries when closed (`filesOpen === false` unmounts `FoldersPane`).
  - `/tabs/<tabId>/files`: `EmptyPane`'s `"Or browse your files"` no longer navigates; it calls `focusPane(leafId)` and `filesPanel.open()`. `tabsUrl(tabId)` drops its `files` parameter. Legacy bookmarks to `/tabs/<tabId>/files` still match `STAGE_ROUTE.tabs = "tabs/:tabId/files?"`: `useKeepStage` opens the Files sidebar and replaces the URL to `/tabs/<tabId>` (or the focus pane's content URL / `"/"`).
- **Shape B (Rejected): Show the Files sidebar on every non-Settings place, or store open/closed on the server (`tab_layouts`).**
  - Crowds Review diffs, Automations canvas and Office with a 280px file tree; clicking any file leaves those places anyway. Server sync would fight across desktop and laptop screens. (Raised as **Q1** for the owner.)

### 1.3 Phone ("slidable right pane")

- **Shape A (Chosen): Mirrored right `FilesDrawer` built on `@polvo/ui` `Drawer` (`side="end"`).**
  - Extend `@polvo/ui` `Drawer` with `side?: "start" | "end"` (default `"start"`): right-anchored panel, `border-inline-start`, safe-area-inset-right, slide-in from right, swipe **rightward** (`dx > 0`, LTR) to close. Reuses focus trap, `inert`, Escape, scrim and portal with zero duplication.
  - History-backed `useFilesDrawerControl` (sibling of `NavDrawer.tsx`, state flag `filesDrawer`), so system/browser Back closes only the drawer. Mutually exclusive with `NavDrawer`.
  - **Four ways to open on a phone:**
    1. Right-edge swipe (`window.innerWidth - 40` to `window.innerWidth - 16`, clear of iOS Safari forward swipe and Android gesture inset; swipe left `> 56 px`, mostly horizontal; ignored if touch starts on `.pane__head`, `.phone-pairs` or `.phone-header__tabs` so pair-swiping never collides).
    2. `Files` icon button in `.roster__bar` on Workspace home (`/`).
    3. `Files` icon button at the end of `PhoneHeader` on any chat, file, group or empty-pane tab address.
    4. `"Or browse your files"` in `EmptyPane` (previously hidden on phone; now enabled).
  - **Closing on pick:** Because `TreeView` rows are `<div role="treeitem">` (not `<a>`), `FoldersPane` accepts `onOpenFile?: (url: string) => void`. Inside `FilesDrawer`, `onOpenFile` calls `go(url)` (`navigate(url, { replace: true })`), closing the drawer and opening the file as a pane (filling an active empty pane, or opening/focusing its tab via `resolveArrival`). Folder expand/collapse, Refresh and Add a folder keep the drawer open. Any other navigation (e.g., `~settings:` or tablet `⋯` menu) marks the drawer history entry spent and closes it automatically.
  - `NavDrawer` uses `PlaceStrip`, so `"folders"` leaves the left phone drawer too: left drawer = places + agents (or Settings), right drawer = files.
- **Shape B (Rejected): Full-screen `/folders` route on phone plus a swipe gesture to navigate there.**
  - Navigating away to `/folders` unmounts the active chat/group stage, breaks the "slidable right pane" model, and loses the live backdrop of the tab you were working in.

### 1.4 Resizable right sidebar and minimum stage width

- **Shape A (Chosen): Parameterize `SidebarHandle` and `sidebarWidth.ts` with `side: "left" | "right"` and enforce a shared `STAGE_MIN = 360` floor.**
  - One `SidebarHandle` component with `side?: "left" | "right"`. On `side="right"`: handle sits on the **left** edge of `.shell__files` (`left: -5px`, coarse `left: -13px`), pointer width is `asideRect.right - e.clientX`, **`ArrowLeft` widens and `ArrowRight` narrows** (spatial splitter direction), `Home` = min, `End` = max, double-click/Enter resets.
  - Separate device keys: `polvo.sidebar.width` (left: min `264`, max `480`, default `320` desktop / `304` tablet) and `polvo.files.width` (right: min `220`, max `480`, default `280` desktop).
  - **Math at 1280px:** `56` (strip) + `320` (left) + `280` (right) = `656px`, leaving **`624px`** for the stage — enough for two side-by-side panes (`312px` each, comfortably above `SPLIT_MIN_W = 240px`). At `1100px`: `1100 - 56 - 320 - 280 = 444px` stage.
  - **Shared budget invariant:** `STRIP_W (56) + leftShown + rightShown + STAGE_MIN (360) <= windowWidth`. When both sidebars are open, each handle's max is `Math.min(spec.max, Math.floor(win * 0.4), win - 56 - 360 - otherShown)`. If the window narrows while both are open, effective widths clamp in render without overwriting `localStorage`, so widening restores saved widths.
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
| Sidebar agent or file | Filled plain tab (1 pane) | Centre | No-op (prevents accidentally wiping the only tab) | None |
| Sidebar agent or file | Stage with no panes (`/` Workspace home) | Anywhere in `#shell-stage` | Open as a new tab (`open(content, "tab")`) | Full stage: `"Open in new tab"` |
| Sidebar agent or file | Outside stage / back inside sidebar | — | Cancel (Roster reorders if released inside Roster) | None |

  - `dropContent` in `panes/ops.ts` handles all 4 edges (`left`, `right`, `top`, `bottom`) plus `center` (unlike `openContent`, which only knows `right` and `below`). Agents pass `{ keep: true }`; files pass `{ keep: false }` (matching their existing `⋯` / right-click menus).
- **Shape B (Rejected): Wrap every file row in single-item `<Reorderable>` (as `PaneHeader` does), or disallow centre drop on filled group panes.**
  - Mounting a `<DndContext>` + `<SortableContext>` per file row breaks `role="tree"` DOM nesting and allocates hundreds of dnd-kit contexts in large directories. Disallowing centre replace in a group forces close-then-re-split whenever swapping a file in a mosaic (offered as **Q3** if the owner prefers edge-only on filled panes).

### 1.6 The `+` menu (`NewChatMenu.tsx`)

- **Decision (no Shape B needed; directly requested):** Delete the folder drill-down (`Level`, `Drill`, `FileRow`, `FolderLevel`, `useFolderTree`, `useWorkspaces`, `useOpenChoices` imports, and `.new-menu__*` drill CSS in `topbar.css`). `NewChatMenu` lists talkable agents (active tab's agent first, as today), a `<MenuSeparator />`, and one `<MenuItem icon={<Icon icon={FolderIcon} />} onSelect={openFiles}>Or browse your files</MenuItem>`.
- Always shown even with zero git workspaces (because the Files sidebar always holds `SpaceRootTree` and `"Add a folder"`).
- On tablet/desktop, `openFiles` calls `filesPanel.openAndShow()` (opens the right sidebar/drawer, focuses it if already open, and switches to Workspace if triggered from another place). Phone has no `TopBar`; phone uses the Files button, right-edge swipe, or `EmptyPane`'s button.

### 1.7 Naming: `"Chats"` → `"Workspace"`

- **Shape A (Chosen): Rename user-facing labels to `"Workspace"`; keep `PlaceId` `"chats"` internal.**
  - Mirrors `"overview"` → `"Home"` already in `places.ts:37-39`. Zero DB migration, zero breaking API change, zero loss of saved strip orders.
  - Changes: `PLACES` (`id: "chats", label: "Workspace"`), `AREA_NAMES.home = "Workspace"`, `Home.tsx` `useTabTitle("Workspace")`, `JumpSheet.tsx` adds `"chats"` to the Workspace place's search haystack so typing `"chats"` still finds it.
  - Sidebar landmarks: left aside `aria-label` becomes `"Agents"` (when not Settings, matching `<ChatList aria-label="Agents">`), right aside `aria-label` is `"Files"`, right sidebar heading is `"Files"` (disambiguating it from Settings › Folders).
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

### 2.2 Shared contract (`@polvo/shared`, `apps/api`, mock)

- `packages/shared/src/nav-prefs.ts`:
  ```ts
  export const NAV_SECTION_IDS = ["overview", "chats", "review", "automations", "github"] as const;
  ```
- `apps/api/src/modules/me/me.routes.ts`: unchanged in logic (line 20 already filters `p.sectionOrder` by `new Set(NAV_SECTION_IDS)`); add a contract test in `apps/api/test/contract/nav-prefs.test.ts` proving a stored row containing `"folders"` reads cleanly without `"folders"` on `GET`, and `PUT` with `"folders"` returns `400 validation_error`.
- `apps/web/src/mock/domains/navPrefs.ts`: filter `sectionOrder` against `new Set(NAV_SECTION_IDS)` on `GET`, matching `me.routes.ts`.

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
  ```
  - Existing exports (`SIDEBAR_MIN`, `SIDEBAR_MAX`, `SIDEBAR_WIDTH_KEY`, `defaultWidth`, `maxWidthFor`, `clampWidth`, `widthAfterKey`, `readStoredWidth`, `storeWidth`, `useSidebarWidth`) remain backwards-compatible with default `spec = LEFT_SIDEBAR`, `otherWidth = 0`, `side = "left"`.
  - `maxWidthFor(win, spec = LEFT_SIDEBAR, otherWidth = 0)` returns `Math.max(spec.min, Math.min(spec.max, Math.floor(win * 0.4), win - STRIP_W - STAGE_MIN - otherWidth))`.
  - `widthAfterKey(width, key, shift, win, opts?: { spec?: SidebarSpec; otherWidth?: number; side?: "left" | "right" })`: when `side === "right"`, `ArrowLeft` adds `step` and `ArrowRight` subtracts `step`.
- `apps/web/src/layout/SidebarHandle.tsx`:
  - Adds optional props `side?: "left" | "right"` (default `"left"`), `spec?: SidebarSpec`, `otherWidth?: number`, `label?: string` (default `"Resize the sidebar"`, right passes `"Resize the files sidebar"`).
  - Class: `shell__resize` + `side === "right" && "shell__resize--right"`.

### 2.4 Files panel state & drawer (`apps/web/src/layout/`)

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
- `apps/web/src/layout/layout.css` desktop 4-column grid when `.shell--files`:
  ```css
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
  ```
  - On desktop, `.shell__files .folders-side__bar` matches `.roster__bar` and `.shell__bar`: `height: var(--shell-bar-h)`, `background-color: var(--polvo-surface-2)`, `border-bottom: 1px solid var(--polvo-border)` (one continuous top band across the whole window), with `.on-band` icon buttons.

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
  - Enforces all 7 invariants of `multiplexing-blueprint.md` 2.2: refuses `"bad-content"`, `"already-in-group"`, `"cap"`, `"no-room"`; never closes the old tab (`!opts.keep`) if the split is refused; supports all 4 edges via `insertBeside` and `"center"` (fill empty or replace content).
- `apps/web/src/layout/panes/dragState.ts`:
  ```ts
  export type DragItem =
    | { kind: "tab"; tabId: string }
    | { kind: "pane"; tabId: string; leafId: string }
    | { kind: "content"; content: string | null; label: string };

  export interface Hover {
    /** Target leaf id, or null for the empty stage ("Open in new tab" on "/"). */
    leafId: string | null;
    zone: DropZone;
    /** Label printed in the centre preview ("Swap" | "Open here" | "Replace" | "Open in new tab"). */
    word?: string;
  }
  ```
  - `PaneFrame` adds `data-empty={pane?.content === null ? "true" : undefined}` and `data-grouped={info.grouped ? "true" : undefined}` on `<section data-leaf>`, so `hoverFor` can distinguish empty panes (`"Open here"` on whole pane), filled group panes (edges + `"Replace"` on centre), and filled plain tabs (edges only, no centre), plus `#shell-stage` when zero `[data-leaf]` elements exist (`leafId: null`, `"Open in new tab"`).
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
  - When `targetLeafId === null`: opens as a new tab (`open(content, "tab")`).
  - When `zone === "center"` on a filled pane: runs `ask([targetLeafId], activeLeafId, ...)` first so an unsaved space file is never overwritten without `LeaveDialog`.

### 2.6 Existing patterns builders must copy

| Pattern | Copy from |
| --- | --- |
| History-backed phone drawer & edge swipe | `apps/web/src/layout/NavDrawer.tsx` (`useNavDrawerControl`, `EDGE_MIN`, `EDGE_MAX`) |
| Context without circular imports | `apps/web/src/layout/navDrawerContext.ts` |
| Resizable handle & zero-render preview | `apps/web/src/layout/SidebarHandle.tsx` (`onPreview` setting CSS custom property) |
| Trailing-click suppression after drag | `packages/ui/src/components/Reorderable/Reorderable.tsx:165` (`useSwallowClick`) |
| Pure layout op returning same reference on no-op | `apps/web/src/layout/panes/ops.ts:516` (`dropLeaf`) |
| Dirty-pane confirmation before replacing/closing | `apps/web/src/layout/panes/usePanes.ts:212` (`ask`) |
| Legacy name search alias in JumpSheet | `apps/web/src/layout/destinations.ts:27` (`keywords`) |

---

## 3. Failure modes and invariants

| Area | Invariant / mitigation |
| --- | --- |
| Existing `nav_prefs` DB rows | Stored rows with `"folders"` in `section_order` never 500 or fail schema validation on `GET /api/me/nav-prefs` (`me.routes.ts:20` filters by `SECTIONS`). No DB migration needed. |
| Two sidebars on narrow desktops | `56 + leftShown + rightShown + 360 <= window.innerWidth` always holds. Clamping on window shrink never overwrites `localStorage`. |
| Unsaved text in a space file | Dropping a sidebar item onto the centre of a dirty pane (`"Replace"`) calls `ask([targetLeafId], ...)` before mutating; cancelling `LeaveDialog` leaves the layout unchanged. |
| Newcomer agent drag | Dragging an agent with no main chat (`NewAgentRow`) creates **nothing** during hover or cancelled drag. `useOpenAgentChat` runs only on a valid drop; if the target leaf vanished while the request was in flight, falls back to `open(threadId, "tab")`. |
| Swipe collision on phone | Right-edge swipe ignores touches starting inside `.pane__head`, `.phone-pairs`, `.phone-header__tabs` or while any `[aria-modal="true"]` is open, so pair-swiping and `NavDrawer` never fight `FilesDrawer`. |
| Tree menus & keyboard nav | `TreeView` drag ignores `.polvo-tree__actions`, `button`, `a`, `input`, activates only on mouse `button === 0` after `6 px`, and leaves `Arrow*`/`Enter`/`Space`/`Shift+F10`/right-click untouched. |
| Roster reorder | `Reorderable` calls `onDropOutside` only when released outside `<ul>`; drops inside `Roster` still reorder vertically; drops in dead space outside panes change nothing. |
| Legacy URLs | `/folders`, `/folders/:workspaceId`, `/folders/space` redirect to `"/"` and open Files; `/tabs/:tabId/files` opens Files and replaces to `/tabs/:tabId`; all dotted `/folders/...` file URLs keep working through `apps/api/src/static.ts`. |
| Keyboard shortcuts during drag | `useTabKeys` ignores `Alt+*` while `useDrag() !== null`. |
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

- **Goal:** Land all reusable UI primitives and pure layout/drag logic with zero visible change to the running app.
- **Files:**
  - `packages/ui/src/components/Drawer/{Drawer.tsx,Drawer.css,USAGE.md}`, `packages/ui/test/drawer.test.tsx`
  - `packages/ui/src/components/TreeView/{TreeView.tsx,TreeView.css,USAGE.md}`, `packages/ui/test/TreeView.test.tsx`
  - `apps/web/src/layout/{sidebarWidth.ts,SidebarHandle.tsx}`, `apps/web/src/layout/filesPanel.ts` (new)
  - `apps/web/src/layout/panes/{ops.ts,dragState.ts}`
  - `apps/web/test/{sidebar-width.test.ts,panes-ops.test.ts,panes-drag.test.tsx}` (additive unit cases)
- **Changes:**
  1. Add `side?: "start" | "end"` to `Drawer` (CSS, RTL, end-edge swipe-to-close).
  2. Add `draggable` + `onDragMove` / `onDrop` to `TreeView` (6 px mouse threshold, actions excluded, trailing click swallowed, Escape/blur cancel).
  3. Extend `sidebarWidth.ts` and `SidebarHandle.tsx` with `side`, `SidebarSpec`, `LEFT_SIDEBAR`, `RIGHT_FILES_SIDEBAR`, `STAGE_MIN = 360`, and `otherWidth` budget clamp; keep existing exports backwards-compatible. Add `filesPanel.ts` (`FILES_OPEN_KEY`, `FilesPanelContext`, `useFilesPanel`).
  4. Add `dropContent` to `panes/ops.ts` and generalize `dragState.ts` (`DragItem`, `Hover.leafId: string | null`, `Hover.word`) while keeping `TabStrip` and `PaneFrame` callers working.
- **Done-checks & tests:** `pnpm --filter @polvo/ui test`, `pnpm --filter @polvo/web exec vitest run test/sidebar-width.test.ts test/panes-ops.test.ts test/panes-drag.test.tsx test/panes-properties.test.ts`, then `pnpm check:changed`. Zero existing tests modified to weaken assertions.

### Step 2 — Workspace layout, right Files sidebar/drawer, `+` menu, and `/folders` cutover (Size: L · Builder: Ayan · Waits for: Step 1)

- **Goal:** Ship the new Workspace frame across desktop, tablet and phone, retire the Folders left-strip place, and replace the `+` folder drill-down with `"Or browse your files"`.
- **Files:**
  - `packages/shared/src/nav-prefs.ts`, `packages/shared/test/folder-files.test.ts`
  - `apps/api/test/contract/nav-prefs.test.ts`
  - `apps/web/src/mock/domains/navPrefs.ts`
  - `apps/web/src/layout/{places.ts,sidebars.tsx,Shell.tsx,layout.css,TopBar.tsx,topbar.css,NewChatMenu.tsx,NavDrawer.tsx,JumpSheet.tsx}`, `apps/web/src/layout/FilesDrawer.tsx` (new)
  - `apps/web/src/layout/panes/{EmptyPane.tsx,address.ts,useStage.ts,PhoneStage.tsx,phone-stage.css}`
  - `apps/web/src/routes/chat/Home.tsx`
  - `apps/web/src/routes/folders/{FoldersSidebar.tsx,folders-sidebar.css,index.tsx,FileScreen.tsx,SpaceFileScreen.tsx,ChatFileScreen.tsx,SpaceRootTree.tsx}`, replace `FoldersHome.tsx` with `FoldersRedirect.tsx`
  - Tests listed in section 5.2 (Step 2).
- **Changes:**
  1. Remove `"folders"` from `NAV_SECTION_IDS`, `PLACES`, `PLACE_SIDEBARS`; map `SEGMENTS.folders` and `SEGMENTS.tabs` to `"chats"`; rename `"Chats"` place label, `AREA_NAMES.home` and `Home` tab title to `"Workspace"`; add `"chats"` keyword in `JumpSheet`; left aside `aria-label="Agents"`.
  2. Wire the 4-column desktop grid (`.shell--files`), right `<aside className="shell__files" aria-label="Files">` with `SidebarHandle side="right"` and `FoldersPane`, continuous top band styling, and `TopBar` Files toggle button.
  3. Wire `FilesDrawer` for phone and tablet (`useFilesDrawerControl`, right-edge swipe, `Files` button in `.roster__bar` on phone `/` and in `PhoneHeader`, `onOpenFile` closing drawer on file pick).
  4. Replace `NewChatMenu`'s folder drill-down (and delete dead `.new-menu__*` CSS in `topbar.css`) with `"Or browse your files"` calling `filesPanel.openAndShow()`. Update `EmptyPane` to call `focusPane(leafId)` + `filesPanel.open()` (enabled on phone too).
  5. Replace `FoldersHome` with `FoldersRedirect` (opens Files, reveals `:workspaceId`, replaces to `"/"`); update `/tabs/:id/files` bookmark handling in `useKeepStage`; switch file-close / `PhoneStage.upOf` / `FileScreen` / `SpaceFileScreen` / `ChatFileScreen` / `SpaceRootTree` fallbacks from `"/folders"` to `"/"` (`back="/"` `backOn="phone"`).
- **Done-checks & tests:** `pnpm --filter @polvo/shared test`, `POLVO_TEST_DB=sqlite pnpm --filter @polvo/api exec vitest run test/contract/nav-prefs.test.ts`, targeted web tests (section 5.2), `pnpm check:changed`, plus full screenshot & `agent-browser` pass (section 5.3).

### Step 3 — Drag from sidebars into panes (Size: M · Builder: Ayan · Waits for: Step 1, Step 2)

- **Goal:** Enable dragging agents (left) and files (right) onto panes or the empty `/` stage to build mosaics of agents and files, and finish docs + changelog.
- **Files:**
  - `apps/web/src/layout/{Roster.tsx,AgentChatsFold.tsx,TabStrip.tsx,useTabKeys.ts}`
  - `apps/web/src/layout/panes/{usePanes.ts,TabStage.tsx,PaneFrame.tsx,DropPreview.tsx,panes.css}`
  - `apps/web/src/routes/folders/{FolderTree.tsx,SpaceRootTree.tsx}`
  - `apps/web/src/layout/DESIGN.md`, `changes/<issue>-workspace-files-sidebar.md`
  - `apps/web/test/{panes-drag.test.tsx,sidebar-drag.test.tsx}` (new)
- **Changes:**
  1. Wire `PaneActions.dropContent` in `usePanes.ts` (including `ask` dirty-pane guard on `"center"` replace and empty-stage `"tab"` open).
  2. Add `data-empty` / `data-grouped` on `PaneFrame`, update `DropPreview` to render `hover.word` (`"Swap"`, `"Open here"`, `"Replace"`) and render the whole-stage `"Open in new tab"` preview in `TabStage` / `Shell` when dropping onto `/`.
  3. Wire `onDragMove`, `onDropOutside` and composed `onLiftChange` on `Roster`'s `<Reorderable>` (desktop only; deferred `useOpenAgentChat` for `NewAgentRow`) and drag-out on `AgentChatsFold`'s `FoldRow`.
  4. Wire `draggable={e.kind === "file" && desktop}`, `onDragMove` and `onDrop` in `FolderTree` and `SpaceRootTree`.
  5. Guard `useTabKeys` while `useDrag() !== null`; update `apps/web/src/layout/DESIGN.md`; add changelog fragment.
- **Done-checks & tests:** `pnpm --filter @polvo/web exec vitest run test/panes-drag.test.tsx test/sidebar-drag.test.tsx test/panes-open-from-lists.test.tsx test/roster-fold.test.tsx test/folders-sidebar.test.tsx`, `pnpm check:changed`, and live `agent-browser` drag verification (section 5.3).

### Parallelism note

The steps run cleanly in order `1 → 2 → 3`. **Step 3 can optionally start in parallel with Step 2** right after Step 1 merges: their only overlapping file is `apps/web/src/routes/folders/SpaceRootTree.tsx` (Step 2 changes `onDeleted`/`onOpenFile`; Step 3 adds `draggable`/`onDragMove`/`onDrop`). However, live browser testing of dragging a file beside a chat requires Step 2's right sidebar, so Step 3 merges after Step 2.

---

## 5. Reviews, tests, screenshots and live-check plan

### 5.1 What Vero checks

| Step | Checks |
| --- | --- |
| 1 | `Drawer` `side="end"` in LTR and RTL, focus trap, Escape, scrim, right-swipe close. `TreeView` drag ignores `.polvo-tree__actions`, doesn't fire under 6 px, swallows post-drag click, leaves `Arrow*`/`Space`/`Enter`/`Shift+F10` intact. `sidebarWidth` never lets `56 + left + right + 360 > win`, right-side `ArrowLeft` widens / `ArrowRight` narrows. `dropContent` property-checked against all 7 `TabLayout` invariants and returns same object on no-op. |
| 2 | Zero DB migrations; `GET /api/me/nav-prefs` drops stale `"folders"` cleanly. Left strip has no Folders icon; Workspace is lit on `/`, `/chat/*`, `/folders/*`, `/tabs/*`; agents stay visible when clicking a file pane. Files sidebar is hidden on Review, Office, Automations, GitHub, Settings; clicking Files in `TopBar` from Review switches to Workspace with Files open. Both sidebars resize independently and respect `STAGE_MIN = 360`. Phone has Files button on `/` and `PhoneHeader`, right-edge swipe opens `FilesDrawer`, picking a file closes it, Back closes it, pair swipe doesn't collide. Tablet opens `FilesDrawer` as overlay without crushing the stage. `+` has no folder drill-down and opens Files via `"Or browse your files"`. `/folders`, `/folders/:id`, `/tabs/:id/files` redirect cleanly. Screenshots checked in light and dark at all widths, zero console/page errors. |
| 3 | Dragging an agent row (with or without a main chat) or a file row onto a pane edge splits on all 4 edges (`left`, `right`, `top`, `bottom`); onto an empty pane fills it (`"Open here"`); onto a filled group pane centre replaces it (`"Replace"`) and asks `LeaveDialog` if dirty; onto empty `/` stage opens a new tab. Cancelled drag on a newcomer agent makes zero `POST` requests. Roster vertical reorder (pointer and keyboard), agent right-click menu, and file tree `⋯` / Delete menus still pass every existing test. |

### 5.2 Existing tests that change + new tests

| Test file | Step | What changes |
| --- | --- | --- |
| `packages/ui/test/drawer.test.tsx`, `TreeView.test.tsx` | 1 | New cases for `Drawer side="end"` and `TreeView` drag props |
| `apps/web/test/sidebar-width.test.ts` | 1 | Add right-sidebar defaults, `STAGE_MIN` budget clamp, right-side key direction |
| `apps/web/test/panes-ops.test.ts`, `panes-properties.test.ts` | 1 | Add `dropContent` unit + invariant tests (all 4 edges, centre, `keep`, refusals) |
| `packages/shared/test/folder-files.test.ts` | 2 | Update `NAV_SECTION_IDS` assertion (no `"folders"`) |
| `apps/api/test/contract/nav-prefs.test.ts` | 2 | Replace `"saves the folders section"` with tolerant `GET` (stale `"folders"`) + `400` on `PUT` |
| `apps/web/test/shell.test.tsx`, `places-order.test.tsx`, `contextual-sidebar.test.tsx`, `shell-tabs.test.tsx` | 2 | `"Chats"` → `"Workspace"` link label, aside `aria-label="Agents"`, `"folders"` removed from strip/order expectations, right `"Files"` aside + resize assertions |
| `apps/web/test/phone-drawer.test.tsx`, `panes-phone.test.tsx`, `folders-sidebar.test.tsx` | 2 | Remove `"folders"` from `NavDrawer` strip; test `FilesDrawer` button, right-edge swipe, close-on-pick, Back close, and tablet overlay drawer |
| `apps/web/test/open-flows.test.tsx`, `panes-address.test.ts`, `shell-tabs-files.test.tsx`, `space-file-screen.test.tsx`, `panes-stage.test.tsx` | 2 | `+` menu `"Or browse your files"` (delete drill-down tests); `EmptyPane` opens Files sidebar without `/files` suffix; legacy `/tabs/:id/files` and `/folders` redirects; last file tab closes to `"/"` |
| `apps/web/test/panes-drag.test.tsx` + new `sidebar-drag.test.tsx` | 3 | Dragging agent rows, newcomer agents, fold rows, folder files and space files onto edges, empty panes, filled group centres (incl. dirty guard), plain tabs, empty `/` stage, and dead space; roster reorder & tree menus unchanged |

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
| `/` | Desktop: 4 columns (`strip | Agents | Workspace home | Files`) with one unbroken sunken top band. Tablet: 3 columns, no right column. Phone: Agents home with Files button in `.roster__bar`. |
| `/chat/0000000f-0000-4000-8000-000000000204` | Desktop: Zine Editor chat with Agents left AND Files right; hover vs active contrast on both sidebars and `TopBar` Files toggle. Phone: `PhoneHeader` with Files button. |
| `/folders/00000004-0000-4000-8000-000000000201/src/index.ts` | Desktop: File pane active, **Workspace** lit on strip, Agents still visible on left, `src/index.ts` highlighted in Files on right, no Back arrow. |
| `/folders/space/shared/INDEX.md` | Same for a space file (Edit/Save actions in bar, highlighted under `SpaceRootTree`). |
| `/review` and `/settings/general` | Desktop: Files right sidebar hidden; Settings keeps its own left sidebar. |

Interactive `agent-browser` checks (both themes, checking `console` and `errors`, ending with `agent-browser close`):
1. **Desktop `1280x800`:** toggle Files off/on via `TopBar` button (verify persistence across reload); drag left and right resize handles down to limits (verify stage never drops below `360px`); open `+` menu and click `"Or browse your files"`; split right into an empty pane and click `"Or browse your files"`; click Files from `/review` (lands in Workspace with Files open); navigate to `/folders` and `/tabs/<id>/files` (clean redirect).
2. **Desktop `1280x800` (Step 3):** drag an agent row onto a file pane's left edge, drag a file row onto a chat pane's bottom edge, drag a file onto an empty pane (`"Open here"`), drag a file onto a filled group pane's centre (`"Replace"`), drag a file onto empty `/` (`"Open in new tab"`), reorder two agents inside `Roster`, and open a file's `⋯` menu.
3. **Tablet `1024x768` & Phone `390x844`:** open `FilesDrawer` via Files button, expand a folder, pick a file (drawer closes, file pane opens), press Back after opening drawer without picking (drawer closes, stays on page).

---

## 6. Risks

1. **Top bar crowding at `1100–1279px` when both sidebars are open.** At `1100px` with `320 + 280` sidebars, `TopBar` is `444px` wide. Mitigation: keep `.shell-tabs` shrinking/scrolling cleanly (`min-width: 0`), hide `.stage-tools__count` when `.shell--files` is active under `1240px` (or container-query `.shell__bar`), and verify at `1100x800` in `agent-browser`.
2. **File-tree row dragging vs text selection or accidental drags.** Mitigation: `TreeView` already sets `user-select: none` on `.polvo-tree__row`, requires a `6 px` pointer move before activating, and ignores `.polvo-tree__actions`.
3. **Old browser tabs still loaded during rollout.** A tab loaded before upgrade that reorders the strip could `PUT` `"folders"` and get a 400 until refreshed. Acceptable for a single-owner self-hosted app; `GET` is fully tolerant.
4. **Tests referencing `"Chats"` and `/folders`.** About 12 web test files assert the old strip order, `"Chats"` aside label, or `/folders` landing path. Section 5.2 enumerates every one so Step 2 updates them cleanly without weakening coverage.

---

## 7. Questions only the owner can decide

Each has a starred recommendation (**★**) that the build uses unless changed.

**Q1. Should the Files right sidebar show only in Workspace, or on every place except Settings?** *(Step 2)*
- **(a) ★ Workspace only (`placeOf === "chats"`):** Workspace is `[Agents | Stage | Files]`; Review, Automations, Office, GitHub and Settings keep their full width. Clicking the Files toggle in the top bar from another place jumps to Workspace with Files open.
- **(b) Every place except Settings:** Files stays docked beside Review, GitHub and Office when toggled open (like the left Agents sidebar today), though picking a file still opens it in Workspace.

**Q2. On desktop, should the Files right sidebar start open or closed on a fresh browser?** *(Step 2)*
- **(a) ★ Open by default on desktop (`>= 1100px`), closed on tablet/phone:** Shows the full Workspace (`[Agents | Stage | Files]`) immediately; toggling off remembers the choice per device (`polvo.files.open`).
- **(b) Closed by default everywhere:** Maximum stage width until clicked open.

**Q3. Dropping a file or agent onto the centre of a pane that already has content:** *(Step 3)*
- **(a) ★ In a group, replace that pane's content (`"Replace"`, asking first if dirty); on a plain 1-pane tab, edges only:** Lets you swap files inside a mosaic without losing split ratios, while preventing an accidental wipe of a plain tab. Empty panes always fill (`"Open here"`).
- **(b) Edges only on all filled panes (empty panes still fill on centre):** Matches plain-tab dragging from the strip; zero chance of replacing a pane by mistake.

**Q4. Strip icon for Workspace and heading for the right sidebar:** *(Step 2)*
- **Workspace strip icon:** **(a) ★ Keep `ChatCircleIcon`** for now (familiar) vs **(b) switch to `SquaresFourIcon` / layout glyph** (reflects mosaics of agents + files).
- **Right sidebar heading:** **(a) ★ `"Files"`** (matches `"Or browse your files"` and stops colliding with Settings › `"Folders"`) vs **(b) keep `"Folders"`**.

### Defaults taken without asking (say if any is wrong)

- Internal `PlaceId` stays `"chats"` (zero DB migration, preserves saved strip orders); `"chats"` stays a search keyword for Workspace in `Ctrl+K`.
- Right sidebar default width `280px` (`min 220px`, `max 480px`), shared stage floor `360px` so both sidebars together never crush the stage.
- Tablet (`768–1099px`) opens Files as the same right-hand `FilesDrawer` overlay as phone, with no docked third column and no sidebar drag.
- Dragging an agent row opens its last-active chat (matching plain click) with `keep: true`; expanding the agent's fold lets you drag any specific chat.
- File pane URLs stay under `/folders/...` so `apps/api/src/static.ts` and existing bookmarks keep working.
