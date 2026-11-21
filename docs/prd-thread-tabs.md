> Superseded by [docs/plans/chat-shell.design.md](plans/chat-shell.design.md): the open chats are
> window tabs in the shell's top bar, across agents. This document is kept as history.

# PRD: Chat tabs (threads as tabs in the chat header)

Status: draft · Owner: Nicolas · 2026-11-20

## Problem

Today an agent's extra chats live in two places that are hard to use while working:

- **Sidebar** (`layout/Roster.tsx`, `AgentGroup`): a caret under the agent folds open the
  latest five other chats, "New chat" and "All chats". Closed by default, so you lose sight of
  the chats you are juggling.
- **Chat header** (`routes/chat/ThreadScreen.tsx`): a "New chat" button plus a ⋯ menu
  ("All chats with X", rename, archive). Switching means leaving for `/chats/:agentId`
  (`AgentChats.tsx`) and coming back.

Result: switching between two or three parallel chats with one agent takes 2–3 clicks and a
page change, and you can't see at a glance which of them is busy or needs you.

## Inspiration

openbot.run puts the agent's chats in the chat header: a pill with the agent (click = main
chat), one tab per open thread, a `+` for a new thread, and a `⌄` menu with every thread
(plus an Archived group). Open tabs and their order are kept per device.

## Goal

Switch between an agent's chats in one click, without leaving the chat, and see each chat's
state (working, needs you, failed, unread) on its tab.

Non-goals (v1): tabs across different agents, drag-to-reorder, split view, syncing open tabs
across devices, changing the server's thread model.

## User stories

1. I'm in a chat with an agent: I see its main chat and my open chats as tabs above the
   conversation, and click one to switch instantly.
2. I click `+`: a new chat opens as a new tab, ready to type.
3. A background chat finishes or needs me: its tab shows it (same face/status as the sidebar).
4. I close a tab: the chat is not archived, just hidden from the strip; I can reopen it from
   the `⌄` menu.
5. I want an older or archived chat: `⌄` lists all chats (recent first, Archived group) and
   opening one adds it as a tab.
6. On my phone: the strip scrolls sideways; `⌄` is always reachable.

## Scope v1

**Header tab strip** (new component, e.g. `routes/chat/ChatTabs.tsx`, on `ThreadScreen`):
- Agent pill first = the main chat (cannot close, rename or archive, as today).
- One tab per open chat: title, status dot via `faceOfThread`, close `×` on hover/focus.
- `+` creates a chat (`useCreateThread`) and opens it as the active tab.
- `⌄` menu: open chats, recent others, Archived group, "All chats" link to `/chats/:agentId`.
- Rename/Archive stay in the existing ⋯ menu; archiving a chat also closes its tab.
- Hidden for automation threads and children (they keep their current header).

**Open-tab state:** per agent, per device, in localStorage (same pattern as the Roster's
open/closed state). A chat is opened as a tab automatically when you navigate to it from
anywhere (sidebar, link, notification). Cap ~8 tabs; opening a 9th drops the least recent.

**Sidebar:** keep the agent row; replace the folded list of five chats with a simple badge
("3 chats", busy/needs-you dot). Drop the caret once tabs ship. Removing it fully can be a follow-up.

**Keyboard/a11y:** `role="tablist"`, arrow keys between tabs, `Ctrl/⌘+W`-style shortcuts
out of scope (browser conflict); maybe `Alt+←/→` later.

**Data:** no API or DB changes. Uses `useAgentThreads`, `useThreads`, `useCreateThread`,
`useEditThread`. Mock fixtures need a few chats per agent for the stories/tests.

## Open questions

1. Should the main chat be a tab (Polvo today) or the agent pill (openbot)? Proposal: the pill.
2. Close tab vs archive: is "close" enough, or do people expect it to archive?
3. Should a lead's running children (ChildrenStrip) also appear as tabs? Proposal: no, v2.
4. Remove the sidebar list of other chats entirely, or keep it for agents you're not in?

## Success

- Switching chats with the same agent: 1 click, no page change.
- Fewer visits to `/chats/:agentId`.
- No regression on mobile header width (tabs scroll, `+`/`⌄` stay pinned).

## Rollout

1. PR 1: `ChatTabs` + open-tab store + tests (behind no flag; small surface).
2. PR 2: slim the sidebar (`Roster.tsx`) and update `routes/chat/DESIGN.md`.
