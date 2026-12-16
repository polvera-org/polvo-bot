# Multiplexing: brainstorm, mockup notes, open questions

Mockup: `index.html` (double-click; no build, no network). Screenshots: `shots/` (a light-theme subset of the 20 states; the mockup renders all, in dark too).
Nothing in `polvo-bot` was changed.

Lens used for every call below: polvo as an agentic development environment, lived in all day by a
developer. Desktop keyboard use comes first; the phone has to degrade sanely, no more.

## 1. Brainstorm

### Core need
Two needs hide in the one word:

1. **Work beside**: an agent's chat next to the file or diff it is touching. Two or three panes. This is the daily one.
2. **Watch many**: several agents running, seen at once without clicking through tabs. Four to eight panes.

Tiling serves both, and a named, saved layout ("tab group") is what turns it from a trick into a workspace:
"Tabs refactor" = Ayan + `tabs.ts` + Vero, found again tomorrow on another machine.

### Where the proposal is strong
- Reuses things the owner already knows: tabs, the agent grid, the folder tree. No new place in the app.
- Split right / split below is the whole vocabulary. Easy to teach, maps onto sway.
- The empty pane as "Who do you need? / Or browse your files" is a good empty state: it is the home view, smaller.
- A group as a tab keeps one strip, one order, one mental model for "what I have open".

### Where it is weak, and what I did about it
| Weakness | Recommendation (in the mockup unless noted) |
| --- | --- |
| **The extra "where?" step taxes the most common action** (open in a tab) with one more click, every time. | A pick opens in a new tab at once; split right / split below are two small buttons on the same row, and modifiers in the palette. Toggle "After a pick" in the review bar to compare both. |
| **Right-click is the only door.** Invisible, and absent on touch. | Four doors: tab menu, two split buttons at the end of the top bar, the same buttons in every pane header, and drag a tab onto an edge of the stage. Plus keys. |
| **"Horizontally / vertically" is ambiguous** (sway's `splith` puts windows side by side; most people read it the other way). | Say "Split right" and "Split below" everywhere, as the open-mode step already does. |
| **Pure binary splitting halves forever**: three panes become 50/25/25. | Sway's real rule: a split in the parent's direction adds a sibling, so three in a row are thirds. Changing direction nests. |
| **8 panes on a 13" screen** is eight unreadable chats. | The cap stays 8, but a split is refused when a half would be under 240x150 px, with a sentence saying why. Zoom (Alt+F, or double-click the pane header) shows one pane full size and goes back. Toggle "Pane limit" to compare. |
| **Same chat open twice** means two composers, two scroll positions, two live streams of one thread. | One place only. Opening something already open takes you to it; asking to split with it moves it. |
| **Which pane has the keyboard?** | One active pane: paper header, ink title, a 2px ink rule on top. The others are the sunken band tone. The sidebar row follows the active pane. |
| **8 composers.** | Every chat pane keeps its own composer and its own draft; under 420px wide it becomes one compact line (container queries, no JS). |
| **No way to rearrange.** | Drag a pane header to another pane: an edge moves it there, the centre swaps. Alt+Shift+arrows swaps by keyboard. Dividers drag to resize. |
| **Group vs tab: when is it which?** | A tab with more than one pane is a group. One pane left: it is a plain tab again (its name is dropped, a toast says so). "Ungroup into tabs" turns every pane into a tab. |
| **What does a group look like in the strip?** | Its layout drawn small (the real tree, the active pane solid), its name, a pane count; the mark at the end is the worst state inside (needs you > working > unread). |
| **Phone.** The phone has no tab strip today, and little room. | The tab strip stays on screen, in the phone's header, and scrolls sideways (the app hides it under 768px today and has only the button with the count; that button stays at the end). A group is one of the tabs. A group shows two panes at a time, upper and lower half. More than two go in pairs, in reading order: the pairs are a second row of tabs. Tap one, or swipe across that row or a pane header, to cycle. An odd pane out gets the full height. "Up" goes to the chat list, never through pairs. A phone does not split. To settle in the build: with the keyboard open, the pane being typed in should take the full height. Tablet: two panes at most (not mocked). |
| **Finding a file by drilling folders is slow for a developer.** | Keep the drill-down in "+", and add "Open anything" (Ctrl+K, the jump sheet grown up): type a name, Enter = tab, Ctrl+Enter = split right, Shift+Enter = split below. |
| **The chat does not know about the pane next to it.** | "Open beside" on an agent's "Edited file" row opens that file, on its Changes view, to the right of the chat. This is the one flow that makes it feel like an ADE instead of tabs with dividers. |

### Keyboard (sway-like, Alt as the modifier; all work in the mockup)
`Alt+arrows` or `Alt+hjkl` focus · `Alt+Shift+arrows` move (swap) · `Alt+\` split right · `Alt+-` split below ·
`Alt+F` zoom · `Alt+W` close pane (the app's close-tab key, now pane-first) · `Alt+R` rename group ·
`Alt+1..9` go to tab · `Ctrl/Cmd+K` open anything. Not built: resize by key, sway's tabbed/stacked containers.

### What persists (proposal)
On the server, per user and space, with the tab order: for each group its tree, the sizes as fractions, the name,
and which pane was active. Per device only: zoom, drafts, scroll. A smaller device reads the same tree and shows
fewer panes without writing anything back.

### Alternative direction (not what I recommend, but the honest cheaper one)
**"Beside" only**: no tree, no groups. One side pane per tab, opened by "Open beside". It covers need 1 for about a
third of the work and nothing of need 2. Given the owner lives in tiled layouts all day, I would not stop there;
I would use it as the first slice shipped (the tree model already in place, the cap set to 2), then raise the cap.

### Recommendation
**Go, with changes.** Keep: panes in a tab, up to 8, groups named and synced. Change: no forced "where?" step,
"right/below" wording, sibling-adding splits, the readable-size guard plus zoom, one-place rule, more doors than
right-click, drag and keys to rearrange, "Open beside" from tool rows, the palette.

## 2. What the mockup shows and how to drive it

The top strip marked MOCKUP is not part of polvo: view (desktop / phone), "after a pick" (the proposed step vs.
opening at once), pane limit, three starting states, a guide, light / dark. State is kept in localStorage, so a
reload stands in for "synced from the server".

- **Start: Group**: "Tabs refactor" = Ayan | (`tabs.ts` changes over Vero). Click panes, drag dividers, zoom.
- **Start: Plain tabs**: build a group from nothing. Right-click the Ayan tab, Split right: the empty pane with
  the agent grid and an "Or browse your files" button. It opens the Folders place in the sidebar; the pane stays
  empty and active, and the file you pick there fills it. With no empty pane active, a picked file opens in a new tab.
- **"+"**: agents, "Open a file" (folders only, drill down, back arrow), then the "Where?" step (Enter / R / B).
  Switch "After a pick" to see the same picker without the step.
- **Right-click in a conversation**: the pane body opens the same menu as its tab, scoped to that pane
  (Close pane, Close group, Close other tabs, Split right / below on this pane, Rename / Ungroup for groups).
  With text selected, "Copy" sits on top and copies the selection. The composer keeps the browser's native menu
  (cut / copy / paste / spelling), the least surprising choice for a text field. Shots 19 and 20.
- **Rename**: double-click a group tab, or Alt+R, or the tab menu.
- **Close**: the cross in a pane header, Alt+W; close the second-to-last pane to see the group become a tab.
- **Drag**: a plain tab onto the stage (edge = split there); a pane header onto another pane (edge or centre).
- **"Open beside"** in Ayan's or Iza's chat. **Send** a message in any composer (canned reply).
- **Start: 8 panes**, then try to split: the limit message. Set "Pane limit" to "8, if readable" and split a
  small pane: the readable-size message.
- **View: Phone**: the same group, two panes at a time (upper and lower half). "Start: 8 panes" shows four pairs to cycle
  through. The tabs button shows the count, lists open tabs and closes them; the arrow goes up to the list.

Chrome that is static on purpose: the icon strip, the space switcher, tab reordering by drag in the strip,
the agents' real states. Fonts are the app's own files copied into `fonts/`.

## 3. Decisions I made that the owner should confirm
1. Menu words are "Split right" / "Split below", not "horizontally" / "vertically".
2. A chat or file is open in one place only; a second open moves or focuses it.
3. One pane left = plain tab again, the group's name is dropped (even a name you typed).
4. A split in the parent's direction adds a sibling at half the pane's size (sway), not a nested half.
5. Cap 8, plus a readable minimum of 240x150 px per pane, plus zoom.
6. Plain tabs have no pane header (they look as today); group panes get a 34px header.
7. A group cannot be dropped into another group; one of its panes can.
8. A sidebar click focuses the chat where it is open; else fills the active pane if it is empty; else a new tab.
9. On the phone: the tab strip in the header, two panes of a group at a time, pairs as a second row of tabs, no splitting, "up" never walks pairs.
10. Closing a group closes its panes as tabs would close; agents keep running.

## 4. Open questions (one line each)
1. "Where?" step: always ask (as proposed), or open in a tab at once with split buttons on the row?
2. Cap: a hard 8 at any size, or 8 with the readable-size guard?
3. May the same file be open in two panes (two places in one file), even if a chat may not?
4. Should a renamed group survive going down to one pane, as a "group of one"?
5. Are split sizes synced across devices, or per device like the sidebar width?
6. Tabs are per browser today (`localStorage`, `polvo.tabs.v1.<spaceId>`): do all tabs move to the server with this, or only groups?
7. Does a group count as 1 toward the 12-tab limit, and is a group ever evicted? (I would say 1, and never.)
8. Should closing a group ask first when it holds more than N panes, or is Undo enough?
9. On the phone: should "Open beside" add a pane to the group, or open a plain tab (mockup: plain tab)?
10. Do you want sway's tabbed / stacked containers (several things in one pane) later, or is that out for good?
11. Is Alt the right modifier, given the app's Alt+W and Alt+. today, or a leader key?
12. Should Polvo (the lead) be able to build a group for you ("put Ayan and his file side by side")?

## 5. Rough build size, if we go ahead

Biggest cost is not the tiling; it is that the stage today is one routed screen and the URL says what is on it.

| Part | Where | Size |
| --- | --- | --- |
| Layout tree: split, close, move, sizes, cap, pure and tested | `apps/web/src/layout/tabs.ts` (+ new `layout.ts`) | S |
| Pane host: render a tree of panes, dividers, focus, zoom | `Shell.tsx`, new `Panes.tsx`, `layout.css`; a `SplitView` in `packages/ui` | M |
| **Screens that mount without the router**: chat and file screens read the route, portal their controls into the top bar (`BarSlot`), keep scroll per thread, guard unsaved edits | `routes/chat/ThreadScreen.tsx`, `ThreadBar.tsx`, `routes/folders/FileScreen.tsx`, `SpaceFileScreen.tsx`, `barSlot.tsx`, `scrollMemory.ts`, `LeaveGuard.tsx`, `router.tsx` | **L, the risky one** |
| URL for a group and its active pane (deep links, back button, push notification clicks) | `router.tsx`, `useTabThreads.ts`, `lib/back.ts`, `lib/push.ts` | M |
| Group tab, tab menu, rename, aggregate mark | `TabStrip.tsx`, `WindowTabs` in `packages/ui`, `topbar.css` | M |
| Picker ("+" with folders, where-step or row buttons), empty pane | `NewChatMenu.tsx`, `routes/chat/Home.tsx`, `FolderTree.tsx` | M |
| Keys, palette | `useTabKeys.ts`, `JumpSheet.tsx` | S to M |
| Drag tab / pane to an edge | `TabStrip.tsx` (`Reorderable` clash to solve), `Panes.tsx` | M |
| "Open beside" from tool rows, Changes view in a pane | `routes/chat/ToolCalls.tsx`, `FileViewer.tsx` | S |
| Phone tab strip and pairs, tablet 2-pane rule | `TabStrip.tsx`, `layout.css`, `ThreadBar.tsx`, `OpenChatsMenu.tsx`, `lib/viewport.ts` | S to M |
| Server: groups (tree, sizes, name) per user and space; today tabs are not on the server at all | `nav_prefs` or a new `tab_layouts` table, `/api/me/nav-prefs` contract in `@polvo/shared`, mock domain, conflict rule between two devices (last write wins per group) | M |

Suggested slices: (1) tree + pane host + router-free screens, cap 2, local only; (2) cap 8, keys, zoom, group tab
and rename; (3) server sync; (4) drag, palette, "Open beside", phone pairs. Slice 1 is roughly half of the total.
