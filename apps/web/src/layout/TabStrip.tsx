import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  AgentAvatar,
  CountBadge,
  Icon,
  Reorderable,
  Tooltip,
  TypingDots,
  WindowTab,
  WindowTabs,
} from "@polvo/ui";
import { useEffect, useRef } from "react";

import { RoutineMark } from "../components/RoutineMark";
import { SpaceRootMedia } from "../routes/folders/SpaceRootLabel";
import { fileIconOf } from "../routes/folders/fileKind";
import { parseSpaceTabId } from "../routes/folders/spaceUrls";
import { useStage } from "./panes/useStage";
import type { OpenChat } from "./useTabThreads";

/** A tab's 24px face: the agent's, a routine's bolt, a file's icon (a space file: its root's avatar or glyph), nothing while the chat is read. */
export function TabMedia({ chat }: { chat: OpenChat }) {
  if (chat.kind === "loading") return null;
  if (chat.kind === "file") return <Icon icon={fileIconOf(chat.label)} size={20} />;
  if (chat.kind === "space") {
    return chat.spaceRoot ? (
      <SpaceRootMedia root={chat.spaceRoot} />
    ) : (
      <Icon icon={fileIconOf(chat.label)} size={20} />
    );
  }
  if (chat.kind === "routine") return <RoutineMark size="sm" />;
  return <AgentAvatar seed={chat.seed} size={24} state={chat.face} />;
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
 * The open chats as window tabs: one per chat, any agent, in the order the owner left them (a new
 * tab opens at the end). Dragging a tab, or Space then the arrows on it, changes the place.
 */
export function TabStrip() {
  const { tabs, activeTab, selectTab, closeTab, reorder } = useStage();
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
        items={tabs.map((t) => ({ id: t.id, label: t.chat.title }))}
        itemClassName="shell-tabs__item"
        onReorder={reorder}
        renderItem={({ id }) => {
          const tab = tabs.find((t) => t.id === id)!;
          const chat = tab.chat;
          const selected = tab.id === active;
          const isFile = chat.kind === "file" || chat.kind === "space";
          return (
            <Tooltip
              content={tabHint(chat)}
              trigger={(tip) => (
                <WindowTab
                  {...tip}
                  className={isFile ? "shell-tab--file" : undefined}
                  selected={selected}
                  tabStop={!anySelected && tabs[0]?.id === tab.id}
                  media={<TabMedia chat={chat} />}
                  label={chat.label}
                  detail={chat.detail ?? undefined}
                  mark={<TabMark chat={chat} selected={selected} />}
                  accessibleName={chat.spoken}
                  controls="shell-stage"
                  onSelect={() => selectTab(tab.id)}
                  onClose={() => closeTab(tab.id)}
                  closeLabel={`Close the tab "${chat.title}"`}
                  closeTitle={selected ? "Close tab (Alt+W)" : "Close tab"}
                />
              )}
            />
          );
        }}
      />
    </WindowTabs>
  );
}
