import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { FileCodeIcon } from "@phosphor-icons/react/dist/csr/FileCode";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { ImageIcon } from "@phosphor-icons/react/dist/csr/Image";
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
import { parseSpaceTabId } from "../routes/folders/spaceUrls";
import { useOpenChats, type OpenChat } from "./useTabThreads";

const TEXT = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"]);
const CODE = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "css",
  "scss",
  "html",
  "xml",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "sql",
  "lua",
  "vue",
  "svelte",
  "graphql",
  "csv",
]);

/** A file's icon by its name: text, code, image, or a plain file. */
function fileIconOf(name: string) {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (TEXT.has(ext)) return FileTextIcon;
  if (CODE.has(ext)) return FileCodeIcon;
  if (IMAGE.has(ext)) return ImageIcon;
  return FileIcon;
}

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
  const { chats, active, select, close, reorder } = useOpenChats();
  const anySelected = chats.some((c) => c.id === active);
  const strip = useRef<HTMLDivElement>(null);
  // The selected tab stays in view as tabs load, move and the strip is sized (it is laid out
  // after the first render, so one scroll at mount can land on nothing).
  const order = chats.map((c) => c.id).join(",");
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
        items={chats.map((c) => ({ id: c.id, label: c.title }))}
        itemClassName="shell-tabs__item"
        onReorder={reorder}
        renderItem={({ id }) => {
          const chat = chats.find((c) => c.id === id)!;
          const selected = chat.id === active;
          const isFile = chat.kind === "file" || chat.kind === "space";
          return (
            <Tooltip
              content={tabHint(chat)}
              trigger={(tip) => (
                <WindowTab
                  {...tip}
                  className={isFile ? "shell-tab--file" : undefined}
                  selected={selected}
                  tabStop={!anySelected && chats[0]?.id === chat.id}
                  media={<TabMedia chat={chat} />}
                  label={chat.label}
                  detail={chat.detail ?? undefined}
                  mark={<TabMark chat={chat} selected={selected} />}
                  accessibleName={chat.spoken}
                  controls="shell-stage"
                  onSelect={() => select(chat.id)}
                  onClose={() => close(chat.id)}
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
