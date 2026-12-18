import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { SquareSplitVerticalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitVertical";
import { AgentAvatar, Icon, IconButton, Menu, MenuItem, MenuSeparator, useToast } from "@polvo/ui";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { FolderEntryDto } from "@polvo/shared";

import {
  errorMessage,
  useAgents,
  useCreateThread,
  useFolderTree,
  useThreads,
  useWorkspaces,
  type Agent,
  type Thread,
} from "../api";
import { agentSeed } from "../lib/agents";
import { fileIconOf } from "../routes/folders/fileKind";
import { fileTabId } from "../routes/folders/urls";
import { useOpenChoices, type OpenChoices } from "./panes/OpenItems";
import { useStage } from "./panes/useStage";

/**
 * Who "+" offers: every agent the owner can talk to, the one on the selected tab first, then the
 * rest in the chat list's order (newest activity first), then any the list does not carry yet.
 */
export function newChatAgents(
  agents: readonly Agent[],
  threads: readonly Thread[],
  firstId: string | null,
): Agent[] {
  const talkable = agents.filter((a) => a.directChat !== false);
  const rank = new Map<string, number>();
  threads.forEach((t, i) => {
    if (t.kind === "agent" && t.isDefault !== false && t.agentId && !rank.has(t.agentId))
      rank.set(t.agentId, i);
  });
  const order = (a: Agent) =>
    a.id === firstId ? -1 : (rank.get(a.id) ?? threads.length + talkable.indexOf(a));
  return [...talkable].sort((a, b) => order(a) - order(b));
}

/** The folder level "Open a file" shows: a folder of the space at a path ("" is its root). */
interface Level {
  id: string;
  name: string;
  path: string;
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** A folder row's label: its name, and a caret at the end saying it opens. */
function Drill({ name }: { name: string }) {
  return (
    <span className="new-menu__drill">
      <span className="new-menu__name">{name}</span>
      <Icon icon={CaretRightIcon} className="new-menu__more" />
    </span>
  );
}

/** One file of the drill-down: a click opens it in a tab; two small buttons split beside. */
function FileRow({
  level,
  entry,
  choices,
}: {
  level: Level;
  entry: FolderEntryDto;
  choices: OpenChoices | null;
}) {
  const { open } = useStage();
  const content = fileTabId(level.id, entry.path);
  return (
    <div className="new-menu__file">
      <MenuItem
        className="new-menu__open"
        icon={<Icon icon={fileIconOf(entry.path)} />}
        title={entry.path}
        onSelect={() => open(content, "tab")}
      >
        {entry.name}
      </MenuItem>
      {choices ? (
        <>
          <MenuItem
            className="new-menu__split"
            aria-label={`Split right: ${entry.name}`}
            title="Split right"
            disabled={choices.full}
            onSelect={() => choices.open(content, "right")}
          >
            <Icon icon={SquareSplitHorizontalIcon} />
          </MenuItem>
          <MenuItem
            className="new-menu__split"
            aria-label={`Split below: ${entry.name}`}
            title="Split below"
            disabled={choices.full}
            onSelect={() => choices.open(content, "below")}
          >
            <Icon icon={SquareSplitVerticalIcon} />
          </MenuItem>
        </>
      ) : null}
    </div>
  );
}

/** The entries of one folder level, read when it is opened. Only folders and files are offered. */
function FolderLevel({
  level,
  choices,
  onEnter,
}: {
  level: Level;
  choices: OpenChoices | null;
  onEnter: (next: Level) => void;
}) {
  const tree = useFolderTree(level.id, level.path);
  if (tree.isPending) return <MenuItem disabled>Loading…</MenuItem>;
  if (tree.isError) return <MenuItem disabled>Couldn't read this folder</MenuItem>;
  const entries = tree.data.entries.filter((e) => e.kind === "folder" || e.kind === "file");
  const more = tree.data.total - tree.data.entries.length;
  return (
    <>
      {entries.length === 0 ? <MenuItem disabled>Nothing here</MenuItem> : null}
      {entries.map((e) =>
        e.kind === "folder" ? (
          <MenuItem
            key={e.path}
            icon={<Icon icon={FolderIcon} />}
            onClick={(ev) => {
              ev.preventDefault();
              onEnter({ ...level, path: e.path });
            }}
          >
            <Drill name={e.name} />
          </MenuItem>
        ) : (
          <FileRow key={e.path} level={level} entry={e} choices={choices} />
        ),
      )}
      {tree.data.truncated && more > 0 ? <MenuItem disabled>{more} more not shown</MenuItem> : null}
    </>
  );
}

/**
 * What "+" shows: "New chat with" the agents, then "Open a file": the owner's folders, and, once
 * one is picked, its entries a level at a time under a back arrow. It lives only while the menu is
 * open, so a folder is read when it is opened.
 */
function NewChatBody({ agents, start }: { agents: Agent[]; start: (agentId: string) => void }) {
  const workspaces = useWorkspaces().data ?? [];
  const choices = useOpenChoices();
  const [level, setLevel] = useState<Level | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  // A click on a folder or the back arrow replaces the rows: put the focus on the first of the new.
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    const first = box.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)');
    first?.focus();
  }, [level]);

  const back = (l: Level): Level | null =>
    l.path === "" ? null : { ...l, path: parentOf(l.path) };

  return (
    <div role="none" ref={box}>
      {level ? (
        <>
          <MenuItem
            icon={<Icon icon={ArrowLeftIcon} />}
            onClick={(ev) => {
              ev.preventDefault();
              setLevel(back(level));
            }}
          >
            {level.path === "" ? level.name : level.path}
          </MenuItem>
          <MenuSeparator />
          <FolderLevel
            key={`${level.id}/${level.path}`}
            level={level}
            choices={choices}
            onEnter={setLevel}
          />
        </>
      ) : (
        <>
          {agents.length === 0 ? (
            <MenuItem disabled>No agents to talk to yet</MenuItem>
          ) : (
            agents.map((a) => (
              <MenuItem
                key={a.id}
                icon={<AgentAvatar seed={agentSeed(a)} size={20} />}
                onSelect={() => start(a.id)}
              >
                {a.name}
              </MenuItem>
            ))
          )}
          {workspaces.length > 0 ? (
            <>
              <MenuSeparator />
              <div className="new-menu__title polvo-label">Open a file</div>
              {workspaces.map((w) => (
                <MenuItem
                  key={w.id}
                  icon={<Icon icon={FolderIcon} />}
                  onClick={(ev) => {
                    ev.preventDefault();
                    setLevel({ id: w.id, name: w.name, path: "" });
                  }}
                >
                  <Drill name={w.name} />
                </MenuItem>
              ))}
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * "+" in the top bar: "New chat with" the agents (a pick starts a chat and opens it as a new tab
 * at the end), then "Open a file" (multiplexing blueprint 2.12). Always a menu, on any screen: one
 * control, one behaviour.
 */
export function NewChatMenu() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const create = useCreateThread();
  const agents = useAgents().data ?? [];
  const threads = useThreads().data ?? [];
  const activeChat = useStage().activeTab?.chat;
  const list = newChatAgents(agents, threads, activeChat?.agentId ?? null);

  const start = (agentId: string) =>
    create.mutate(
      { agentId },
      {
        onSuccess: (t) => void navigate(`/chat/${t.id}`),
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't start a chat. Try again."),
            variant: "danger",
          }),
      },
    );

  return (
    <Menu
      aria-label="New chat with…"
      placement="bottom-start"
      className="new-menu"
      trigger={(p) => (
        <IconButton
          {...p}
          data-shell-new-chat=""
          className="on-band"
          icon={<Icon icon={PlusIcon} />}
          aria-label="New chat"
          title="New chat with…"
          disabled={create.isPending}
        />
      )}
    >
      <NewChatBody agents={list} start={start} />
    </Menu>
  );
}
