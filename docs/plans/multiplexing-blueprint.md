# Multiplexing (v0.5.5) — Architecture

- **Context scope:** `polvo-bot`, epic #496: #629 (up to 8 panes), #630 (tab groups on the server),
  #631 (open a file or an agent into a tab or a split), plus the epic's right-click menus and
  keyboard-first use. Read against `origin/v0.5.5` at `8a033972c` and the approved mockup on
  `docs/multiplexing-mockup` (`docs/design/multiplexing/index.html`, `notes.md`, `shots/`).
- **Decision:** the address bar keeps naming the content of the active pane, as it does today for
  a tab. What surrounds that pane (the tree of panes, the strip order, group names) is one layout
  document per user and space: cached in `localStorage`, stored on the server, last write wins.
- **Not a redesign.** Everything visible below is the mockup's. Where the mockup is silent or the
  real app differs from it, section 7 says so and section 8 asks the owner.

Design only: no product code is in this change.

## 0. What the code is today (read, not assumed)

| Fact | Where |
| --- | --- |
| The URL decides the stage; the open tabs are "only a memory" of ids, per browser, `polvo.tabs.v1.<spaceId>`, 12 at most, the oldest evicted | `apps/web/src/layout/tabs.ts` |
| A tab id is its content: a bare thread uuid, `file:<workspaceId>:<path>`, or `space:<handle>/<path>` | `routes/folders/urls.ts`, `spaceUrls.ts` |
| Arriving at a content URL opens its tab; closing the tab on screen navigates first and drops the tab when the move commits (`closesTab` in the navigation state) | `layout/useTabThreads.ts` (`useKeepTabs`, `useOpenChats`) |
| One routed screen on the stage, through `<Outlet/>`; the screen portals its controls to the end of the top bar (`BarSlot`); the phone has no top bar | `layout/Shell.tsx`, `layout/barSlot.tsx`, `layout/TopBar.tsx` |
| `ThreadFrame` already takes `threadId` as a prop. Its route couplings are `useParams` (the thin wrapper), `useSearchParams` (`?prs=open`), `useGoBack`, `PageScaffold` (document title, phone bar) and `BarContext` | `routes/chat/ThreadScreen.tsx` (1206 lines) |
| The file screens parse `useLocation().pathname`; the space file editor guards unsaved text with `useBlocker` on any pathname change and listens for Ctrl+S on `window` | `routes/folders/FileScreen.tsx`, `SpaceFileScreen.tsx`, `components/LeaveGuard.tsx` |
| A file's text is already syntax-highlighted: `FileViewer` renders `CodeView` (`lowlight`, loaded lazily) | `routes/folders/FileViewer.tsx`, `packages/ui/src/components/CodeView/` |
| Each running chat holds one `EventSource` | `api/sse.ts` (`subscribeRun`), `api/transport.ts` |
| Tab keys are `Alt+.`, `Alt+,`, `Alt+W`, on `event.code`, off while a dialog, menu or list is open | `layout/useTabKeys.ts` |
| Strip drag is `Reorderable` from `@polvo/ui`, on dnd-kit (mouse and touch sensors) | `layout/TabStrip.tsx`, `packages/ui/src/components/Reorderable/` |
| Per user and space UI state already has a home: landlord table `nav_prefs`, `GET/PUT /api/me/nav-prefs`, schema in `@polvo/shared`, a mock domain | `packages/db/src/repos/nav-prefs.ts`, `apps/api/src/modules/me/me.routes.ts`, `packages/shared/src/nav-prefs.ts`, `apps/web/src/mock/domains/navPrefs.ts` |
| Next free landlord migrations: Postgres `drizzle/landlord/0003_*`, SQLite `migrations/sqlite/landlord/0002_*` (check again when building) | `packages/db/` |
| The app shell is served for dotted file names only under `/folders/` (#719) | `apps/api/src/static.ts` (`FILE_ROUTE_PREFIX`) |
| `@polvo/ui` has no split view and no menu that opens at a point (`Menu` needs a trigger); `WindowTab` has no count, glyph or inline rename | `packages/ui/src/components/` |
| The jump sheet (Ctrl/Cmd+K) lists chats, automations and places; there is no route that finds a file by name (folders are read one directory at a time) | `layout/JumpSheet.tsx`, `api/folders.ts` |
| Nothing reads a file from a chat's working folder; the chat's changes are read as a diff (`GET /api/sessions/:id/diff`, one unified patch per file) | `apps/api/src/modules/sessions/sessions.routes.ts`, `packages/shared/src/sessions.ts` |

## 1. Shapes considered and trade-offs

The pane tree itself is not a choice: the mockup fixes an n-ary, sway-like tree (a split in the
parent's direction adds a sibling, a split across it nests). The choice is where the truth of
"what is on screen" lives, and where the layout is stored.

### Shape A (chosen): the address is the active pane; one layout document, local cache plus server

- **State.** One document per user and space: the tabs in strip order, each tab a tree of panes,
  each pane holding a content id or nothing. A plain tab is a tree of one pane; a group is a tree
  of two to eight. Plain tabs and groups are in the same document.
- **Truth.** The URL names the content of the active pane (`/chat/<id>`, a Folders file URL).
  Because a content is open in one place only (mockup decision 2), the content names its tab and
  its pane. An empty pane has no content, so it has its own address, `/tabs/<tabId>`. Since #799 a
  chat may also be open in several groups (once in each): then its URL names the pane too,
  `/chat/<id>?pane=<leafId>`, and a plain `/chat/<id>` goes to the tab on stage's, else the first.
- **Focus.** Focusing a pane is a navigation to its content (replace, so Back does not walk
  panes). Selecting a tab is a navigation to the content of its remembered pane (push, as today).
- **Keyboard and drag** call pure functions over the document, then navigate when the active
  content changed.
- **Storage.** `localStorage` holds the document as a cache, so the app draws at once and two
  windows of one browser stay in step as today. The server holds the same document per user and
  space. A write replaces the whole document: last write wins.
- **For it.** Every existing way in keeps working without a translation layer: sidebar rows,
  notification clicks, the jump sheet, links in messages, Back and "up", the sidebar's lit row,
  the live call's screen report. Deep links stay what they are. One store, one order, one
  one-place rule. The tree code is pure and tested without a browser.
- **Against.** The same content can never be in two panes without a new address part (question
  Q3). Whole-document last-write-wins can drop a change when two devices act within seconds of
  each other (bounded in 3.4; question Q13). Two addresses exist for one tab: its content when
  the active pane has one, `/tabs/<tabId>` when it is empty.

### Shape B (rejected): the layout is the address; groups in their own server rows

- **State.** Plain tabs stay per browser in `polvo.tabs.v1`. Each group is a server row
  (`tab_groups`: id, name, tree, sizes), last write wins per group, as the mockup notes sketch.
- **Truth.** The active tab and pane are client state, shown in the URL as
  `/tabs/<tabId>?pane=<leafId>` (or not shown at all).
- **For it.** Finer conflict rule (two devices editing different groups never collide). The same
  file could be in two panes. No content-to-place resolution.
- **Why rejected.**
  - Every entry point speaks content URLs today. With the layout as the address, each of them
    needs a translation ("this chat is pane X of group Y on this device"), and until the groups
    are read from the server a deep link to a group shows nothing.
  - Two stores for one strip. The one-place rule and the strip order span plain tabs (local) and
    groups (server), so a third thing has to hold the order, and "a group becomes a plain tab
    again" moves an item between stores.
  - Per-row last-write-wins needs tombstones, or a group closed on one device returns from the
    other.
  - Two truths (URL and store) for the active pane is the bug the current code avoids on purpose
    (`tabs.ts`: "The URL decides what is on screen").

### Smaller rejections

- **Keep every tab's panes mounted** (so switching tabs is instant): rejected. Up to 12 tabs of 8
  live chats is 96 mounted conversations and their streams. Only the tab on stage is mounted, as
  today; `scrollMemory` and drafts already carry a chat across a remount.
- **A column on `nav_prefs`** for the layout: rejected. The layout is written far more often than
  the sidebar order, would move with `polvo export-settings` to an install where its chats do not
  exist, and would share an optimistic cache and its rollback toast with the sidebar. A table of
  its own costs one migration pair and keeps both contracts simple.
- **HTML5 drag and drop** for panes (what the mockup's script uses): rejected. The strip is on
  dnd-kit already; one engine, with touch and keyboard handled the same way.

## 2. Frozen contracts and boundaries

Names, files and signatures in this section are fixed for the build. A step that needs to change
one changes this file first.

### 2.1 Content ids

A pane's content is a string, the grammar tabs already use, plus one new kind (step 13 only).

| Kind | Content id | URL | Built and parsed by |
| --- | --- | --- | --- |
| Chat | `<thread uuid>` | `/chat/<threadId>` | `layout/useTabThreads.ts` today |
| Folder file | `file:<workspaceId>:<path>` | `/folders/<workspaceId>/<path>` | `routes/folders/urls.ts` |
| Space file | `space:<handle>/<path>` | `/folders/space/<handle>/<path>` | `routes/folders/spaceUrls.ts` |
| A chat's change to one file (step 13) | `change:<threadId>:<folder>:<path>`, `<folder>` a workspace uuid or `-` for the chat's default folder | `/folders/chat/<threadId>/changes/<folder>/<path>` | new `routes/folders/changeUrls.ts` |
| Empty pane | `null` | `/tabs/<tabId>` | `layout/panes/address.ts` |

`layout/panes/address.ts` becomes the only place that turns a content id into a URL and back
(`urlOfContent`, `contentOfPath`); it calls the three existing parsers and moves `urlOfTab` and
`useActiveTabId`'s parsing out of `useTabThreads.ts`.

*Amended 2026-12-16 (step 2, built):* `contentOfPath` takes `location.pathname` only (a query or
hash is ignored) and returns null for a folder file whose folder id is not a uuid, as today's
`parseFileTabId` does; `.` and `..` segments name no content.

### 2.2 The layout document

Types in `packages/shared/src/tab-layout.ts` (zod is the source; the web imports the inferred
types). Exported from `packages/shared/src/index.ts`.

```ts
export const TAB_LAYOUT_VERSION = 2;          // v1 was the flat list in localStorage
export const MAX_TABS = 12;                   // moves here from apps/web/src/layout/tabs.ts
export const MAX_PANES = 8;
export const MAX_GROUP_NAME = 40;             // the mockup's rename input
export const MAX_CONTENT_ID = 1024;

export type PaneDir = "row" | "col";          // row: side by side. col: one above the other.

export interface PaneLeaf {
  t: "leaf";
  /** Unique in the document. 8 to 36 characters of [A-Za-z0-9_-]. */
  id: string;
  /** A content id (2.1), or null for an empty pane. */
  c: string | null;
}

export interface PaneSplit {
  t: "split";
  dir: PaneDir;
  /** 2 to 8 children. Never a split of the same `dir` as its parent (it is flattened). */
  kids: PaneNode[];
  /** One positive weight per child. The client writes them summing to 1, 4 decimals. */
  sizes: number[];
}

export type PaneNode = PaneLeaf | PaneSplit;

export interface LayoutTab {
  /** A uuid made in the browser (`crypto.randomUUID()`). Stable while the tab lives. */
  id: string;
  /** When it was last on stage (ms). Eviction and Alt+. with nothing selected. */
  at: number;
  root: PaneNode;
  /** The pane to show active when the tab is selected. Always a leaf of `root`. */
  focus: string;
  /** A name the owner typed. Null: the strip shows the automatic name. Null on a plain tab. */
  name: string | null;
}

export interface TabLayout {
  v: 2;
  /** Strip order. */
  tabs: LayoutTab[];
}
```

A split has no id: it is addressed by its path from the root (`[1, 0]`), which removes one
uniqueness rule. Zoom is not in the document (per device, per visit).

**Invariants** (checked by `tabLayoutSchema`'s refinements on the server, and restored by
`normaliseLayout` in the web when it reads a document):

1. At most `MAX_TABS` tabs; tab ids unique.
2. Each tree has 1 to `MAX_PANES` leaves; leaf ids unique in the whole document.
3. A split has at least 2 children and as many sizes; a child split has the other direction.
4. A content id is in at most one leaf of each tab (#799; it was one leaf of the document). Two
   plain tabs of one chat are allowed too; like any repeated content, each is addressed by its
   pane, `/chat/<id>?pane=<leafId>`.
5. `focus` is a leaf of its tab.
6. A tab of one leaf has `name: null` and a content (an empty plain tab does not exist).
7. Sizes are finite and greater than 0; names are trimmed, 1 to 40 characters.

`normaliseLayout` never throws: it collapses, flattens, drops the later duplicate of a content,
refocuses to the first leaf and closes empty plain tabs. A document it cannot read at all is an
empty layout. The server does not normalise; it answers 400.

**JSON Schema** (for reference and for the API docs; the zod schema must accept exactly this):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "polvo/tab-layout.v2",
  "type": "object",
  "additionalProperties": false,
  "required": ["v", "tabs"],
  "properties": {
    "v": { "const": 2 },
    "tabs": { "type": "array", "maxItems": 12, "items": { "$ref": "#/$defs/tab" } }
  },
  "$defs": {
    "tab": {
      "type": "object",
      "additionalProperties": false,
      "required": ["id", "at", "root", "focus", "name"],
      "properties": {
        "id": { "type": "string", "format": "uuid" },
        "at": { "type": "number", "minimum": 0 },
        "root": { "$ref": "#/$defs/node" },
        "focus": { "$ref": "#/$defs/leafId" },
        "name": { "type": ["string", "null"], "minLength": 1, "maxLength": 40 }
      }
    },
    "leafId": { "type": "string", "pattern": "^[A-Za-z0-9_-]{8,36}$" },
    "node": { "oneOf": [{ "$ref": "#/$defs/leaf" }, { "$ref": "#/$defs/split" }] },
    "leaf": {
      "type": "object",
      "additionalProperties": false,
      "required": ["t", "id", "c"],
      "properties": {
        "t": { "const": "leaf" },
        "id": { "$ref": "#/$defs/leafId" },
        "c": { "type": ["string", "null"], "minLength": 1, "maxLength": 1024 }
      }
    },
    "split": {
      "type": "object",
      "additionalProperties": false,
      "required": ["t", "dir", "kids", "sizes"],
      "properties": {
        "t": { "const": "split" },
        "dir": { "enum": ["row", "col"] },
        "kids": { "type": "array", "minItems": 2, "maxItems": 8, "items": { "$ref": "#/$defs/node" } },
        "sizes": { "type": "array", "minItems": 2, "maxItems": 8, "items": { "type": "number", "exclusiveMinimum": 0 } }
      }
    }
  }
}
```

The mockup's first screen ("Tabs refactor": Ayan beside `tabs.ts` over Vero) as a document:

```json
{
  "v": 2,
  "tabs": [
    {
      "id": "0b0e5f6e-3c1d-4a53-9a55-2f7f0f1f8a01",
      "at": 1797400000000,
      "name": "Tabs refactor",
      "focus": "p_ayan001",
      "root": {
        "t": "split", "dir": "row", "sizes": [0.5, 0.5],
        "kids": [
          { "t": "leaf", "id": "p_ayan001", "c": "5b1c2d3e-0000-4000-8000-00000000a001" },
          {
            "t": "split", "dir": "col", "sizes": [0.6, 0.4],
            "kids": [
              { "t": "leaf", "id": "p_file001", "c": "file:7c9d0e1f-0000-4000-8000-00000000b001:apps/web/src/layout/tabs.ts" },
              { "t": "leaf", "id": "p_vero001", "c": "5b1c2d3e-0000-4000-8000-00000000a002" }
            ]
          }
        ]
      }
    }
  ]
}
```

### 2.3 Pure functions (the web; no React, no DOM)

Folder `apps/web/src/layout/panes/`. Every function returns the same object when nothing changes
(the store's "do not write" test, as `tabs.ts` does today). The rules are the mockup script's
(`insertBeside`, `removeLeaf`, `open`, `drop`, `ungroup`, `closeLeaf`), named here so tests and
callers agree.

| File | Exports | Rule |
| --- | --- | --- |
| `tree.ts` | `leavesOf(node)`, `findLeaf(root, id)`, `whereIs(layout, content)`, `isGroup(tab)`, `normaliseLayout(raw)`, `migrateV1(tabs)` | Reading order is depth-first, the order phone pairs and "pane 2 of 3" use. `migrateV1` turns each v1 tab into a plain tab, keeping order and `at`. |
| `ops.ts` | `insertBeside(tab, leafId, zone, leaf)` | `zone`: `left \| right \| top \| bottom`. Parent of the same direction: the target gives the new sibling half its size. Else the target becomes a split of two halves. |
| | `removeLeaf(tab, leafId)` | A split left with one child is replaced by it; a child split now in its parent's direction is flattened, its sizes scaled into the parent's share. |
| | `openContent(layout, content, mode, at, { target, ids, roomFor })` | `mode`: `tab \| right \| below \| here`. `target` names the active pane (`Place`); with no `target` every mode opens as a new tab. Already open: focus it (`tab`), or move it (`right`, `below`, `here`); already in this tab: focus it. `right` and `below` on an empty active pane fill it. Refuses with a reason at 8 panes. *(Amended 2026-12-16: the frozen four-parameter form could not know the active pane.)* |
| | `splitEmpty(layout, tabId, leafId, dir)` | Adds an empty pane right or below and focuses it. |
| | `closeLeaf(layout, tabId, leafId)` | Last pane: the tab closes. One pane left: `name` becomes null (and the tab closes if that pane is empty). Focus goes to the pane that took the place, else the one before. |
| | `closeTab`, `closeOtherTabs`, `closeAllTabs`, `moveTab`, `reorderTabs`, `prune(layout, goneContents)` | As today's `tabs.ts`, over v2. `prune` removes a gone content's pane with `closeLeaf`. |
| | `dropLeaf(layout, source, target: Place, zone, opts)` | `target` is `{ tabId, leafId }` *(amended 2026-12-16, to keep to five parameters)*. `zone` adds `center`. Edge: the pane moves there. Centre: the two contents swap. A group's tab cannot be dropped into a group (reason). Source is `{ tabId }` (a plain tab) or `{ tabId, leafId }`. |
| | `swapLeaves(tab, a, b)`, `resize(tab, path, index, share)`, `renameGroup(tab, name)`, `ungroup(layout, tabId)`, `touch(layout, tabId, leafId, at)` | `resize` moves the border between child `index` and `index + 1`. `ungroup` puts one plain tab per non-empty pane in the group's place and returns an `OpResult`: past 12 tabs it evicts, and it can refuse with `nothing-to-evict` *(amended 2026-12-16)*. `touch` sets `focus` and `at`. |
| | `evict(layout, keepTabId)` | Over 12 tabs: closes the plain tab seen longest ago. Never a group, never `keepTabId`. Nothing to evict: the open is refused with a reason. |
| `geometry.ts` | `layoutRects(root)` | Each leaf's rectangle in the unit square, from the tree and its sizes. Feeds the strip glyph, the neighbour search and the size guard. |
| | `neighbour(rects, fromLeafId, dir)` | `dir`: `left \| right \| up \| down`. The mockup's rule: the nearest pane on that side, an overlapping one first. |
| | `roomToSplit(rect, stage, dir)` | False when a half would be under 240 px wide (`row`) or 150 px high (`col`). |
| | `pairsOf(root)` | Leaves two by two in reading order: the phone's pairs. |
| `address.ts` | `urlOfContent`, `contentOfPath`, `urlOfTab(tab)`, `placeOfPath(layout, pathname)` | `urlOfTab` is the focus pane's content URL, or `/tabs/<id>` when that pane is empty. `placeOfPath` returns `{ tabId, leafId } \| null`. |
| | `resolveArrival(layout, pathname, stageTabId, at)` | Section 2.5. |

A refusal is a value, not a throw: `{ layout, refused: "cap" | "no-room" | "group-in-group" |
"nothing-to-evict" | "bad-content" }`. `bad-content` (a content id over 1 024 characters, such as
a deep path) reads "This cannot open in a tab." *(added 2026-12-16)*. The words shown are in `layout/panes/words.ts`, taken from the mockup's
toasts ("8 panes is the limit for one group. Close one first, or zoom the one you need
(Alt+F).").

*Amended 2026-12-16 (what step 2 built; the code in `layout/panes/` is the reference):*

- Every op that makes an id takes an optional `IdSource` last (`randomIds` by default), so tests
  are deterministic.
- `normaliseLayout(raw)` never throws and returns the same object when the document is already
  valid. It checks each rebuilt tab with the shared schema on its own and drops only a refused
  tab. It reads at most `MAX_TABS` x 4 tab entries and 200 nodes per tab. It is silent: it returns
  only the layout, so the store (step 9) must compare tab ids and contents going in and coming
  out, and tell the owner once on load.
- The ops give no "took you there" or "already here" signal. A caller that wants those toasts
  calls `whereIs(layout, content)` first and compares it with where the content lands.

### 2.4 The store and its hooks (the web)

`apps/web/src/layout/panes/store.ts` replaces the store half of `layout/tabs.ts` (the file is
deleted when its last importer moves; its tests move to `test/panes-*.test.ts`).

- **Key:** `polvo.tabs.v2.<spaceId>`. Value: `{ v: 2, rev: number | null, dirty: boolean, tabs: LayoutTab[] }`.
  `rev` is the server revision the cache was last equal to (null: never synced); `dirty` is true
  while a local change has not reached the server.
- **First read with no v2 key:** `migrateV1` over `polvo.tabs.v1.<spaceId>` (which itself still
  migrates `polvo.chatTabs.*`). The v1 key is left in place for this release, so a rollback to
  0.5.4 finds its tabs; a later release deletes it.
- **Same shape as today:** `useSyncExternalStore`, a parsed-value cache keyed by the raw string,
  the `storage` event for other windows, and mutators that read the stored value and write at once
  (`change(fn)`), so a close followed by a navigation in one handler sees the closed layout.
- **Per device, never stored on the server:** zoom (`layout/panes/zoom.ts`, in memory, per tab),
  drafts (`routes/chat/drafts.ts`, unchanged), scroll (`routes/chat/scrollMemory.ts`, unchanged),
  the File or Changes choice of a pane.

Hooks, in `layout/panes/useStage.ts` (replaces `useOpenChats`, `useKeepTabs`, `useActiveTabId`;
`describeTab`, `describeFileTab`, `describeSpaceTab` and `useTabThreads` stay in
`useTabThreads.ts` and take a content id):

```ts
export interface Stage {
  tabs: readonly StageTab[];            // strip order; each with its panes described (OpenChat per pane)
  activeTab: StageTab | null;           // from the URL
  activeLeafId: string | null;          // from the URL
  zoomedLeafId: string | null;
  // Every action applies one pure op, writes, then navigates when the active content changed.
  selectTab(tabId: string): void;                       // push (phone: replace)
  focusPane(leafId: string): void;                      // replace
  focusNeighbour(dir: Dir): void;
  open(content: string, mode: "tab" | "right" | "below" | "here", hereLeafId?: string): void;
  split(dir: PaneDir, leafId?: string): void;           // an empty pane beside leafId, or the active one
  closePane(leafId?: string): void;                     // asks first when the pane holds unsaved text
  closeTab(tabId: string): void;
  closeOthers(tabId: string): void;
  closeAll(): void;
  swapWithNeighbour(dir: Dir): void;
  drop(source: DragSource, targetLeafId: string, zone: Zone): void;
  resize(path: readonly number[], index: number, share: number): void;   // one write, on pointer up
  rename(tabId: string, name: string): void;
  ungroup(tabId: string): void;                         // a refusal (nothing-to-evict) shows its toast
  toggleZoom(leafId?: string): void;
  reorder(tabIds: readonly string[]): void;
}
export function useStage(): Stage;
export function useKeepStage(): void;   // mounted once by the shell: arrive, prune, sync
```

A refused action shows its sentence as a toast and changes nothing.

### 2.5 Addresses, focus and deep links

**Routes.** One pathless layout route owns the stage for every address that is a pane's content.
A layout route stays mounted while the address moves between its children, so moving focus from
a chat pane to a file pane never remounts the panes.

```tsx
// apps/web/src/layout/panes/index.tsx, spread into router.tsx in place of the three screens
export const stageRoutes: RouteObject[] = [
  {
    element: <TabStage />,
    children: [
      { path: "chat/:threadId" },
      { path: "folders/space/*" },
      { path: "folders/:workspaceId/*" },
      { path: "folders/chat/:threadId/changes/*" },   // step 13
      { path: "tabs/:tabId" },
      { path: "tabs/:tabId/files" },
    ],
  },
];
```

`routes/chat/index.tsx` and `routes/folders/index.tsx` drop those paths and export the pane
components instead. Unchanged, and still full-stage routed screens: `/` (Home),
`/chat/:threadId/work/:sessionId`, `/chats/:agentId`, `/folders`, `/folders/space`,
`/folders/:workspaceId`, `/folders/chat/:threadId/:attachmentId`, and every other place. On
those the strip shows no selected tab, as today (the work screen keeps its chat's tab selected,
as today).

**What an address means** (`resolveArrival`, run in a layout effect on each location, the
`useKeepTabs` pattern):

| Address | The content is... | Result |
| --- | --- | --- |
| A content URL | open in some pane | That tab is on stage with that pane active. `touch` updates `focus` and `at`. No other write. |
| | not open, and the tab on stage just before this navigation has an empty active pane | It fills that pane (the mockup's "Who do you need?" and "Or browse your files"). |
| | not open, otherwise | A new plain tab at the end; `evict` if over 12. |
| `/tabs/<tabId>` | tab exists, its focus pane is empty | That tab on stage, the empty pane active. |
| | tab exists, its focus pane has a content | Replace with that content's URL. |
| | no such tab (another device closed it, an old link) | Replace with `/`. |
| `/tabs/<tabId>/files` | as `/tabs/<tabId>` | The same stage, with the Folders sidebar beside it (`places.ts`: this path belongs to the Folders place). A file picked there is a content URL, which fills the empty pane by the rule above. |

"The tab on stage just before this navigation" is a ref the keeper holds (as `arrived` does
today), not the most recently used tab: an empty pane left behind an hour ago in another tab is
not filled by a later click.

**History.** A tab switch pushes (phone: replaces), as row 5 of the chat shell design. A focus
move inside a tab, a fill of an empty pane and a close replace. Back never walks through panes.

**Deep links and reload.** `/chat/<id>` on any device shows the chat inside its group when the
layout says so, alone otherwise. The layout comes from the local cache first, so a reload draws
the group without waiting for the server; on a device with no cache the chat shows alone for one
frame and joins its group when the server's document arrives.

**Dotted file names (#719).** `apps/api/src/static.ts` serves the app shell for a path with a file
extension only under `/folders/`. Folder and space file addresses are unchanged, so they keep the
fix. The one new address that ends in a file name (a chat's change, step 13) is placed under
`/folders/chat/` for that reason; `/tabs/<uuid>` has no dot. Any later route that ends in a file
name must live under `/folders/` or extend `FILE_ROUTE_PREFIX` with a regression test in
`apps/api/test`.

**Sidebar and places.** `subjectOf` keeps reading the URL, so the lit sidebar row follows the
active pane without new code. `useIsActiveContent` is not needed.

### 2.6 Screens as panes

The three screens stop reading the route and take props. They render inside the router (links
and `useNavigate` keep working); only their identity and their chrome change.

```ts
// apps/web/src/layout/panes/paneContext.ts
export interface PaneInfo {
  tabId: string;
  leafId: string;
  /** This pane has the keyboard and the address. */
  active: boolean;
  /** The tab has more than one pane: the host draws a pane header. */
  grouped: boolean;
  /** On screen now (false for a pane hidden by zoom). */
  shown: boolean;
}
export const PaneContext: React.Context<PaneInfo | null>;   // null: a routed screen, as today
export function usePaneDirty(dirty: boolean, description: string): void;
```

| Component | From | Props |
| --- | --- | --- |
| `ChatPane` | `ThreadScreen` (the wrapper), `ThreadFrame` unchanged in substance | `threadId` |
| `FilePane` | `FileScreen` → `FolderFile` | `workspaceId`, `path` |
| `SpaceFilePane` | `SpaceFileScreen` → `SpaceFile` | `path` |
| `EmptyPane` | new, in `layout/panes/`; the agent grid is extracted from `routes/chat/Home.tsx` | `leafId` |
| `ChangePane` | new (step 13), `routes/folders/` | `threadId`, `folder`, `path` |

Rules every pane screen keeps (Vero checks each):

1. **Identity from props.** No `useParams`, `useLocation().pathname` or `useSearchParams` for who
   the screen is. `?prs=open` is read by `TabStage` and passed to the active chat pane only.
2. **Chrome by context.** `BarContext` renders only when `active` (the top bar's end shows the
   active pane's controls). `PageScaffold` sets the document title and the live call's screen
   name only when `active` or outside a pane; its bar shows only on a phone in a plain tab.
3. **Window-level listeners act only when `active`:** `SpaceFileScreen`'s Ctrl+S,
   `SetupPanel`'s captured keydown.
4. **Reading.** A chat is marked read when its end is in view and the pane is `shown`
   (`usePageVisible() && pane.shown`): a pane hidden by zoom does not mark itself read.
5. **Unsaved text.** A pane screen calls `usePaneDirty` and does not render `LeaveGuard`.
   `TabStage` holds the one `useBlocker`: it asks when the next location is not a pane of the tab
   on stage and that tab holds a dirty pane. `closePane`, `closeTab`, `closeOthers`, `closeAll`
   and `ungroup` ask through the same dialog (`LeaveDialog`) before they apply. Moving focus
   between panes of one tab never asks. `LeaveGuard` stays for routed screens.
6. **No fixed DOM ids** inside a pane screen (`useId`), since a screen can now be on the page
   several times.
7. **One composer per chat pane**, with its own draft; under 420 px wide it is one compact line,
   by a container query on the pane (no JavaScript).

`TabStage` renders the tab on stage: a plain tab as its one pane with no header (as today); a
group as the tree through `SplitView`, each pane in a `PaneFrame` (the 34 px header: media, name,
detail, working or needs-you mark, then Split right, Split below, Zoom, Close; the active pane
has the paper header, ink title and a 2 px ink rule on top, the others the sunken band tone).
With a pane zoomed, the other panes stay mounted and hidden, and a line reads "Zoomed · pane 2 of
3" with "Show all". Only the tab on stage is mounted.

### 2.7 `@polvo/ui` additions

No raw controls in the app: these go in the kit first, each with `USAGE.md` and tests.

| Component | Contract |
| --- | --- |
| `SplitView` | `{ dir, sizes, children, onResize(index, share), minPx?: { row: 200, col: 120 }, label }`. A flex row or column of cells with a `role="separator"` divider between them (`aria-orientation`, `aria-valuenow`). Pointer drag previews through inline style and calls `onResize` once, on release (the `SidebarHandle` pattern). Keyboard resize is kept *(owner decision 2026-12-16)*: Arrow keys move the divider 16 px, 64 px with Shift, Home and End go to the ends (the mockup said "Not built"). |
| `ContextMenu` | `{ open, point: { x, y }, onClose, children, "aria-label" }`. `Menu`'s panel (`role="menu"`, arrows, Home, End, Escape) placed at a point and kept inside the window. Built on `Popover`'s internals; `MenuItem` gains an optional `shortcut` shown at the end ("Alt+W"). |
| `WindowTab` | New optional props: `count?: number` (the pane count chip), `editing?: boolean` with `onRename?(name: string \| null)` (an input in place of the label; Enter or blur keeps, Escape cancels), and `onContextMenu` passed through. The group glyph goes in the existing `media` slot. |
| `Reorderable` | New optional `onDragMove?(id, point)` and `onDropOutside?(id, point)`: called while a carried item's pointer is outside the list's box. The list does not reorder on a drop outside. |
| `PaneGlyph` | `{ rects, active: string[], size }`: the layout drawn small (20 × 16), the active pane solid, the rest at 38% (the mockup's `glyph`). Colour through `currentColor`. |

### 2.8 Server: `tab_layouts` and `/api/me/tab-layout` (#630)

**Table** (landlord, beside `nav_prefs`; one row per user and space).

Postgres, `packages/db/drizzle/landlord/0003_tab_layouts.sql` (plus its `meta/_journal.json`
entry):

```sql
CREATE TABLE "tab_layouts" (
	"user_id" text NOT NULL,
	"space_id" uuid NOT NULL,
	"layout" jsonb NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tab_layouts_user_id_space_id_pk" PRIMARY KEY("user_id","space_id")
);
--> statement-breakpoint
ALTER TABLE "tab_layouts" ADD CONSTRAINT "tab_layouts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tab_layouts" ADD CONSTRAINT "tab_layouts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tab_layouts_space_idx" ON "tab_layouts" USING btree ("space_id");
```

SQLite, `packages/db/migrations/sqlite/landlord/0002_tab_layouts.sql`:

```sql
CREATE TABLE tab_layouts (
  user_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  layout TEXT NOT NULL,
  rev INTEGER DEFAULT 1 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  CONSTRAINT tab_layouts_user_id_space_id_pk PRIMARY KEY (user_id, space_id),
  CONSTRAINT tab_layouts_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
  CONSTRAINT tab_layouts_space_id_spaces_id_fk FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
) STRICT;

CREATE INDEX tab_layouts_space_idx ON tab_layouts (space_id);
```

- **Repository** `packages/db/src/repos/tab-layouts.ts`, mirroring `nav-prefs.ts`:
  `getTabLayout(db, userId, spaceId): Promise<{ layout: unknown; rev: number; updatedAt: Date } | null>`
  and `putTabLayout(db, userId, spaceId, layout): Promise<{ rev: number; updatedAt: Date }>`, one
  statement: `INSERT ... ON CONFLICT (user_id, space_id) DO UPDATE SET layout = excluded.layout,
  rev = tab_layouts.rev + 1, updated_at = excluded.updated_at RETURNING rev, updated_at`.
- **Settings export:** `tab_layouts` goes in `SETTINGS_TABLES.landlord.excluded` with the reason
  "open tabs and panes: working state, and its chats do not exist on another install".
- **README:** one row in `packages/db/README.md`'s landlord table list.

**Wire shapes** (`packages/shared/src/tab-layout.ts`):

```ts
export const tabLayoutDtoSchema = z.object({
  /** 0 when this user never saved a layout in this space. */
  rev: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  layout: tabLayoutSchema.nullable(),
});
export const tabLayoutPutSchema = z.object({ layout: tabLayoutSchema }).strict();
```

**Routes** (`apps/api/src/modules/me/tab-layout.routes.ts`, exporting `tabLayoutRoutes(app, ctx)`,
registered in `app.ts`; user and space from the session and the guard, never from the body, as
`me.routes.ts`):

| Route | Answer |
| --- | --- |
| `GET /api/me/tab-layout` | 200 `tabLayoutDtoSchema`. No row: `{ rev: 0, updatedAt: null, layout: null }`. A stored document the schema no longer accepts: the same empty answer (the client then pushes its own). |
| `PUT /api/me/tab-layout` | Body `tabLayoutPutSchema`. Replaces the row whole, without a precondition: **last write wins**. 200 `{ rev, updatedAt, layout }`. 400 `validation` for a document that breaks 2.2 (too many tabs or panes, a duplicate content, a bad tree). |

The server stores what it is given. It does not check that a chat or a file exists (the client
prunes on 404, as today) and does not look inside content ids beyond their length. `rev` is in
the contract now so that a conditional write (`baseRev`, answering 409) can be added later
without a new column or a new route (question Q13).

**Mock:** `apps/web/src/mock/domains/tabLayout.ts`, the same two routes over a `tabLayout` table
keyed by space, validating with the shared schema; a fixture layout for the screenshots (section
5). **Client:** `apps/web/src/api/tabLayout.ts` (`getTabLayout`, `putTabLayout`).

### 2.9 Sync: how the server relates to `localStorage`

`apps/web/src/layout/panes/sync.ts`, driven by `useKeepStage`. The interface never waits for the
server.

| Moment | Rule |
| --- | --- |
| Boot | Draw from the cache. Then `GET`. |
| A `GET` answers | Cache `dirty`: push the cache (the local change is the later write). Else `rev` differs from the cache's: adopt the server's document (`normaliseLayout`, write the cache with its `rev`). Else nothing. |
| First run after the upgrade | No v2 cache and the server answers `rev: 0`: migrate v1, mark dirty, push. No v2 cache and the server has a document: adopt it; the v1 tabs of this browser are not merged in. |
| A local change | Write the cache at once with `dirty: true`; push 400 ms after the last change (one request in flight; a change during it sends again after). On success store the answer's `rev`, clear `dirty`. |
| A push fails | Stay dirty; retry on the next change, on focus, and after 5 s, 15 s, 60 s. No toast: nothing the owner did was lost on this device. |
| The window comes back into view or gains focus; every 20 s while in view | `GET`, by the rule above. |
| `pagehide` with `dirty` | One `fetch` with `keepalive: true`. |
| Another window of this browser writes | The `storage` event, as today. Only the window that made the change pushes. |
| A document adopted from the server does not hold the content on screen | It is added back as a plain tab at the end (a local change), as `useKeepTabs` does today for another window. Adopting never navigates. |

**What last-write-wins means here, stated plainly.** Two devices open on the same space, each
changing the layout within the same 20 seconds: the device that writes second replaces the
other's change, including a tab the other device closed (it comes back) or opened (it goes).
One device at a time, or two devices minutes apart, lose nothing. The contract test in
`apps/api/test/contract/tab-layout.test.ts` shows it: two `PUT`s from one user, then a `GET`
that returns the second with `rev` 2; a second user and a second space are not touched.

**What a smaller device writes.** A phone or tablet reads the same tree and shows fewer panes. It
writes focus, closes and tab opens like any device; it never rewrites a tree's shape or sizes
because of its width.

The protocol itself (identities, the answer table, batches of saves, refusals, the cases no client can tell apart) is in `docs/plans/tab-sync-protocol.md`.

**How the sync is tested.** Every test run (CI, `pnpm test`) covers it in about 2 s: the behaviour
and named regression tests in `apps/web/test/panes-sync.test.ts` (with two tabs of one browser on a
slow network, and 20 fixed fuzz seeds), the store's rules in `panes-store.test.ts`, and the model
check in `panes-sync-model.test.ts` at small depths (3 for one window, 2 for two). Two opt-in
scripts go further; run both after any change to `layout/panes/sync.ts` or `store.ts`:
`pnpm --filter @polvo/web test:sync-model` (the model at its full depths, 7 and 6 for one window,
5 for two, and 3 000 fuzz seeds; several minutes) and `pnpm --filter @polvo/web test:sync-mutants`
(breaks each rule of the sync in turn; every mutant must be caught; add one for a new rule).

### 2.10 Keyboard map

Handled once at the shell (`layout/useTabKeys.ts`, extended), on `event.code`, with Alt alone (or
Alt+Shift where shown), never while a dialog, sheet, menu or list is open (`somethingOpen`), and
working with the caret in the message box. Tablet and desktop only.

| Keys | Action | Notes |
| --- | --- | --- |
| `Alt+←/→/↑/↓`, `Alt+H/J/K/L` | Focus the pane in that direction | Only in a group. In a plain tab the keys keep their browser meaning. |
| `Alt+Shift+←/→/↑/↓` | Swap the active pane with that neighbour; focus follows | Contents swap; sizes stay with the places. |
| `Alt+\` | Split right | An empty pane to the right of the active one. |
| `Alt+-` | Split below | |
| `Alt+F` | Zoom the active pane, or show all | Groups only. `Escape` also leaves zoom when nothing else took the key. |
| `Alt+W` | Close the active pane; in a plain tab, the tab | Today's close-tab key, now pane-first. |
| `Alt+R` | Rename the group | Groups only. |
| `Alt+1` … `Alt+9` | Go to that tab | The ninth tab, not "the last". |
| `Alt+.`, `Alt+,` | Next, previous tab | Unchanged. |
| `Ctrl/Cmd+K` | Open anything | In the list: `Enter` new tab, `Ctrl/Cmd+Enter` split right, `Shift+Enter` split below. |
| On the "Where?" step of "+" (if kept, Q1) | `Enter` tab, `R` right, `B` below | |
| On a focused tab | `F2` or double-click renames a group; `Shift+F10` or the menu key opens its menu | The strip's arrows, Home, End, Delete stay as `WindowTabs` has them. |

Not in this release (mockup: "Not built"): resize by key, tabbed or stacked containers.

### 2.11 Menus

Words and order are the mockup's (`shots/02`, `shots/19`, `shots/20`). Both use `ContextMenu`.

**Tab menu** (right-click a tab, or the menu key on it):

| Item | Shortcut shown | When |
| --- | --- | --- |
| Close tab / Close group | Alt+W | Always. "Group" when the tab has more than one pane. |
| Close other tabs | | Disabled with one tab. |
| — | | |
| Split right | Alt+\ | Not on a phone. Disabled at 8 panes. Acts on the tab's focus pane, and selects the tab. |
| Split below | Alt+- | Same. |
| — | | Groups only, below. |
| Rename group | Alt+R | |
| Ungroup into tabs | | |

**Pane menu** (right-click in a pane's body: a conversation or a file; tablet and desktop). It
first makes that pane active.

| Item | Shortcut shown | When |
| --- | --- | --- |
| Copy | Ctrl+C (⌘C on a Mac) | Only with text selected; copies the selection. Then a separator. |
| Close pane | Alt+W | Only in a group. |
| Close group / Close tab | Alt+W when "Close pane" is absent | |
| Close other tabs | | Disabled with one tab. |
| — | | |
| Split right / Split below | Alt+\ / Alt+- | On this pane. Disabled at 8 panes. |
| — | | Groups only, below. |
| Rename group / Ungroup into tabs | Alt+R | |

The browser's own menu is kept inside the message box and every text field (cut, copy, paste,
spelling), as the mockup says, and also on a link, a picture, a video and an embedded page (open
in a new browser tab, copy the address, save): the mockup does not show those cases, and taking
that menu away would remove things the owner uses (see 7).

**Top bar.** After the strip: "+" (New tab) and a search button (Open anything, Ctrl+K). At the
far end, when a tab is on stage: "3 of 8 panes" (groups only), Split right, Split below, then the
active pane's own controls (2.6 rule 2). The "⌄" Open chats menu stays (the mockup does not draw
it; removing it is not asked for).

**Group tab.** The layout glyph, the name (typed, or automatic: "Ayan + tabs.ts", "Ayan, Vero
+2"), the pane count, and at the end the worst state inside: needs you, then failed, then
working, then the unread total (the mockup lists three; "failed" exists in the app and sits
second). Its tooltip: "<name> · group of 3 · double-click to rename · right-click for more".

### 2.12 Opening things (#631)

| Door | Behaviour |
| --- | --- |
| "+" in the top bar | "New chat with": the agents (a pick starts a new chat, as today), then "Open a file": the folders, one level at a time with a back arrow (`useFolderTree`, read as it is opened). Each row opens in a new tab on click and has two small buttons, Split right and Split below (or the "Where?" step: Q1). |
| Empty pane | "Who do you need?": the team grid from Home, each agent opening its main chat in this pane; "Or browse your files" goes to `/tabs/<tabId>/files`. |
| Sidebar row, Folders tree, any link, a notification | A plain navigation to the content URL; `resolveArrival` decides (2.5). No call site changes. |
| Open anything (Ctrl/Cmd+K) | The jump sheet with the three Enter variants on chats; a row already open shows "open". Files by name: see 7 and Q15. |
| Tab menu, pane menu, pane header, top bar buttons, keys | An empty pane right or below. |
| Drag a plain tab onto a pane | An edge splits there with that tab's content. |
| Drag a pane header onto a pane | An edge moves it there; the centre swaps the two. |
| "Open beside" on a chat's "Edited file" row | The change opens to the right of that chat (step 13). |

A file pane is today's file screen: `FileViewer` with `CodeView`, so text is highlighted now.

### 2.13 Phone and tablet

Phone (under 768 px), as the mockup's phone view:

- The header of a tab address is: Up (to the chat list, never through pairs), the tab strip
  (scrolls sideways; a group is one tab, its glyph showing the pair on screen), and at the end the
  tabs button with the count (today's `OpenChatsButton`; its menu lists tabs and closes them).
- A plain tab fills the screen under that header.
- A group shows two panes at a time, upper and lower half, each with a pane header (media, name,
  detail, mark, Full height, Close). More than two panes go in pairs in reading order
  (`pairsOf`); the pairs are a second row of tabs under the header, labelled with names when
  there are one or two pairs and faces only from three. Tap a pair, or swipe sideways across that
  row or a pane header (50 px, mostly horizontal), to go to the next or previous; after the last
  comes the first. An odd pane out has the full height.
- "Full height" shows one pane alone; again shows both. While a message box in a half has the
  focus, that half has the full height (the mockup leaves this "to settle in the build": this is
  the rule to build and try on a device).
- A phone does not split: no split items, no drag, no Alt keys. "Open beside" opens a plain tab
  (Q9). Only the two panes on screen are mounted.
- The phone writes focus and closes, never a tree's shape (2.9).

*Owner decision 2026-12-16:* the phone layout is two layers of tabs, and the build is exactly the
mockup's phone view. Layer 1 is the open-tabs strip, a group being one tab. Layer 2 exists only
inside a group and lists its panes: in the mockup as pairs, two panes per second-row tab, an odd
pane out at full height. Up never walks pairs.

Tablet (768 to 1099 px): not in the mockup beyond "two panes at most". Built as the phone's
pairs laid side by side, with no splitting, until the owner says otherwise (Q17).

## 3. Failure modes and invariants

| Area | Rule |
| --- | --- |
| Ownership | The layout document has one owner on a device: `store.ts`. Components never write `localStorage` or call the API for it. The server row has one writer: `PUT /api/me/tab-layout`. |
| One truth for "active" | The URL. `focus` in the document is only what to show when a tab is selected. Adopting a server document never navigates. |
| Idempotency | Every pure op returns the same object when nothing changes; the store does not write then. `PUT` is a whole replace: sending it twice leaves the same row (only `rev` moves). The migrations create one table and are safe on both backends. |
| Unreadable data | Local: `normaliseLayout` repairs or empties; never a crash, never a blank stage. Server: a row the schema rejects reads as "no layout". |
| Trust edge | The body is validated by the shared schema at the route. Content ids are opaque strings to the server; no path or id in them is used to read anything server-side. User and space come from the session. One user's layout is never readable by another member of the space. |
| Gone things | A chat that answers 404, an archived chat off screen, a file whose folder is no longer listed, a space file whose root is gone: its pane closes through `prune` (the tab too when it was the last pane). The "seen gone" memory stays so arriving again does not reopen it. |
| Unsaved text | No pane with unsaved text is unmounted without the question, whichever door was used (close pane, close tab, close others, close all, ungroup, leaving the tab). Focus moves inside a tab never ask. |
| Closing | Closing a pane, a tab or a group never stops an agent, archives a chat or deletes a draft. |
| Limits | 12 tabs, 8 panes per tab, enforced in the ops (with a sentence) and in the server schema. A group is never evicted. |
| Streams | Eight chats can each hold an event stream. Over HTTP/1.1 a browser allows six connections to one host, and every other request would wait behind them (section 6, risk 2; step 14). |
| Must not break | Plain tabs look and behave as today (no pane header, same keys, same close rules, rows 5 and 7 to 11 of the chat shell design). The phone's Up never loops. `Alt+.`/`Alt+,`. The live call bar and screen report. The v1 key survives for a rollback. |

## 4. Implementation steps

Sizes: S is under a day of one run and fully specified here; M is one focused run; L is the risky
one and gets the strongest builder and the first review. "Mini" takes S steps, "Ayan" M and L.
Every pull request targets `v0.5.5`, carries its `changes/<issue>-<slug>.md` when the owner would
notice it, and is merged by the owner.

| # | Step | Size | Who | Depends on | Issue |
| --- | --- | --- | --- | --- | --- |
| 1 | Shared contract: `packages/shared/src/tab-layout.ts` (types, zod with the 2.2 refinements, constants), export, unit tests for every invariant | S | Mini | none | #630 |
| 2 | Pure model: `layout/panes/{tree,ops,geometry,address,words}.ts` and tests (each row of 2.3, the mockup's cases: a sibling split, a nested split, flatten on close, group becomes a tab, one place, cap, eviction) | M | Ayan | 1 | #629 |
| 3 | Database: the two migrations, `repos/tab-layouts.ts`, `SETTINGS_TABLES`, README row, `packages/db/test/tab-layouts.test.ts` | S | Mini | none | #630 |
| 4 | API and mock: `me/tab-layout.routes.ts`, `app.ts`, `apps/api/test/contract/tab-layout.test.ts` (the last-write-wins test, two users, two spaces, the 400s), `mock/domains/tabLayout.ts`, `api/tabLayout.ts` | S | Mini | 1, 3 | #630 |
| 5 | Kit, menu at a point: `ContextMenu`, `MenuItem` `shortcut` | S | Mini | none | #496 |
| 6 | Kit, tabs: `WindowTab` `count`, `editing`/`onRename`; `PaneGlyph` | S | Mini | none | #629 |
| 7 | Kit, split and drag: `SplitView`; `Reorderable` `onDragMove`/`onDropOutside` | M | Ayan | none | #629 |
| 8 | **Screens as panes** (2.6): `PaneContext`, `usePaneDirty`, `ChatPane`, `FilePane`, `SpaceFilePane`, `TabStage` showing one pane, `stageRoutes` in `router.tsx`, `PageScaffold` and `BarContext` by context, the single blocker. No visible change | **L** | Ayan | none | #629 |
| 9 | Store and sync: `panes/store.ts` (v2, migration from v1), `sync.ts`, `useStage`/`useKeepStage` with plain tabs only; `TabStrip`, `OpenChatsMenu`, `NewChatMenu`, `useTabKeys`, `FileGone` move to `useStage`; `tabs.ts` deleted. Tabs now follow the owner across devices. On load, compare what `normaliseLayout` dropped (tab ids, contents) with what went in and tell the owner once; callers use `whereIs` before an op for the "took you there" and "already here" notices | M | Ayan | 2, 4, 8 | #630 |
| 10 | **Pane host**: `TabStage` renders the tree (`SplitView`, `PaneFrame`, active styling, dividers, zoom), `/tabs/:tabId`, `EmptyPane`, the group tab in the strip (glyph, name, count, worst state), top bar count and split buttons, pane header buttons, the size guard, compact composer by container query | **L** | Ayan | 6, 7, 9 | #629 |
| 11a | Keys: the 2.10 map in `useTabKeys.ts`, with tests per key and the "something open" guard | S | Mini | 10 | #496 |
| 11b | Menus and rename: tab menu, pane menu (with Copy), inline rename, ungroup (it returns an `OpResult`: show the refusal's toast), close others (`TabStrip.tsx`, new `panes/PaneMenu.tsx`) | M | Ayan | 5, 10 | #496 |
| 11c | Open flows: "+" with the file drill-down and the split buttons, `/tabs/:tabId/files` (through `openContent(layout, c, mode, at, { target, ids, roomFor })`; no `target` opens a tab), Open anything's three Enters and the top bar search button (`NewChatMenu.tsx`, `JumpSheet.tsx`, `places.ts`, `FolderTree.tsx` untouched) | M | Ayan | 10 | #631 |
| 11d | Phone and tablet (2.13): the strip in the phone header, pairs, swipe, full height, the keyboard rule (`Shell.tsx`, new `panes/PhoneStage.tsx` and its CSS, `OpenChatsMenu.tsx`) | M | Ayan | 10 | #629 |
| 12 | Drag: a tab onto a pane edge, a pane header onto a pane (edge or centre), the drop preview | M | Ayan | 11b (both change `TabStrip.tsx`) | #629 |
| 13 | "Open beside": `change:` content, `changeUrls.ts`, `ChangePane` (the session diff of one file through `Diff`), the button on the "Edited file" row (`ToolCalls.tsx`), phone opens a tab | M | Ayan | 10 | #631 |
| 14 | Streams with many panes: measure six or more running chats in one group over HTTP/1.1 and HTTP/2; if requests stall, cap live streams per window and let the rest follow by the thread refresh (`useLiveRun.ts`, `api/sse.ts`) | S, after the measurement | Ayan | 10 | new issue |
| 15 | Docs: `apps/web/src/layout/DESIGN.md` (the table of lists), `docs/architecture.md` (the stage), `packages/ui` README list, a comment on #631 correcting its "Done when" (section 5) | S | Mini | 13 | #496 |

**Carry list for step 10** (from PRs #740 and #741, 2026-12-16):

- The voice-input toast id is global: two panes can clash on it.
- `lib/title.ts` `shown` is global: two panes cannot each own the document title.
- Two dirty panes need a rule: which one the leave dialog asks about, and in what order.
- A grouped chat on a phone loses its status line, call button and "…" menu: they need the
  pane-header home from Q16.

### Order, parallel lanes and shared files

```
lane A (Mini):  1 ──► 4 ──────────────► 11a ───────────► 15
                3 ──┘      5   6
lane B (Ayan):  2 ───────────► 9 ──► 10 ──► 11b ──► 12
lane C (Ayan):  8 (L) ───────┘        ├──► 11c
lane D (Ayan):  7 ────────────────────┤──► 11d
                                      └──► 13 ──► 14
```

- **Start together, no shared files:** 1, 3, 5, 6, 7, 8. Step 2 starts when 1's types are merged
  (or builds on 1's branch).
- **The two files everything meets in are `layout/useTabThreads.ts` and `layout/TabStrip.tsx`.**
  Step 8 must not change either; step 9 owns `useTabThreads.ts`; `TabStrip.tsx` is changed by 9,
  then 10, then 11b, then 12, in that order and never in parallel.
- **`router.tsx`** is changed by step 8 only (later steps add children inside `stageRoutes` in
  `layout/panes/index.tsx`). **`Shell.tsx`** is changed by 8 (nothing visible), then 11d.
  **`layout.css` and `topbar.css`**: each step adds its own CSS file under `layout/panes/`
  (`panes.css` in 10, `phone-stage.css` in 11d, `pane-menu.css` in 11b); only 10 edits
  `topbar.css`.
- **After step 10** the four steps 11a, 11b, 11c, 11d and step 13 touch different files and run
  in parallel. Step 10 therefore lands the whole `Stage` interface of 2.4 (every action, even
  those with no door yet), so no later step edits `useStage.ts` beyond a bug fix.
- **Pull requests:** independent into `v0.5.5` for 1, 3, 5, 6, 7, 8 (each is invisible or
  additive). Stacked: 4 on 1 and 3; 2 on 1; 9 on 2, 4, 8 (opened once those are merged, or
  stacked on the last of them); 10 on 9; 11a to 11d and 13 each on 10; 12 on 11b; 14 on 10. The
  owner merges from the bottom up. Steps 8, 9 and 10 are the ones to merge with a look in the
  running app, in that order; after 9 the app is fully usable with plain tabs synced, after 10
  with groups made from the top bar and pane headers.
- **A stopping point if time runs short:** after 10 + 11a + 11b the three issues' "Done when"
  lines hold except "open a file into a split" from the picker (11c). 12, 13 and 14 can move to a
  later release without leaving anything half-built.

## 5. Reviews, tests and QA

### What Vero checks at each step

| Step | Checks |
| --- | --- |
| 1 | The zod schema accepts exactly the JSON Schema of 2.2 (a table of accepted and refused documents, one per invariant). No web or db import. `MAX_TABS` has one definition. |
| 2 | No React or DOM import in `layout/panes/*.ts`. Each op returns the same object on a no-op. A sibling split gives the mockup script's numbers: two panes at 0.5 and 0.5, split the second to the right, and the row is 0.5, 0.25, 0.25 with no nested split. Closing down to one pane clears the name. A content is never in two leaves after any sequence of ops (a property test over random op sequences against the 2.2 invariants). |
| 3 | Both backends have the same columns, constraints and index names (`packages/db/test/migrate.test.ts` equivalence). `rev` increments in SQL, not in code. The table is classified in `SETTINGS_TABLES`. No SQL outside `packages/db`. |
| 4 | User and space never come from the body. The last-write-wins test is real (two writes, the second read back). A second user of the same space reads `rev: 0`. The mock answers the same shapes and the same 400. The route file is registered in `app.ts` and passes `module-layout.test.ts`. |
| 5, 6, 7 | Tokens only, light and dark, hover against selected. Keyboard: the menu's arrows and Escape, focus returns to where it was; the divider has `role="separator"`. `WindowTab` without the new props renders as before (snapshot of today's strip). `Reorderable` without the new props behaves as before. `USAGE.md` updated. |
| 8 | No visible or behavioural change: the existing suites pass unedited except for renamed imports (`chat-*.test.tsx`, `folders-*.test.tsx`, `shell-tabs-*.test.tsx`, `nav-up.test.tsx`, `phone-*.test.tsx`). No `useParams` or pathname parsing left in the three pane screens. The unsaved-text question still appears when leaving a dirty space file by a tab switch, a sidebar click and Back. One `useBlocker` on the page at a time. |
| 9 | v1 tabs appear after the upgrade, in order. The v1 key is still there. Two windows stay in step without echoing writes (count the `PUT`s in a test: one change, one request). Offline: the app works and pushes later. Adopting a server document does not navigate. Every row of the 2.9 table has a test. |
| 10 | Plain tabs are pixel-equal to before (screenshot diff of a plain chat and a plain file at both widths, both themes). Focus by click makes the URL the pane's content with `replace`. Reload of `/chat/<id>` inside a group shows the group. Only the tab on stage is mounted. A zoomed-away chat is not marked read. Eight chat panes: one composer and one draft each. The split refusal sentences match the mockup. |
| 11a | Each key of 2.10, with the caret in the message box, and none of them while a dialog or menu is open. `Alt+arrow` does nothing special in a plain tab. |
| 11b | The items, order and disabled states of 2.11. The browser's menu in the message box, on a link and on a picture. Copy copies the selection. Rename: Enter, blur, Escape; an empty name returns to the automatic one. |
| 11c | A file opened from "+" with each of the three targets. The empty pane filled from the grid and from Folders. A stale empty pane in another tab is not filled. |
| 11d | 390 px: the strip scrolls, Up goes to the list from any pair, the pairs wrap, an odd pane is full height. No split door anywhere. The phone never writes a tree's shape (assert on the `PUT` bodies). |
| 12 | A pane moved within its own tab keeps the group's name (the mockup's script clears it; decided 2026-12-16). Edge and centre zones; a group's tab refused with its sentence; a drop at 8 panes refused; reorder inside the strip still works by pointer, touch and keyboard. |
| 13 | A hidden (private) file shows no patch. A path with a dot reloads without a 404 (a test in `apps/api/test` for the new `/folders/chat/.../changes/...` path). |
| 14 | The measurement is in the pull request: how many running chats, which protocol, what stalled. |

For every step: the checks ran on the commit under review (`pnpm check:changed` output), the
changelog fragment exists where the owner would notice the change, and nothing outside the
step's files moved.

### Tests

- **Unit (Vitest, no browser):** steps 1 and 2 carry most of the logic and all of its tests. Add
  `apps/web/test/panes-tree.test.ts`, `panes-ops.test.ts`, `panes-geometry.test.ts`,
  `panes-address.test.ts`, `panes-store.test.ts`, `panes-sync.test.ts`; move
  `shell-tabs-model.test.ts` onto v2.
- **Component (jsdom):** `panes-stage.test.tsx` (arrival rules of 2.5 through `createTestRouter`),
  `panes-keys.test.tsx`, `panes-menus.test.tsx`, `panes-phone.test.tsx`,
  `panes-dirty.test.tsx`.
- **Contract:** `apps/api/test/contract/tab-layout.test.ts`; `packages/db/test/tab-layouts.test.ts`
  on both backends.
- **Mock contract:** the mock domain validated against the shared schema, as
  `automations-mock-contract.test.ts` does.

### Mock-mode screenshots and what to try by hand

The mock's fixture layout (step 4) holds, beside plain tabs: one group "Tabs refactor" of three
panes (a chat beside a file over a chat), one group of eight panes, and one group whose active
pane is empty. Their tab ids and the chats inside are fixed in `mock/fixtures/`, on threads the
existing screenshots do not use, so today's shots do not change.

`pnpm web:screenshot <routes> --widths 1280,390` in light and dark, from step 10 on:

| Route | Shows |
| --- | --- |
| `/chat/<plain thread>` | A plain tab: must equal today's. |
| `/chat/<thread in the 3-pane group>` | The mockup's first screen; at 390, the first pair. |
| `/folders/<workspace>/<file in that group>` | The same group with the file pane active. |
| `/chat/<thread in the 8-pane group>` | Eight panes; at 390, four pairs. |
| `/tabs/<group with an empty pane>` | "Who do you need?" in a pane. |
| `/tabs/<that group>/files` | The same with the Folders sidebar (1280 only). |

By hand with `agent-browser` (a screenshot each, both themes at 1280): the tab menu, the pane
menu with and without a selection, rename in place, a zoomed pane, the "8 panes" and "no room"
sentences, a divider mid-drag, a drop preview on an edge and on the centre, "+" on its file
level, Open anything with its footer. At 390: the tabs sheet, a swipe between pairs, full
height, the keyboard rule with the message box focused. Report `I looked at: …` as `AGENTS.md`
asks. A person has the last word on the look: #634 already asks for a real phone.

## 6. #465 and #631; risks

### Does #631 need #465?

**No. #631 can ship without #465.**

- #631 says "using the syntax-highlighted view (#465)". The highlighted view of a file exists
  already and is what a file tab shows today: `FileViewer` → `CodeView` (`lowlight`). A file
  opened in a new tab or a split is that same screen in a pane, so it is highlighted with no
  work from #465.
- What #465 owns is `@polvo/ui`'s `Diff`. The only place multiplexing draws a diff is the Changes
  view of step 13 ("Open beside"). Without #465 that view is today's `Diff`: correct, with
  added and removed lines tinted, but no line numbers and no syntax colour, where the mockup
  (`shots/01`) shows both.
- **What #465 must deliver for the Changes view to match the mockup:** `DiffLine.oldNo` and
  `newNo`; `DiffProps.showNumbers`, `highlight`, `language` and `hideHeader` (the pane header
  already names the file); `languageForPath(path)`; the `--polvo-code-*` tokens at 5.2:1 on
  `surface-2`, `diff-add-bg` and `diff-del-bg`. All are in #465's body already; nothing new is
  asked of it. Step 13 passes those props when they exist and builds its lines with numbers from
  the patch from the start, so #465 landing later is a three-line change.
- **One alignment, not a dependency:** #465's step 4 points the Markdown `hljs-*` colours at the
  new tokens. `CodeView` should read the same tokens, or a file pane and a Changes pane beside it
  will colour the same code differently. If `CodeView.css` is not in #465's paths, add it there.
- **Follow-up for Ori:** a comment on #631 correcting "Done when" to "both targets open in the
  chosen pane; a file shows in the existing highlighted file view" (a scope correction is a
  comment, per `AGENTS.md`).

### Risks

1. **Step 8 is the hard part, not the tiling.** The chat screen is 1206 lines and was written as
   the only thing on the stage. The known couplings are listed in 2.6; an unknown one shows up as
   two panes fighting over one thing (the title, a key, a dialog). Mitigation: step 8 ships with
   no visible change and the whole existing suite as its proof, before any pane exists.
2. **Event streams and the six-connection limit.** One `EventSource` per running chat. Behind a
   proxy that speaks HTTP/2 (the documented Caddy setup) this is fine. Reached directly over
   HTTP/1.1 (the development server, an install with no proxy), six running panes would use
   every connection the browser allows and stall all other requests. Not measured yet: step 14
   measures first. The larger fix, one stream per space for all runs, is server work outside this
   epic.
3. **Alt on a Mac and with arrows.** Option+letter types a character (`preventDefault` on keydown
   stops it, but `useTabKeys.ts` itself says this is untested on real browsers), Option+arrow is
   word movement in a text field, and Alt+Left is Back in Windows and Linux browsers. The map in
   2.10 limits the arrow keys to groups; Q11 asks the rest.
4. **Eight live conversations in one window.** Each polls and renders its own timeline. Expect
   to need a measurement at step 10 (a group of eight running mock chats, frame time and memory)
   and possibly pausing the refresh of panes hidden by zoom.
5. **Last write wins can surprise** (2.9). It is the issue's rule; the 20-second read and the
   read on focus keep the window small. `rev` leaves the door open for a stricter rule.
6. **Tabs change from per browser to per user.** After step 9, closing a tab on the phone closes
   it on the desktop, for plain tabs too (Q6). That is a behaviour change beyond "groups", and
   the changelog must say it.
7. **The mockup equates an agent with one chat.** The app has several chats per agent. 2.12 maps
   it: "+" starts a new chat, the empty pane's grid and the sidebar open the agent's main chat.
8. **Drag inside a scrolling, reorderable strip.** Carrying a tab out of the strip while the
   strip also reorders is the fiddly part of step 12; it is last for that reason and can slip.

## 7. What the mockup implies that the issues do not say

Nothing here is a redesign; each is something the approved mockup shows or needs that #629,
#630 and #631 do not name. Steps above already cover the first six.

1. **Zoom** (Alt+F, the pane header button, double-click the header) and **Ungroup into tabs**.
2. **Drag** to split, move and swap (step 12).
3. **The readable-size guard** on splitting (240 × 150 px), with its sentence.
4. **The phone keeps the tab strip in its header.** Today a phone has no strip, only the tabs
   button. This changes the phone header of every chat and file, not only groups.
5. **"Open anything"** as a named palette with split modifiers and a search button in the top
   bar.
6. **"Open beside"** on an "Edited file" row.
7. **Finding a file by name** in Open anything. The mockup filters a fixed list; the app has no
   route that searches file names (Q15).
8. **The File half of "Open beside".** The mockup's pane has a File / Changes switch on the file
   the agent is editing. That file is in the chat's working folder, which nothing can read as a
   file today; only its diff can be read (Q14).
9. **Where a chat's own controls go.** In the mockup a group's pane header has no status pill,
   call button or "…" menu, and the phone header has only Up, the strip and the count. The app
   has all three on every chat today (Q16).
10. **The "⌄" Open chats button** is not drawn in the mockup's top bar. Kept (2.11).
11. **Right-click on a link or a picture in a conversation.** The mockup replaces the browser's
    menu everywhere in a pane's body except text fields. 2.11 also keeps it on links, pictures
    and embedded pages.
12. **Tablet.** One line in the notes ("two panes at most"), no picture (Q17).
13. **Sizes after a sibling split.** The notes' table says "three in a row are thirds"; decision 4
    in the same notes and the mockup's script give the new pane half of the pane it came from
    (0.5, 0.25, 0.25). This blueprint follows the script and decision 4.
14. **A lead building a group for the owner** (notes, question 12) and **tabbed or stacked
    containers** (question 10): not in this release, no step here.

## 8. Questions only the owner can decide

Each has the default this blueprint builds if nobody answers. Q1 to Q12 are the mockup notes'
own open questions (section 4 there), restated in full; Q13 to Q17 are new from reading the
code. The ones that change contracts in section 2 are marked **(blocks)** with the step they
block.

**Q1. After picking something in "+", ask where it goes, or open it at once?** The mockup has a
switch between the two and its screenshots show "Ask where".
- (a) *Ask where*: every pick shows a second step, "Open in new tab / Split right / Split below"
  (Enter, R, B). Clear and teachable; costs one more click or key on the most common action, a
  plain new tab, every time.
- (b) *Open at once*: a pick opens a new tab immediately; each row has two small buttons for
  Split right and Split below, and Open anything has the Enter variants. Fastest for the common
  case; the split buttons are small and easy to miss at first.
- **Recommendation: (b)**, which is also what the mockup notes recommend. Step 11c.

**Q2. Is 8 panes a hard limit at any window size, or 8 only while each pane stays readable?**
- (a) *Hard 8*: always allowed up to eight. Simple rule; on a 13-inch screen eight chats are
  unreadable slivers.
- (b) *8 with the guard*: a split is refused when a half would be under 240 × 150 px, with a
  sentence that says why and suggests the other direction or Zoom. Slightly harder to explain
  ("why can I split here and not there"), but never leaves a pane too small to use.
- **Recommendation: (b)**. The guard applies when splitting on this device only; a group made on
  a large screen still opens on a small one (it reads the same tree). Step 10.

**Q3. May the same file be open in two panes at once (two places in one file), even though a
chat may not?** **(blocks step 2 if yes)**
- (a) *No, one place for everything*: opening something already open takes you to it; asking to
  split with it moves it. One rule, and the address of a pane stays just its content.
- (b) *Yes for files*: lets the owner read the top of a file beside its bottom. Then a content no
  longer names one pane, the address needs a pane part (`?pane=`), and "where is this file open"
  has several answers in every menu and in the sidebar.
- **Recommendation: (a)** for v0.5.5. (b) can be added later without changing stored layouts.
- **Decided 2026-12-16: (a).** A content opens in one place only.

**Q4. When a group the owner named goes down to one pane, does the name survive as a "group of
one"?**
- (a) *No*: one pane left is a plain tab again; the name is dropped and a toast says so. Keeps
  one clear rule ("more than one pane is a group"); a typed name is lost if a pane is closed by
  mistake.
- (b) *Yes*: the tab keeps its name and its group look with one pane. Protects the name; adds a
  third kind of tab (a group of one) to every rule, menu and the strip.
- **Recommendation: (a)**, as in the mockup.

**Q5. Are pane sizes the same on every device, or per device like the sidebar width?**
- (a) *Synced*: one tree with its sizes. A layout tuned on the wide screen arrives tuned
  elsewhere; a resize on the laptop also changes the desktop's proportions.
- (b) *Per device*: the tree is shared, the sizes are local. Each screen keeps its own
  proportions; needs a second local store keyed by tab and pane, and sizes to invent when a tree
  changes on another device.
- **Recommendation: (a)**. Sizes are fractions, so they scale; and a phone never writes them.

**Q6. Do all tabs move to the server, or only groups?** **(blocks step 9)**
- (a) *All tabs*: one document holds plain tabs and groups in strip order. The whole strip
  follows the owner; closing a tab on the phone closes it on the desktop too. One store, one
  order, one "open in one place" rule.
- (b) *Only groups*: plain tabs stay per browser as today, groups sync. Each device keeps its own
  loose tabs; but the strip then mixes two sources, so the order has to live somewhere third, a
  chat could be a local tab here and inside a synced group there, and "a group becomes a plain
  tab" moves it from the server to one browser.
- **Recommendation: (a)**. It is what this blueprint builds, and (b) is most of Shape B's cost.
- **Decided 2026-12-16: (a).** All tabs live on the server.

**Q7. Does a group count as one toward the 12-tab limit, and can a group ever be closed
automatically to make room?**
- (a) *One, and never evicted*: only plain tabs are closed to make room; with twelve groups open
  a thirteenth tab is refused with a sentence.
- (b) *One, evicted like any tab*: the group seen longest ago can vanish when a new tab opens,
  taking up to eight panes with it.
- (c) *Counts as its panes*: fairer to memory, but a single group of eight would leave room for
  four tabs.
- **Recommendation: (a)**.

**Q8. Should closing a group ask first when it holds several panes?**
- (a) *Never ask*: closing a group stops nothing and loses no draft; reopening is a few clicks.
  Fast; an arrangement the owner built by hand is gone on one stray click.
- (b) *Ask above N panes* (say 4): protects big arrangements; one more dialog in an app that
  avoids them.
- (c) *Undo in the toast* ("Closed Tabs refactor. Undo"): no dialog and no loss; a little more to
  build (keep the closed tab for ten seconds).
- **Recommendation: (a)** now, **(c)** as a follow-up issue. Unsaved text always asks (2.6).

**Q9. On a phone, does "Open beside" add a pane to the group, or open a plain tab?**
- (a) *Plain tab* (the mockup): the phone never changes a tree, which keeps "groups are made on a
  wide screen" true.
- (b) *Add a pane*: closer to the desktop, but the phone would then reshape a layout the owner
  arranged elsewhere, two panes at a time.
- **Recommendation: (a)**.

**Q10. Sway's tabbed or stacked containers (several things in one pane) later, or never?** Not
needed to build v0.5.5; the tree of 2.2 can take a third node kind later without a migration.
**Recommendation: decide after living with groups.**

**Q11. Is Alt the right modifier?** **(blocks step 11a only in its details)**
- (a) *Alt everywhere, as mocked*: matches sway and today's `Alt+W` and `Alt+.`. On a Mac,
  Option+arrow stops moving the caret by words inside a message box while a group is on stage,
  and Option+letter combinations rely on the browser honouring `preventDefault`.
- (b) *Alt, but text fields keep the arrows*: with the caret in a text field, Alt+arrows are left
  to the field; `Alt+H/J/K/L` move focus from anywhere. Loses nothing a writer uses; the arrows
  then work only when focus is not in a message box.
- (c) *A leader key* (press a prefix, then a key): no clash with any platform; slower, and unlike
  the rest of the app.
- **Recommendation: (a) on Windows and Linux, (b) on a Mac**, and the owner tries it on their own
  keyboard before 11a merges, since nothing here has been tested on real layouts.

**Q12. Should the lead agent be able to build a group ("put Ayan and his file side by side")?**
Not in the epic. It would be a host tool that writes this layout document. **Recommendation: a
separate issue after v0.5.5**; the server contract of 2.8 is what it would call.

**Q13. Last write wins on the whole layout, or per group?** **(blocks steps 3 and 4)** #630 says
last write wins; the mockup notes say "per group".
- (a) *Whole layout* (this blueprint): one row, one replace. Simplest and exactly testable. Two
  devices changing anything within about 20 seconds of each other: the later write replaces the
  earlier change, even in a different group.
- (b) *Per group*: one row per tab. Changes to different groups never collide; needs a marker for
  closed tabs so they do not return, a separate order list, and several requests per change.
- (c) *Whole layout, refused when stale*: the server answers "changed since you read it" and the
  browser reapplies its change on the fresh document. No loss in practice; it is no longer
  "last write wins", and it is more code in the sync.
- **Recommendation: (a)** now; `rev` is stored so (c) can follow without a migration if the
  owner ever sees a lost change.
- **Decided 2026-12-16: (a).** Last write wins on the whole layout.

**Q14. "Open beside": Changes only, or the file as well?** **(blocks step 13's scope)**
- (a) *Changes only*: the pane shows what the chat changed in that file, from the diff the app
  already reads. No server work. The mockup's File / Changes switch shows only Changes.
- (b) *File and Changes*: needs a new server route that reads a file from a chat's working
  folder (with the same care as the existing hardened file reads: private files, size limits,
  links out of the folder). The pane then matches the mockup.
- **Recommendation: (a)** in v0.5.5 and an issue for (b).
- **Decided 2026-12-16: (a).** "Open beside" opens a Changes pane only.

**Q15. Should Open anything find files by name in v0.5.5?**
- (a) *Not yet*: Open anything lists what the jump sheet lists today (chats, automations,
  places), with the three ways to open a chat. Files open from "+" and from Folders.
- (b) *Yes*: needs a server route that lists or searches file names across the space's folders,
  with limits for large repositories and the rules for private files.
- **Recommendation: (a)**, with an issue for (b). The mockup's promise ("type a name") is then
  true for agents and chats only, which should be said in the changelog.

**Q16. Where do a chat's status, call button and "…" menu go in a group, and on a phone?** The
mockup's pane header shows only the name, a state mark and the four pane buttons.
- (a) *The top bar shows the active pane's controls* (this blueprint), and on a phone they move
  into the pane header (a compact call button and "…" after the name). Nothing is lost; the top
  bar's end changes as focus moves.
- (b) *Every pane header carries its own controls*: always where the chat is; at eight panes the
  headers are crowded and the mockup's clean header is gone.
- (c) *Only through the pane's right-click menu*: closest to the mockup's picture; invisible, and
  absent on touch.
- **Recommendation: (a)**.

**Q17. What does a tablet (768 to 1099 px) show?** The notes say "two panes at most (not
mocked)".
- (a) *The phone's pairs, side by side, no splitting* (this blueprint).
- (b) *The desktop's tree with the readable-size guard*: can split, but a group made on a wide
  screen may arrive with panes below the readable size.
- **Recommendation: (a)**, and a mockup frame for the tablet before 11d merges.

### Defaults taken without asking (say so if any is wrong)

- Tabs and panes are not exported by `polvo export-settings`.
- The automatic group name is "A + B" for two panes and "A, B +N" above.
- The worst state on a group tab: needs you, failed, working, unread.
- A new pane takes half of the pane it was split from (mockup decision 4).
- A group cannot be dropped into another group; one of its panes can (decision 7).
- Closing a group closes its panes as tabs would close; agents keep running (decision 10).
- Zoom is per visit: a reload shows all panes.
- The "⌄" Open chats button stays in the top bar.
- The browser's own menu stays on links, pictures and text fields inside a pane.
