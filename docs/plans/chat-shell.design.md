# Chat shell and tab navigation: design

Status: proposed · 2026-11-21 · branch `feat/chat-shell`

Replaces the per-agent strip that shipped in `routes/chat/ChatTabs.tsx` (described in
`apps/web/src/routes/chat/DESIGN.md`, "An agent's chats: tabs above the chat", and in
`docs/prd-thread-tabs.md`). Nothing here needs an API or database change.

What was wrong with what shipped: the tabs sat inside the chat column under a 56px agent header,
drawn as floating pills; they only knew one agent's chats; the whole strip was remounted with
every chat (the screen is keyed by thread id), so it could not hold focus or scroll. The owner's
reference has one slim bar for the window, with real tabs in it that span agents and join the
content below.

We take the reference's structure, not its colours: the look stays direction A
(`packages/ui/DESIGN-A.md`): flat, tokens only, hover is an overlay, selected is a fill.

---

## 1. Shell layout

### Decision

One bar at the top of the stage column, owned by the shell (`layout/Shell.tsx`), not by a screen.
It holds the open chats as window tabs, then `+` and `⌄`, and at the far right what is left of
the chat header. On a chat there is no second header: the conversation starts under the bar.

```
>= 768px
+------+--------------------+---------------------------------------------------------------+
| rail | [space v]   Q   +  | (Polvo)(Zine . Cover ideas)(Pulse)  +  v     Working  [dir] ... |  48px, sunken tone
|      +--------------------+------+               +----------------------------------------+
|      | chat list          |      | active tab is paper and has no bottom edge             |
|      |                    |  conversation                                                 |
|      |                    |  composer                                                     |
+------+--------------------+---------------------------------------------------------------+

< 768px (phone), on a chat: the bar is the chat's own header, one row
+--------------------------------------------+
| <  (face) Polvo              [tabs 3]  ... |
|           Cover ideas . Working            |
+--------------------------------------------+
```

**The bar (tablet and desktop), left to right**

| Part | What | Notes |
| --- | --- | --- |
| Tabs | one per open chat, any agent | shrink evenly, then scroll sideways; see section 2 |
| `+` | "New chat" menu | right after the last tab, never pushed off screen |
| `⌄` | "Open chats" menu | same |
| (space) | flexible gap | |
| Context | the chat's own controls, portaled in by the chat screen | empty on any other screen |

Context of an agent chat, in order: the status in words when there is one (the kit's
`StatusPill`: "Working", "Needs your OK", "Couldn't finish"; plain words for "Paused",
"Reconnecting…", "Deleted"; nothing while idle), a quiet folder button ("polvo-bot +1", opens the
existing "Works in" sheet; desktop only), and the "…" menu with every item it has today.
A child chat puts its existing `ParentBack` chevron first in the context. A routine's thread has
no context controls.

**The band.** The rail is already the sunken tone (`--polvo-surface-2`). The new bar and the
chat list's bar (`.roster__bar`) take the same tone and the same height, so the top of the window
is one continuous band and the rail plus band read as a frame around two paper panels (the chat
list and the stage), as in the reference. The active tab is paper (`--polvo-bg`) with a hairline
on its top and sides and none underneath, and it overlaps the bar's bottom hairline by 1px: that
is what joins it to the content. No shadows, no gradients.

Height: one custom property in `layout.css`, `--shell-bar-h: calc(44px + var(--polvo-top-edge))`
(48px on a desktop), used by both bars from 768px up. On a phone the chat list's bar keeps 56px.

**Where today's tall header goes**

| Today, in the header | New home |
| --- | --- |
| Avatar with the live face (40px) | The tab's avatar (20px, same `state`). The face beside each turn stays. |
| Agent name (`h1`) | The tab label. The `h1` stays for screen readers, visually hidden. |
| Long description (`agent.job`) | Gone from the chat. It is on the agent's profile and on the empty chat's hello, as today. |
| Status line | Context: `StatusPill`, only when not idle. The live line at the foot of the turn is unchanged. |
| "in polvo-bot +1 folder" | Context: the folder button; its tooltip lists the extra folders (the same sentence as today's `title`). |
| New chat button | `+` in the bar (any agent), and "New chat" stays first in "…" (this agent). |
| "…" menu | Context, far right, unchanged items. |
| Click the title to open the profile | "View profile" in "…" (already there). |
| "Started by … " link and the lead chevron (child chat) | `ParentBack` in the context, labelled with the lead's name; it carries `data-testid="parent-link"`. |

**Other screens** (Review, Settings, Automations, Pages, Overview, All chats, Home, handed-off
work): the bar and the tabs stay; no tab is selected; the screen keeps its own 56px kit `Screen`
bar under it, because that bar is the page's title, back arrow and actions. The lit place in the
rail says where you are. One click on a tab returns to that chat.

**Sidebar.** Unchanged in v1 apart from the bar's tone and height. An agent's row opens its main
chat (which opens or focuses that chat's tab) and stays lit on any of the agent's chats, as today.

**Phone (390px).** There is no room for a strip, and a strip that scrolls sideways under a
thumb is what was rejected. On a phone the shell bar is not rendered. A chat keeps one header row
(the kit `Screen` bar, as now): back, the face, the agent's name, one sub-line, then an
"Open chats" button and "…". The sub-line is the chat's title (for a chat that is not the main
one), then the status words when there is one; never the description. "Open chats" is a `Tabs`
icon with the count beside it when two or more are open; it opens the same menu as `⌄`. Every
other phone screen is as today. Targets stay 44px.

**Tablet (768 to 1099px).** The stage can be 408px wide. The bar shows the tabs (two or three,
the rest scroll), `+`, `⌄` and "…"; the status pill and the folder button are hidden under 1100px
(the tab's own mark and the turn's live line still say it).

Rejected: keeping a slim agent header under the bar (it is the complaint); a bar only on chat
screens (tabs would vanish when you look at Review, which is when you want them); making every
screen a tab (the rail already owns places, and settings sub-routes in tabs double the
navigation); a horizontal strip on phones.

---

## 2. Tab model

| Question | Decision | Why |
| --- | --- | --- |
| What is a tab | One chat: a thread, at `/chat/:threadId`. Agent chats (main or not), child chats and routine threads alike. | One rule. Everything with that URL already renders in one screen. |
| Scope | The whole space, per browser. One strip, any agent. | The reference, and the point: several agents at once. |
| Duplicates | Never. One chat, one tab. | Makes "go to chat X" always land on the same tab. |
| Main chat | An ordinary tab, closable. The un-closable agent pill is gone. | A space-wide strip cannot pin every agent. |
| Order | The order they were opened. New tabs go at the end. No reordering in v1. | Stable positions are what make a strip learnable. |
| Max | 12. Opening a 13th closes the one looked at longest ago (never the one on screen). | Each tab may cost a request; 12 is past what fits anyway. |
| Pinning | None in v1. | Not needed at 12; adds a second kind of tab. |
| Overflow | Tabs shrink from 220px to 112px, then the strip scrolls sideways. The selected tab is scrolled into view. `⌄` lists them all. | Browser behaviour; `+` and `⌄` never move off screen. |

The strip's scrollbar is hidden (`scrollbar-width: none`), on purpose: a visible bar would break
the tab's join with the content, and everything in it is reachable by wheel, by keyboard and
through `⌄`. This is the one scroller that does not use `polvo-scroll`; the menu and sheets do.

**Label and avatar**

| Chat | Avatar (20px) | Label | Dim detail after " · " |
| --- | --- | --- | --- |
| Agent, main chat | `AgentAvatar` with `faceOfThread` state | agent name | none |
| Agent, another chat | same | agent name | `thread.title` |
| Child chat | the child's agent | that agent's name | `thread.title` |
| Routine | `RoutineMark` (`sm`) | `thread.title` | none |
| Agent deleted | `AgentAvatar` seeded from the title, `idle` | `thread.title` | none |
| Not read yet | none | "…" | none |

The detail truncates first; the name keeps at least four characters. The tab's accessible name
says it all in words, the way a sidebar row does: "Zine Editor, Cover ideas, needs your OK".

**State on a tab.** At 20px the avatar draws no glyph (`AgentAvatar` USAGE, tier `tiny`), so the
tab has a mark at its end, from the same mapping as everywhere (`faceOfThread` in
`layout/status.ts`). Each has its own shape, so it is never colour alone:

| Face | Mark |
| --- | --- |
| working | the kit's `TypingDots`, sky |
| needs-you | a lime disc with its rim (`--polvo-lime-line`) holding a small raised hand (`HandPalmIcon`) |
| failed | a flame cross (`XIcon`, `--polvo-danger`) |
| done (unread) | the kit's `CountBadge` with the unread count |
| idle, sleeping | nothing |

The selected tab shows working, needs-you and failed too, but never unread. On hover and on
keyboard focus the close cross takes the mark's place. On touch (`hover: none`) the cross shows
on the selected tab only, after the mark.

**`+`** opens a menu, "New chat with …", one item per agent the owner can talk to
(`directChat !== false`), each with its avatar: the agent of the selected tab first, then the
rest in the chat list's order. Picking one creates a chat (`useCreateThread`), opens it as a new
tab at the end and puts the caret in the message box. Always a menu, also on a chat: one control,
one behaviour. "New chat" in the chat's "…" menu is the one-step way to start another with the
same agent.
Rejected: `+` starting a chat with the current agent at once (it would do something else on
Review, where no agent is current); a blank "New thread" tab (there is no chat without a server
thread, so it would be a second kind of tab).

**`⌄`** ("Open chats"):

1. Every open chat, in strip order, with its avatar and, in words, its state ("Zine Editor ·
   Cover ideas, needs your OK"). Picking one goes to it.
2. "Close this tab" (when a chat is on screen), "Close the other tabs" (when there are others),
   "Close all tabs".
3. "All chats with {agent}, archived too" (when the chat on screen is an agent's): the existing
   `/chats/:agentId` page.

Closing a tab only takes it off the strip. It never archives, stops or deletes anything.

---

## 3. Navigation state machine

### State

| Name | Lives in | Scope |
| --- | --- | --- |
| `tabs`: ordered list of `{ id, at }` | `localStorage`, an external store | this browser, per space, shared by its windows |
| `url` | the router | this window |
| `active` = the thread id in `url`, if any (`subjectOf(pathname).threadId`) | derived | this window |

The URL decides what is on screen. The tab set is only a memory of which chats to keep at hand;
it never decides content. `active` is not stored.

### Invariants

- **I1.** If `active` exists and its chat is not known to be gone (404), `active` is in `tabs`.
- **I2.** One tab per chat.
- **I3.** At most 12 tabs.
- **I4.** No tab is selected exactly when the screen is not a chat.

I1 is why every way of reaching a chat behaves the same: a sidebar row, a link, a notification,
Back, a reload and a pasted URL are all one event, "the URL now names chat X".

### The one rule for going to a chat

**Going to a chat focuses its tab if it has one, and otherwise opens it as a new tab at the end.
It never replaces the tab you were on.**

Rejected: replacing the current tab (your place silently disappears, and opening in a new tab
would need a modifier key nobody finds on a touch screen); preview tabs as in an editor (a third
tab state to explain).

### Transitions

"Push" adds a history entry; "replace" swaps the current one.

| # | Event | Guard | Tab set | URL | Keyboard focus after |
| --- | --- | --- | --- | --- | --- |
| 1 | Go to chat X from inside the app: a sidebar row, the "needs you" pill, a Review entry, a child's row, the jump sheet, All chats, a link in a message | X has a tab | X's `at` = now | push `/chat/X` | X's message box |
| 2 | same | X has no tab | append X (I3: evict the lowest `at` that is not X) | push `/chat/X` | X's message box |
| 3 | Open the app at `/chat/X`: pasted link, notification on a closed app, reload | either | as 1 or 2 | none (first entry) | X's message box |
| 4 | Ctrl/Cmd-click or middle-click a sidebar row or any link | | unchanged here | the browser opens its own tab or window; that one runs row 3 | unchanged |
| 5 | Click tab X, or Enter/Space on it, or pick X in `⌄` | | X's `at` = now | push `/chat/X` (phone: replace, so Back is still the chat list) | X's message box |
| 6 | `+`, pick agent A | create succeeds | append the new chat | push `/chat/new` | its message box |
| 6b | same | create fails | unchanged | unchanged | a toast: "Couldn't start a chat. Try again." |
| 7 | Close the selected tab X (cross, middle-click on the tab, Delete on it, Alt+W, "Close this tab") | another tab exists | remove X | replace with the tab to X's right, else the one to its left | that chat's message box |
| 8 | same | X was the only tab | remove X | replace with `/` | the `+` button |
| 9 | Close a tab Y that is not selected | | remove Y | unchanged | by keyboard: the tab to Y's right, else left. By pointer: unchanged |
| 10 | "Close the other tabs" | | keep only `active` | unchanged | unchanged |
| 11 | "Close all tabs" | | empty | replace with `/` if a chat was on screen | the `+` button |
| 12 | Archive the chat on screen ("…" menu) | | X stays while it is on screen (read-only note and "Bring it back", as today); it is dropped once you leave it | unchanged | unchanged |
| 13 | A chat with a tab is archived somewhere else (All chats, another window, by its lead) | not on screen | dropped at the next refresh of the thread list (4 s) | unchanged | unchanged |
| 14 | A chat with a tab is deleted, or its agent is and the chat goes with it; the tab's chat answers 404 | not on screen | dropped | unchanged | unchanged |
| 15 | The chat on screen answers 404 (deleted, another space, bad link) | | dropped, and not re-added | unchanged; the stage shows the existing "Couldn't open this chat." with Try again | unchanged |
| 16 | An agent is deleted but its chat is kept (`agentDeleted`) | | tab stays; the chat is readable and takes no messages, as today | unchanged | unchanged |
| 17 | Browser Back or Forward lands on `/chat/X` | | as 1 or 2 (a closed tab comes back) | the browser's own move | X's message box |
| 18 | Go to a screen that is not a chat (rail, a link, Back) | | unchanged | push | no tab selected |
| 19 | Open handed-off work, `/chat/X/work/S` | | X's tab stays selected | push | the work screen |
| 20 | Alt+. or Alt+, | a tab is selected | target's `at` = now | push to the next or previous tab, wrapping | its message box |
| 21 | same | no tab selected, tabs exist | | push to the tab with the highest `at` (the chat you last looked at) | its message box |
| 22 | Switch space | | the other space's set is read | `/` (as today, `SpaceSwitcher`) | |
| 23 | Another window of this browser changes the set (`storage` event) | | take the new set; if `active` is missing from it, add it back (I1) | unchanged | unchanged |
| 24 | Reload | | read from storage | unchanged; `active` comes from the URL | |

Notes on the rows:

- **Row 1, an agent's row in the sidebar** is that agent's *main* chat. If only another of its
  chats is open, clicking the row opens the main chat as a second tab. The row means one chat.
- **Row 4.** Modified clicks belong to the browser; `useLinkClickHandler` already leaves them
  alone. Tabs are buttons, not links, so a middle-click on a tab can mean close, as in a browser.
- **Rows 5 and 17, history.** Switching tabs pushes: Back returns to what you were just looking
  at, which is what Back means on the web, and it makes the reference's back and forward arrows
  (later) meaningful. Closing uses replace, so Back does not at once resurrect the tab you just
  closed. An older history entry for a closed chat still reopens it if you go Back that far; that
  is row 17 and is the cheap "reopen closed tab".
- **Row 7, which tab gets focus.** Right neighbour, else left. It is the rule the eye can check:
  the tabs slide left and you are on the one that slid under the pointer. "Most recently used"
  was rejected for closing: it jumps somewhere the owner cannot predict from the strip. (`at` is
  used only for eviction and for row 21.)
- **A second device** has its own set. Nothing is synced through the server in v1.
- **Opening the app at `/`** does not jump to the last chat. The tabs are there, one click away.

### Keyboard, focus, ARIA

- The strip is `role="tablist"`, `aria-label="Open chats"`, `aria-orientation="horizontal"`.
  Each tab is a `role="tab"` button with `aria-selected` and `aria-controls="shell-stage"`
  (the id goes on the shell's `<main>`, which stays a `main` landmark; it does not become a
  `tabpanel`).
- One tab stop (roving `tabIndex`): the selected tab, or the first when none is selected.
- Arrow Left/Right move focus between tabs and wrap; Home and End go to the ends. **Activation
  is manual**: Enter or Space opens the focused tab. Arrow keys do not open, because opening is a
  navigation that loads a conversation. Delete closes the focused tab.
- The close cross is a pointer target inside the tab (`tabIndex={-1}`, its own `aria-label`:
  `Close the tab "Zine Editor · Cover ideas"`). Keyboard and screen-reader users close with
  Delete or from `⌄`.
- Opening a chat puts focus in its message box (the composer's existing `autoFocus`), so "switch,
  then type" needs no extra key.
- Shortcuts, handled once at the shell, matched on `event.code` with Alt alone (no Ctrl, Meta or
  Shift), ignored while a dialog, sheet or menu is open:

  | Keys | Does |
  | --- | --- |
  | Alt+. (`Period`) | next tab |
  | Alt+, (`Comma`) | previous tab |
  | Alt+W (`KeyW`) | close the selected tab |
  | Alt+N (`KeyN`) | open the "New chat" menu |
  | Ctrl/Cmd+K | the jump sheet (exists) |

  Not used, because the browser owns them: Ctrl/Cmd+T, W, Tab, 1 to 9, Cmd+[ and ]; Alt+Left and
  Alt+Right (history on Windows and Linux); Alt+1 to 9 (Firefox on Linux); Ctrl+Alt+anything
  (AltGr on Windows types letters). On macOS, Option+key types a character in a text field; the
  handler calls `preventDefault()` on `keydown`. **Not tested** on real browsers or on the
  owner's keyboard layout; it is on the browser checklist.

---

## 4. State and persistence

| What | Where | Why |
| --- | --- | --- |
| The selected tab | the URL | it already is the screen; survives reload, shareable, per window |
| The open set and its order | `localStorage`, per space | per-browser working set; no API |
| A draft | `localStorage`, per thread: `polvo.draft.<threadId>` (`routes/chat/drafts.ts`, exists) | already survives switching and reload |
| Scroll position | memory, per thread, for this visit | new, below |
| Nothing | the server | syncing tabs across devices is later, and needs an API |

### The stored shape

Key: `polvo.tabs.v1.<spaceId>`

```json
{ "v": 1, "tabs": [ { "id": "<threadId>", "at": 1763726400000 } ] }
```

- Array order is strip order.
- `at`: when the tab was last on screen, in ms. Only for eviction and row 21.
- Read defensively: anything that does not parse, or has another `v`, is an empty set. Entries
  without a string `id` are skipped; a missing `at` is 0. Storage that throws (private window)
  means the set lives in memory for the visit.

### The store

A module store read with `useSyncExternalStore`, the pattern of `state/activeSpace.ts`. It
caches the parsed value per key so the snapshot is referentially stable, notifies its listeners
on every write, and listens to the window's `storage` event (row 23), bumping a `remoteRev`
counter that only remote changes touch.

Pure functions, unit-tested without the DOM: `openTab(tabs, id, now)`, `closeTab(tabs, id)`,
`closeOthers(tabs, id)`, `afterClose(tabs, id)` (the id that takes over: right, else left, else
null), `prune(tabs, goneIds)`, `parseTabs(raw)`, `migrateOld(storage, now)`.

Three effects keep the invariants, each writing to the store and never to React state:

1. **Arrive** (layout effect, on `[spaceId, active, remoteRev]`): if `active` exists and is not
   known gone, `openTab(active)`. It must *not* depend on the set itself: when the selected tab
   is closed, the store changes one render before the URL does, and an effect keyed on the set
   would put the tab straight back.
2. **Prune** (on the list of ids to drop): tabs whose chat is 404, plus tabs whose chat is
   archived and not `active`.
3. **Reveal** (in the kit tab, on `selected`): scroll the selected tab into view.

### What each tab knows about its chat

A hook `useTabThreads(ids)` builds `Map<id, Thread>` the way the shipped strip did, minus the
per-agent parts: `useThreads()` first (refreshed every 4 s by `useKeepThreadsFresh`, and it
carries every main chat and the newest chats of each agent, so the busy ones), then
`useThreadsById(missing)` for older chats (cache key shared with `useThread`). A 404 there marks
the id gone. An older chat read on its own is refreshed when any thread mutation invalidates
`threads`; once it becomes active it shows up in the list. No new endpoint.

### Migration from `polvo.chatTabs.<agentId>`

On the first read for a space where `polvo.tabs.v1.<spaceId>` is absent: gather every
`localStorage` key that starts with `polvo.chatTabs.`, concatenate their arrays of ids, keep the
last 12, write them as the new set with `at` = their index, and remove the old keys. The old keys
were not per space, so they all land in the space that is open at that moment; ids that belong to
another space answer 404 there and are pruned. That loss is accepted: the feature is one day old.

### The remount

`ThreadScreen` stays keyed by thread id and remounts on a switch. That reset is wanted: sheets,
dialogs, the live-run subscription and the read-marking are all per chat.

Rejected for v1: keeping every open chat mounted and hidden. Each `ThreadFrame` follows its run
over SSE (twelve streams, past the browser's six connections per host on HTTP/1.1), marks its
chat read when "its end is in view", and focuses its composer; all three assume the frame is the
one on screen.

What makes a switch feel like a tab instead of a page load:

| Kept | How |
| --- | --- |
| The bar, the strip, its scroll and its focus | they live in the shell now, outside the keyed screen |
| The draft | already per thread in `localStorage`; a picked picture is still not kept (existing limit) |
| The conversation, without a skeleton | the transcript is in the query cache; it paints at once while cached (the default 5 minutes after last use), and refreshes behind |
| Scroll position | new: `routes/chat/scrollMemory.ts`, a module `Map<threadId, { fromBottom, lastId }>`. `useThreadScroll` saves the distance from the end on scroll while the owner is away from the end, and forgets it when they are at the end. On mount, if there is a memory and the newest row is still `lastId`, it opens at that distance and does not stick; otherwise it opens at the end, as now (something new arrived: show it). Closing a tab forgets its memory. Lost on reload. |
| No header flash | the chat's loading and error states draw no bar on wide screens either |

Later, if switching still feels slow: prefetch a tab's transcript on hover or focus.

---

## 5. Multiplexing

v1, all from data the app already has:

- **A mark on every background tab**: working, needs you, failed, unread count (section 2). The
  strip is the dashboard: a glance says which of the chats at hand moved.
- **Tabs stay on every screen** (wide): answer something in Review, click back into the chat.
- **One step back to work**: Alt+. or Alt+, from anywhere, and from a screen that is not a chat
  it returns to the chat last looked at (row 21).
- **One strip for all agents**, stable order, one tab per chat: a chat is always in the same
  place.
- **The sidebar is unchanged** and still says who is busy for chats without a tab; its lime
  "needs you" pill still names what waits. Lime on a tab and lime in the list mean the same.
- **The quick switcher already exists**: Ctrl/Cmd+K, the jump sheet, lists every chat with its
  face. Nothing new is built for v1.

Later, in the order they would earn their place:

1. The jump sheet lists the open tabs first when the query is empty.
2. A sidebar toggle in the bar (the reference has it): hide the chat list, give the chat the
   width. Stored per browser. Most useful on a tablet.
3. "Open in a background tab" on a sidebar row's menu.
4. Back and forward arrows in the bar, for the installed app, which has no browser buttons.
5. Drag to reorder; pin.
6. Tabs synced across devices (needs an API).

---

## 6. Decisions and trade-offs, in one place

| Chosen | Cost accepted |
| --- | --- |
| The bar belongs to the shell; the chat portals its controls into it | one context plus `createPortal`; the chat's controls are not in the DOM order of the chat (they are in the bar, which is where they are seen) |
| Screens that are not chats keep their own bar under the tab bar | 104px of bars on those screens |
| Going to a chat always opens or focuses its tab | browsing six agents leaves six tabs; the cap of 12 and cheap closing absorb it |
| A new kit component, `WindowTabs` | kit work; needed because the kit's `Tabs` is an underline section switcher with panels, automatic activation and no close, and its USAGE says not to use it for routes |
| Remount per chat, with scroll memory | older pages loaded in a chat are fetched again after a switch if the memory points into them |
| `+` is always a menu | one more click than the old "New chat" button for the same agent; "…" keeps the direct one |

---

## 7. Build plan

Four steps. Step 1 alone moves the tabs into the top bar and removes the strip under the header.
A and B have no edge between them and can be built side by side; everything else is serial
because `Shell.tsx`, `ThreadScreen.tsx` and `layout.css` are shared.

```
A (kit WindowTabs) --+
                     +--> C (bar in the shell) --> D (slim the chat) --> F (shortcuts)
B (tab store)  ------+
E (scroll memory): no edge to any of them; touches only useThreadScroll + one new file
```

Step 1 = A + B + C. Step 2 = D. Step 3 = E + F. Step 4 = docs.

### Step 1: tabs in the top bar

**A. Kit: `WindowTabs`** (`packages/ui`)

Create `packages/ui/src/components/WindowTabs/{WindowTabs.tsx,WindowTabs.css,index.ts,USAGE.md}`;
add the CSS import to `packages/ui/src/styles.css` and the export to `packages/ui/src/index.ts`;
add the names to `packages/ui/test/index.test.ts`; write `packages/ui/test/WindowTabs.test.tsx`.
Mirror `components/Tabs` for file layout and `components/ChatRow` for a row with media, text and
a trailing slot.

```tsx
<WindowTabs aria-label="Open chats">              {/* role="tablist"; owns the key handling */}
  <WindowTab
    selected={boolean}
    tabStop={boolean}                             {/* the roving stop when nothing is selected */}
    media={ReactNode}
    label="Zine Editor"
    detail="Cover ideas"                          {/* optional, dim, after " · " */}
    mark={ReactNode}                              {/* optional state mark */}
    accessibleName="Zine Editor, Cover ideas, needs your OK"
    controls="shell-stage"
    onSelect={() => void}
    onClose={() => void}                          {/* omitted: not closable */}
    closeLabel='Close the tab "Zine Editor · Cover ideas"'
  />
</WindowTabs>
```

Behaviour in the kit: roving focus with Arrow Left/Right (wrap), Home, End; Enter/Space is the
button's own click; Delete calls `onClose` after moving focus to the right neighbour, else the
left; middle-click (`onAuxClick`, button 1) calls `onClose`; a tab that becomes `selected`
calls `scrollIntoView?.({ block: "nearest", inline: "nearest" })`.

CSS (tokens only, inside `@layer polvo.components`): the list is a flex row, `overflow-x: auto`,
`scrollbar-width: none`, tabs aligned to its bottom edge. A tab: `flex: 1 1 220px`,
`max-width: 220px`, `min-width: 112px`, 40px high, top corners `--polvo-radius-item`, text
`--polvo-text-muted`, transparent. Hover: `--polvo-hover-overlay` as `background-image`, text
`--polvo-text`; pressed: `--polvo-active-overlay`. Selected: `background-color: var(--polvo-bg)`,
1px `--polvo-border` on top and sides, `margin-bottom: -1px`, text `--polvo-text`, label
semibold. Declare the selected rule after `:hover` with the same specificity so a hovered
selected tab keeps its fill and only gains the overlay. The cross is hidden until the tab is
hovered or holds focus; with `@media (hover: none)` it shows on the selected tab. Focus ring:
`--polvo-focus-ring`, inset.

**B. Web: the tab store** (no UI)

Create `apps/web/src/layout/tabs.ts`: `MAX_TABS = 12`, the pure functions and the store of
section 4, `useOpenTabs()` (reads `useActiveSpaceId()`; returns `{ tabs, remoteRev, open, close,
closeOthers, closeAll, prune }`). Pattern: `state/activeSpace.ts`.
Create `apps/web/test/shell-tabs-model.test.ts`.

**C. Web: the bar in the shell**

Create:
- `apps/web/src/layout/useTabThreads.ts`: section 4; lift the `known` / `missing` / `gone` logic
  from `routes/chat/ChatTabs.tsx` (lines 61 to 82), without the agent filter and without
  `useAgentThreads`.
- `apps/web/src/layout/TabStrip.tsx`: maps the set to `WindowTab`s (label rules and marks of
  section 2; `agentSeed` from `lib/agents`, `faceOfThread`, the paused set from
  `useAgentStatus`), owns the Arrive and Prune effects and the close rules (rows 7 to 9).
- `apps/web/src/layout/OpenChatsMenu.tsx`: the `⌄` menu, taking a `trigger`; reused on the phone
  in step 2.
- `apps/web/src/layout/NewChatMenu.tsx`: the `+` menu.
- `apps/web/src/layout/TopBar.tsx`: `<header className="shell__bar">`: `TabStrip`, the two
  menus, the gap, and an empty context `<div>` (filled in step 2).
- `apps/web/src/layout/topbar.css`.
- `apps/web/test/shell-tabs.test.tsx`.

Change:
- `layout/Shell.tsx`: render `<TopBar />` when not a phone; `id="shell-stage"` on `<main>`.
- `layout/layout.css`: `--shell-bar-h`; from 768px the grid gains a row:
  `"strip roster bar" var(--shell-bar-h)` over `"strip roster stage"` (the roster and the rail
  span both rows); `.shell--focus` on a tablet keeps `bar` over `stage`; the phone grid is
  untouched. `.roster__bar` takes the height and the sunken tone from 768px. Add one class for
  kit buttons that sit on the sunken tone (the kit's ghost hover *is* that tone, so it would not
  show): `--_bg-hover: transparent; --_bg-active: transparent;` plus the two overlays as
  `background-image`, exactly as `.strip__item` does today. Use it on every button in both bars,
  the space switcher included.
- `routes/chat/ThreadScreen.tsx`: remove the `<ChatTabs>` block, its import and the `forgetTab`
  call in `setArchived` (row 12 is derived now).
- `routes/chat/AgentChats.tsx`: remove its use of `forgetTab`, if any (it is listed by grep for
  the old tabs module).
- Tests that named the old strip or its key: `apps/web/test/orchestration.test.tsx`,
  `wire-chats.test.tsx`, `child-chat-header.test.tsx`.

Delete: `routes/chat/ChatTabs.tsx`, `routes/chat/tabs.ts`, `routes/chat/tabs.css`,
`apps/web/test/chat-tabs.test.ts`, `apps/web/test/chat-tabs-strip.test.tsx`.

Kept as is: `Roster.tsx` (rows, counts, `useOpenAgentId`), `places.ts` (`subjectOf`),
`status.ts`, `api/threads.ts`, `drafts.ts`, `JumpSheet.tsx`, the whole chat body and composer.

After step 1 the chat still has its 56px header under the bar. That is step 2.

### Step 2: the chat has no header of its own

- `packages/ui/src/components/Screen/Screen.tsx` (+ `USAGE.md`, `packages/ui/test/Screen.test.tsx`):
  a prop `bar?: boolean`, default `true`. `false`: no `<header>`; the title is rendered as
  `<h1 className="polvo-sr-only">` so every screen still has its heading.
- Create `apps/web/src/layout/barSlot.tsx`: a context holding the bar's context element
  (`const [slot, setSlot] = useState<HTMLElement | null>(null)` in `Shell`, passed to `TopBar` as
  a callback ref) and `<BarContext>{children}</BarContext>`, which portals into it and renders
  nothing when there is no slot.
- `routes/chat/ThreadScreen.tsx`: build the "…" menu once. Wide: `PageScaffold bar={false}` and
  `<BarContext>` with `ParentBack` (child), the status, the folder button, the menu. Phone: the
  bar as today, with the sub-line rule of section 1 and `OpenChatsMenu` (trigger: `TabsIcon`
  with the count) before "…"; the standalone "New chat" icon button is removed there too (it is
  in "…"). The loading and error returns also pass `bar={false}` on wide.
  `statusLine` loses its `agent?.job` fallback where it feeds the header ("Ready" is not shown
  either: idle shows nothing).
- Phone tab switches call `navigate(to, { replace: true })` (row 5).
- `routes/chat/chat.css`: drop the `thread-sub` rules that only the wide header used.
- Tests: `apps/web/test/chat-flow.test.tsx`, `child-chat-header.test.tsx`,
  `orchestration.test.tsx`, `wire-chats.test.tsx` read the header (`thread-sub`, `thread-face`,
  `parent-link`, the "New chat with …" button). Move each assertion to where the thing now is:
  the status to the bar's context, the face to the selected tab, or run the case with
  `viewport: "phone"` when it is about the phone header.

### Step 3: shortcuts and scroll memory

- **F.** `apps/web/src/layout/useTabKeys.ts`, used by `TopBar`: one `keydown` listener on
  `document` (the shape of the Ctrl+K effect in `Shell.tsx`), section 3's table. `NewChatMenu`
  takes a controlled `open` so Alt+N can open it. Tooltips on `+` and on the cross name the keys.
- **E.** `apps/web/src/routes/chat/scrollMemory.ts` and a `memoryKey` option on
  `useThreadScroll.ts` (section 4); `ThreadScreen.tsx` passes the thread id; the store's `close`
  forgets the memory. Cases added to `apps/web/test/chat-history.test.ts` or a new
  `chat-scroll-memory.test.ts` for the pure part.

### Step 4: documents (after the browser check passes)

- `apps/web/src/routes/chat/DESIGN.md`: replace "An agent's chats: tabs above the chat" and the
  "Header" bullet of "Status through expressions"; fix "…in the header" under "Under more".
- `docs/prd-thread-tabs.md`: one line at the top, superseded by this document.
- `packages/ui/DESIGN-A.md` or `docs/design-system.md`: one paragraph on `WindowTabs` against
  `Tabs` (which is for sections of a page).

### Tests to write

Kit, `packages/ui/test/WindowTabs.test.tsx`:
- roles, `aria-selected`, one tab stop (selected; else the `tabStop` one);
- arrows wrap, Home and End; arrows do not call `onSelect`; Enter does;
- Delete calls `onClose` and focus lands on the right neighbour, else the left;
- middle-click closes; the cross has its label and is not a tab stop; no cross without `onClose`.

Model, `apps/web/test/shell-tabs-model.test.ts`:
- `openTab` appends once, refreshes `at`, and at 13 evicts the lowest `at` that is not the new one;
- `afterClose`: right, else left, else null;
- `parseTabs` survives junk, another `v`, missing fields;
- `migrateOld` merges the old keys, caps at 12, removes them, and does nothing when the new key
  exists;
- two spaces do not share a set.

On the mock, `apps/web/test/shell-tabs.test.tsx` (same helpers as the deleted
`chat-tabs-strip.test.tsx`: `renderApp`, `mountApp`, `startMockServer`, `user()`):
- a chat opened by URL is the selected tab and is saved under `polvo.tabs.v1.<space>`;
- tabs of two different agents sit in one strip; clicking the other agent's sidebar row adds a
  tab and does not replace the first; clicking it again adds nothing;
- the label: name alone for a main chat, name and title for another, the routine's title for a
  routine, the child's agent for a child chat (all three now *have* a tab: the reverse of the old
  "where the strip is left out" cases);
- closing the selected tab goes to its right neighbour, else its left, with `replace` (going
  back does not land on the closed chat's entry); it stays closed after `mountApp`;
- closing the only tab goes to `/`; closing a background tab leaves the URL alone;
- "Close the other tabs", "Close all tabs";
- a saved tab whose chat is deleted drops out; an archived one drops out unless it is on screen;
  archiving the chat on screen keeps its tab until you leave;
- `/chat/<unknown id>` shows "Couldn't open this chat." and leaves no tab behind;
- `+` lists the agents with the selected tab's agent first; picking one creates a chat for that
  agent (check through the mock API, as the old test did) and selects its tab;
- on `/review` and `/settings` the strip is there with no tab selected, and a click on a tab
  returns to the chat;
- `/chat/X/work/S` keeps X selected;
- a background tab says "working" and "needs your OK" in its accessible name (fixtures:
  `resume: false` keeps the working run);
- the old `polvo.chatTabs.<agent>` keys are migrated and removed;
- `viewport: "phone"`: no tablist; the chat's header has "Open chats"; picking a chat there
  replaces the history entry;
- step 3: Alt+. and Alt+, move and wrap; from `/review` Alt+. goes to the chat last looked at;
  Alt+W closes; none of them fire with a sheet open;
- the sidebar cases of the old file ("stays lit on a chat the sidebar lists / does not list")
  move here unchanged.

### Browser check (`agent-browser`, app on port 4410)

Do each in **light and dark**.

1. 1440px: one band across the top; the rail, the chat list's bar and the tab bar are the same
   tone and the same height; the hairline under the band is continuous except under the
   selected tab.
2. The selected tab is the same paper as the conversation and has no line under it. No header
   under the bar on a chat. The conversation starts right below.
3. Hover an unselected tab, then the selected one: the selected one is still clearly the selected
   one while hovered. Press and hold: same. Repeat for `+`, `⌄`, "…", the folder button and the
   space switcher on the sunken band (the hover must be visible on that tone).
4. Marks: a working tab, a needs-you tab, a failed tab, an unread tab. Each readable at a glance,
   lime only on needs-you, each different in shape. Hover: the cross replaces the mark.
5. Open 13 chats: 12 tabs remain, the strip scrolls, `+` and `⌄` have not moved, the selected
   tab is in view, there is no visible scrollbar.
6. Sidebar: click three agents, get three tabs; click the first again, no fourth. The agent's row
   is lit for each. Ctrl/Cmd-click a row opens a browser tab.
7. Close: selected (lands on the right neighbour), last on the right (lands on the left), only
   one (lands on Home), a background one (nothing else moves). Middle-click closes.
8. Back and Forward walk the chats you looked at. After closing a tab, one Back does not show it.
9. Review, Settings, Automations, Pages, Overview, All chats: tabs present, none selected, the
   page's own bar under them, a click on a tab returns.
10. A child chat and a routine's thread as tabs; the child's way back to its lead is in the bar.
11. Archive the chat on screen: the tab stays; go elsewhere: it is gone. Paste a bad chat URL: the
    error, and no tab.
12. Keyboard: Tab into the strip (one stop), arrows, Home, End, Enter, Delete; the focus ring is
    visible on both tones. Alt+. Alt+, Alt+W Alt+N in Chrome, Safari and Firefox, with the caret
    in the message box: no stray character typed, no browser action.
13. Type a draft, scroll up in a long chat, switch away and back: the draft and the place are
    there. Switch to a chat that got a new answer meanwhile: it opens at the end.
14. Two windows: close a tab in one, it goes in the other; the chat on screen in the other keeps
    its tab.
15. 1024px (tablet): tabs, `+`, `⌄`, "…" fit; no status pill, no folder button; nothing wraps.
16. **390px**: no strip. The chat header is one row: back, face, name, sub-line (chat title and
    status, no description), "Open chats" with its count, "…". All targets 44px. The menu lists
    the open chats; picking one switches; Back goes to the chat list, not the previous chat.
    Home, Review and Settings look as before.
17. Reload on a chat: same tabs, same selected. Open `/`: tabs there, none selected.

### Risks

- **The close race** (section 4, effect 1): the Arrive effect must not depend on the set. The
  test "closing the selected tab … stays closed" guards it.
- **Header assertions in existing tests** are many (step 2). Budget for them; do not delete a
  case, move it.
- **Hover on the sunken band**: the kit's ghost hover is invisible there. Checklist item 3.
- **Shortcuts on macOS and international layouts**: untested. If one misbehaves, drop it rather
  than swap it for a Ctrl or Cmd chord.
- **Old chats as tabs** refresh less often than listed ones (no poll on a single thread). They
  join the list as soon as they are active again.
- **`+` creates a chat on the server at once**, as "New chat" does today; empty chats can pile
  up. Not made worse, not fixed here.
- **Not broken on purpose**: the sidebar and its counts, the "needs you" pill, read-marking,
  drafts, the jump sheet, every non-chat screen, the phone layout outside the chat header.

---

## 8. For the owner

Each has a default, so nothing waits on an answer.

1. **`+`**: a menu of agents every time (default), or start at once with the agent of the tab on
   screen and offer the others only when no chat is on screen?
2. **Tabs on Review, Settings and the rest**: stay, with nothing selected (default), or show the
   bar on chats only?
3. **A sidebar click always opens or focuses a tab** and never replaces the one you are on, with
   12 as the cap (default). Say so if replacing the current tab feels more natural to you.
4. **The top band in the sunken tone**, continuous over the chat list's bar (default), or keep
   the chat list's bar on paper?
5. **The reference's sidebar toggle and back/forward arrows**: later (default), or in v1?
6. **Shortcuts**: Alt+. Alt+, Alt+W Alt+N (default). Other keys you would rather have?

---

## 9. Reorderable lists and the agent dropdown (lane 2 of the UI pass)

Three lists can be dragged, with a pointer, by touch after a short press, or from the keyboard
(Space lifts, arrows move, Space drops, Escape cancels, each step announced in a live region). All
use `Reorderable` from `@polvo/ui`.

| List | Where it draws | Where the order is stored |
| --- | --- | --- |
| Chat tabs | top bar (`TabStrip`) | the browser: `polvo.tabs.v1.<spaceId>`, the order of the `tabs` array; other windows follow through the storage event |
| App sections | section strip and phone dock (`MainDock`) | server, `nav_prefs.section_order`, per user per space |
| Sidebar agents | `Roster` | server, `nav_prefs.agent_order`, per user per space |

Settings is always last in the strip and the dock and cannot be dragged or displaced. A section
missing from the stored list keeps its default place after the stored ones. An agent missing from
the stored list comes after the stored ones in today's order; a stored id with no agent is ignored
and dropped on the next save. The 4-second poll does not move a row while one is lifted.

`GET` and `PUT /api/me/nav-prefs` (contract: `ui-qol-pass-nav.contract.md`) serve the lists; the
web reads them through `useNavPrefs()` (optimistic save, rolls back with a toast on failure).

Under each agent row a caret opens a dropdown: the main chat first, up to 5 other chats, and "See
all chats" (`/chats/:agentId`) when the agent has any other chat. The 5 are the chats the owner
last wrote in, newest first; chats never written in follow, newest created first. The active agent
opens by default; a choice made with the caret is saved in `nav_prefs.agent_open` and wins over
the default on every device. The chats tab lists agents only: routines no longer appear there, but
a routine thread still opens as a tab.
