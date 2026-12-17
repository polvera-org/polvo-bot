# Layout: navigation lists

The shell's design is in [docs/plans/chat-shell.design.md](../../../../docs/plans/chat-shell.design.md);
section 9 there covers what follows.

| List | Component | Order lives in | Pure ordering |
| --- | --- | --- | --- |
| Chat tabs | `TabStrip.tsx` | the server (`/api/me/tab-layout`), cached in `localStorage` `polvo.tabs.v2.<spaceId>` (`panes/store.ts`, `panes/sync.ts`) | `reorderTabs` in `panes/ops.ts` |
| App sections | `MainDock.tsx` (strip and phone dock) | `nav_prefs.section_order` | `orderPlaces`, `storedAfterMove` in `places.ts` |
| Sidebar agents | `Roster.tsx` | `nav_prefs.agent_order` | `orderRows` in `roster-order.ts` |
| Agent dropdown open or closed | `AgentChatsFold.tsx` | `nav_prefs.agent_open` | none: an entry wins, else open for the active agent |

- Server prefs come from `useNavPrefs()` (`src/api/navPrefs.ts`); mock mode serves the same routes
  from `src/mock/domains/navPrefs.ts`.
- Settings (`foot: true` in `places.ts`) is last and pinned in both the strip and the dock.
- Drag, touch and keyboard handling is `Reorderable` in `@polvo/ui`; the layout only passes ids,
  the pinned ids and `onReorder`.

## The stage: tabs of panes

The design is [docs/plans/multiplexing-blueprint.md](../../../../docs/plans/multiplexing-blueprint.md)
(sections 2.4 to 2.6) and the mockup on the `docs/multiplexing-mockup` branch.

| Piece | Where | Rule |
| --- | --- | --- |
| The tab on stage, drawn | `panes/TabStage.tsx` | A plain tab is its one pane, no header. A group is its tree of `SplitView`s (phone: the active pane alone, until step 11d). |
| A pane's screen | `panes/hosts.tsx` | Rendered through a portal into a host per pane; the tree draws only slots. A split, a close or a zoom moves the host, never remounts the screen. |
| A pane's header, active styling | `panes/PaneFrame.tsx`, `panes/panes.css` | 34 px: face, name, detail, working or needs-you mark, then Split right, Split below, Zoom, Close. The active pane (the one the address names) is paper with a 2 px ink rule. |
| The group tab | `TabStrip.tsx` (`groupState`, `groupSpoken`) | Layout glyph, name (typed or automatic), pane count, worst state: needs you, failed, working, unread. |
| The empty pane | `panes/EmptyPane.tsx` | "Who do you need?": a face opens that agent's main chat in the pane. Its address is `/tabs/<tabId>`. |
| Actions | `panes/usePanes.ts` (`paneActions`) | One op from `panes/ops.ts` each; the address follows the active pane with replace. The only pane host file that reads the store. |
| Unsaved text | `panes/guard.ts` | One question: the active pane's text first, then the others in reading order. Moving between panes of a tab never asks. |
| Zoom, stage size | `panes/zoom.ts`, `panes/stageSize.ts` | Per device, in memory. The size guard (240 x 150 px a half) uses the measured stage; unmeasured, only the 8-pane cap applies. |

In a group the pane header stands for a screen's bar: the screen's own controls (`PageScaffold`
actions, `BarContext`) show at the top bar's end while its pane is the active one.
