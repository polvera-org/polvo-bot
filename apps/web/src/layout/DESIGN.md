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
