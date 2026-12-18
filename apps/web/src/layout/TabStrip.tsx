import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  AgentAvatar,
  CountBadge,
  Icon,
  PaneGlyph,
  Reorderable,
  Tooltip,
  TypingDots,
  WindowTab,
  WindowTabs,
} from "@polvo/ui";
import { MAX_PANES } from "@polvo/shared";
import { useEffect, useRef } from "react";

import { RoutineMark } from "../components/RoutineMark";
import { useIsDesktop } from "../lib/viewport";
import { SpaceRootMedia } from "../routes/folders/SpaceRootLabel";
import { fileIconOf } from "../routes/folders/fileKind";
import { parseSpaceTabId } from "../routes/folders/spaceUrls";
import { dragDrop, dragEnd, dragOver } from "./panes/dragState";
import { layoutRects } from "./panes/geometry";
import { requestRename, useRenaming, useTabMenu } from "./panes/PaneMenu";
import { useStage, type StagePane, type StageTab } from "./panes/useStage";
import type { OpenChat } from "./useTabThreads";

/**
 * A tab's face, 24px (20px in a pane header): the agent's, a routine's bolt, a file's icon (a space
 * file: its root's avatar or glyph), nothing while the chat is read.
 */
export function TabMedia({ chat, size = 24 }: { chat: OpenChat; size?: 20 | 24 }) {
  const icon = size === 24 ? 20 : 16;
  if (chat.kind === "loading") return null;
  if (chat.kind === "file") return <Icon icon={fileIconOf(chat.label)} size={icon} />;
  if (chat.kind === "space") {
    return chat.spaceRoot ? (
      <SpaceRootMedia root={chat.spaceRoot} />
    ) : (
      <Icon icon={fileIconOf(chat.label)} size={icon} />
    );
  }
  if (chat.kind === "routine") return <RoutineMark size="sm" />;
  return <AgentAvatar seed={chat.seed} size={size} state={chat.face} />;
}

/**
 * The state at the end of a tab. At 24px the face draws no glyph, so each state that matters has
 * a mark of its own shape, never colour alone. The selected tab shows no unread count.
 */
export function TabMark({ chat, selected }: { chat: OpenChat; selected: boolean }) {
  if (chat.kind === "file" || chat.kind === "space") return null;
  switch (chat.face) {
    case "working":
      // The kit's loader as it is, coloured only: `tab-mark` is a grid that centres one glyph and
      // would stack the three dots.
      return <TypingDots label="" className="tab-mark--working" />;
    case "needs-you":
      return (
        <span className="tab-mark tab-mark--needs">
          <Icon icon={HandPalmIcon} size={10} weight="fill" />
        </span>
      );
    case "failed":
      return (
        <span className="tab-mark tab-mark--failed">
          <Icon icon={XIcon} size={12} />
        </span>
      );
    case "done":
      return selected ? null : <CountBadge count={chat.unread} tone="accent" />;
    default:
      return null;
  }
}

/** The tooltip of a tab: a file's whole path (with its folder), else the tab's words. */
export function tabHint(chat: OpenChat): string {
  if (chat.kind === "file" && chat.file) {
    return chat.detail ? `${chat.detail}/${chat.file.path}` : chat.file.path;
  }
  if (chat.kind === "space") {
    const path = parseSpaceTabId(chat.id);
    if (path) return chat.detail ? `${chat.detail}: ${path}` : path;
  }
  return chat.title;
}

/**
 * The worst state inside a group, for the mark at the end of its tab: needs you, then failed, then
 * working, then the unread total of its chats (multiplexing blueprint 2.11). `chat` is the pane
 * whose state it is (none for an unread total or nothing).
 */
export function groupState(panes: readonly StagePane[]): {
  face: "needs-you" | "failed" | "working" | "done" | "idle";
  unread: number;
  chat: OpenChat | null;
} {
  const chats = panes.flatMap((p) => (p.chat ? [p.chat] : []));
  for (const face of ["needs-you", "failed", "working"] as const) {
    const chat = chats.find((c) => c.face === face);
    if (chat) return { face, unread: 0, chat };
  }
  const unread = chats.reduce((n, c) => n + c.unread, 0);
  return { face: unread > 0 ? "done" : "idle", unread, chat: null };
}

/** A group's tab in words: its name, its size, and the state that matters inside. */
export function groupSpoken(tab: StageTab): string {
  const state = groupState(tab.panes);
  const size = `group of ${tab.panes.length} panes`;
  if (state.chat?.status) return `${tab.name}, ${size}, ${state.chat.label} ${state.chat.status}`;
  if (state.unread > 0) return `${tab.name}, ${size}, ${state.unread} new`;
  return `${tab.name}, ${size}`;
}

/** The mark at the end of a group's tab: its worst state, in the shapes of `TabMark`. */
function GroupMark({ tab, selected }: { tab: StageTab; selected: boolean }) {
  const state = groupState(tab.panes);
  return (
    <TabMark
      chat={{ ...tab.chat, kind: "agent", face: state.face, unread: state.unread }}
      selected={selected}
    />
  );
}

/** A group's face in the strip: its layout drawn small, the focus pane solid. */
export function GroupMedia({ tab }: { tab: StageTab }) {
  return <PaneGlyph rects={layoutRects(tab.root)} active={[tab.focus]} />;
}

/**
 * Whether a tab carried over a pane can ever drop there: a group's tab never (a group cannot go
 * into a group), and no plain tab into a group that already has the most panes. Then the drop
 * still refuses with its sentence, but no preview promises it. Room to split is not counted here:
 * `roomToSplit` guards the drop and its toast says so.
 */
function canPreview(id: string, tabs: readonly StageTab[], onStage: StageTab | null): boolean {
  if (tabs.find((t) => t.id === id)?.group) return false;
  return !(onStage?.group && onStage.id !== id && onStage.panes.length >= MAX_PANES);
}

/**
 * The open chats as window tabs: one per chat, file or group of panes, in the order the owner left
 * them (a new tab opens at the end). A group shows its layout drawn small, its name, its pane count
 * and the worst state inside. Dragging a tab, or Space then the arrows on it, changes the place.
 */
export function TabStrip() {
  const { tabs, activeTab, selectTab, closeTab, reorder, rename, drop } = useStage();
  // Only a desktop carries a tab out of the strip onto a pane (blueprint 2.13).
  const carryOut = useIsDesktop();
  const renaming = useRenaming();
  const tabMenu = useTabMenu();
  const active = activeTab?.id ?? null;
  const anySelected = active !== null;
  const strip = useRef<HTMLDivElement>(null);
  // The selected tab stays in view as tabs load, move and the strip is sized (it is laid out
  // after the first render, so one scroll at mount can land on nothing).
  const order = tabs.map((t) => t.id).join(",");
  useEffect(() => {
    const node = strip.current;
    if (!node) return;
    const show = () =>
      node
        .querySelector<HTMLElement>('[aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    show();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(show);
    watch.observe(node);
    return () => watch.disconnect();
  }, [order, active]);
  return (
    <WindowTabs ref={strip} aria-label="Open chats" className="shell-tabs">
      <Reorderable
        axis="horizontal"
        items={tabs.map((t) => ({ id: t.id, label: t.group ? t.name : t.chat.title }))}
        itemClassName="shell-tabs__item"
        onReorder={reorder}
        onDragMove={
          carryOut
            ? (id, point) => dragOver({ tabId: id }, point, canPreview(id, tabs, activeTab))
            : undefined
        }
        onDropOutside={
          carryOut
            ? (id, point) => {
                const hover = dragDrop({ tabId: id }, point);
                if (hover) drop({ tabId: id }, hover.leafId, hover.zone);
              }
            : undefined
        }
        onLiftChange={carryOut ? (on) => (on ? undefined : dragEnd()) : undefined}
        renderItem={({ id }) => {
          const tab = tabs.find((t) => t.id === id)!;
          const selected = tab.id === active;
          const tabStop = !anySelected && tabs[0]?.id === tab.id;
          if (tab.group) {
            return (
              <Tooltip
                content={`${tab.name} · group of ${tab.panes.length} · double-click to rename · right-click for more`}
                trigger={(tip) => (
                  <WindowTab
                    {...tip}
                    className="shell-tab--group"
                    selected={selected}
                    tabStop={tabStop}
                    media={<GroupMedia tab={tab} />}
                    label={tab.name}
                    count={tab.panes.length}
                    mark={<GroupMark tab={tab} selected={selected} />}
                    accessibleName={groupSpoken(tab)}
                    controls="shell-stage"
                    onSelect={() => selectTab(tab.id)}
                    onClose={() => closeTab(tab.id)}
                    editing={renaming === tab.id}
                    onRename={(name) => {
                      requestRename(null);
                      // Unchanged (the automatic name too) stays as it is; empty is automatic again.
                      if (name !== null && name !== tab.name) rename(tab.id, name);
                    }}
                    onDoubleClick={() => requestRename(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === "F2") requestRename(tab.id);
                    }}
                    onContextMenu={(e) => {
                      tip.onContextMenu();
                      tabMenu.onContextMenu(tab.id)(e);
                    }}
                    closeLabel={`Close the group "${tab.name}"`}
                    closeTitle={selected ? "Close group (Alt+W)" : "Close group"}
                  />
                )}
              />
            );
          }
          const chat = tab.chat;
          const isFile = chat.kind === "file" || chat.kind === "space";
          return (
            <Tooltip
              content={tabHint(chat)}
              trigger={(tip) => (
                <WindowTab
                  {...tip}
                  className={isFile ? "shell-tab--file" : undefined}
                  selected={selected}
                  tabStop={tabStop}
                  media={<TabMedia chat={chat} />}
                  label={chat.label}
                  detail={chat.detail ?? undefined}
                  mark={<TabMark chat={chat} selected={selected} />}
                  accessibleName={chat.spoken}
                  controls="shell-stage"
                  onSelect={() => selectTab(tab.id)}
                  onClose={() => closeTab(tab.id)}
                  onContextMenu={(e) => {
                    tip.onContextMenu();
                    tabMenu.onContextMenu(tab.id)(e);
                  }}
                  closeLabel={`Close the tab "${chat.title}"`}
                  closeTitle={selected ? "Close tab (Alt+W)" : "Close tab"}
                />
              )}
            />
          );
        }}
      />
      {tabMenu.menu}
    </WindowTabs>
  );
}
