import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { FolderOpenIcon } from "@phosphor-icons/react/dist/csr/FolderOpen";
import { LinkSimpleIcon } from "@phosphor-icons/react/dist/csr/LinkSimple";
import { LockIcon } from "@phosphor-icons/react/dist/csr/Lock";
import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import type {
  FolderDiskEntryDto,
  FolderDiskTreeDto,
  FolderGitStatus,
  FolderSourceDto,
  FolderTreeDto,
} from "@polvo/shared";
import {
  Icon,
  IconButton,
  Menu,
  TreeView,
  useToast,
  type TreeDragPoint,
  type TreeItem,
} from "@polvo/ui";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { reasonOf } from "../../api/client";
import { diskTreeQuery, useFolderSource, useRefreshFolder } from "../../api/folderDisk";
import { folderTreeQuery } from "../../api/folders";
import type { Workspace } from "../../api";
import { OpenItems, useOpenChoices } from "../../layout/panes/OpenItems";
import type { ContentDrag } from "../../layout/panes/dragState";
import { useContentDrag } from "../../layout/panes/useContentDrag";
import { useActiveSpaceId } from "../../state/activeSpace";
import { fileIconOf } from "./fileKind";
import { AheadBehind, ChangesCount, GitMark, statusWords } from "./GitMark";
import { folderKey, rootKey, type TreeState } from "./treeState";
import { fileTabId, fileUrl } from "./urls";

import "./folders-sidebar.css";

/** One entry of a listing, from the disk or from polvo's copy. */
export interface Entry {
  name: string;
  path: string;
  kind: "folder" | "file" | "link" | "submodule" | "other";
  sensitive: boolean;
  status: FolderGitStatus | null;
  changesInside: number;
}

interface Listing {
  entries: Entry[];
  total: number;
  truncated: boolean;
}

type Mode = "disk" | "copy";

/** "On disk · main" or "polvo's copy · main"; the reason polvo fell back goes in the title. */
export function sourceLabel(
  source: Pick<FolderSourceDto, "source" | "git"> | undefined,
  defaultBranch: string,
): string {
  if (!source) return "";
  if (source.source === "copy") return `polvo's copy · ${defaultBranch}`;
  return source.git?.branch ? `On disk · ${source.git.branch}` : "On disk";
}

const sr = (words: string) => <span className="polvo-sr-only">{`, ${words}`}</span>;

function nameOf(e: Entry) {
  // a folder's rollup words come with its ChangesCount; a file's status words are here
  const words = e.kind === "folder" ? "" : statusWords(e.status);
  const cls =
    e.status === "deleted"
      ? "folders-tree__name folders-tree__name--deleted"
      : e.status === "ignored"
        ? "folders-tree__name folders-tree__name--ignored"
        : "folders-tree__name";
  return (
    <span className={cls}>
      {e.name}
      {words ? sr(words) : null}
    </span>
  );
}

function iconOf(e: Entry, open: boolean) {
  if (e.kind === "folder") return <Icon icon={open ? FolderOpenIcon : FolderIcon} />;
  if (e.kind === "link") return <Icon icon={LinkSimpleIcon} />;
  if (e.sensitive) return <Icon icon={LockIcon} />;
  if (e.kind === "file") return <Icon icon={fileIconOf(e.path)} />;
  return <Icon icon={FileIcon} />;
}

const fromDisk = (e: FolderDiskEntryDto): Entry => ({
  name: e.name,
  path: e.path,
  kind: e.kind,
  sensitive: e.sensitive,
  status: e.status,
  changesInside: e.changesInside,
});

interface BuildInput {
  ws: Workspace;
  open: ReadonlySet<string>;
  selected: string | null;
  source: FolderSourceDto | undefined;
  /** The listings by path, as far as they are asked for. */
  lists: ReadonlyMap<string, UseQueryResult<Listing>>;
  /** A file row's menu (open it in a new tab or a split, #631); none when missing or null. */
  actionsOf?: (e: Entry) => ReactNode;
  /** File rows can be carried onto the stage (desktop, #824). */
  draggable?: boolean;
}

/** The folder's visible rows: its root, and under it whatever is open. */
export function buildFolderItems(input: BuildInput): TreeItem[] {
  const { ws, open, selected, source, lists, actionsOf, draggable } = input;
  const id = rootKey(ws.id);
  const label = sourceLabel(source, ws.defaultBranch);
  if (ws.status === "cloning") {
    return [
      {
        id,
        label: ws.name,
        depth: 0,
        kind: "leaf",
        icon: <Icon icon={FolderIcon} />,
        detail: "Copying…",
        disabled: true,
        title: `${ws.name}, copying`,
      },
    ];
  }
  if (ws.status !== "ready") {
    const why = ws.problem?.message ?? "polvo couldn't open it";
    return [
      {
        id,
        // the reason wraps under the name: a long path or message is read whole, not cut
        label: (
          <>
            {ws.name}
            <span className="folders-tree__why">{why}</span>
          </>
        ),
        depth: 0,
        kind: "leaf",
        icon: <Icon icon={FolderIcon} />,
        disabled: true,
        title: `${ws.name}: ${why}`,
      },
      {
        id: `~settings:${ws.id}`,
        label: <span className="polvo-link">Open folder settings</span>,
        depth: 1,
        kind: "leaf",
        title: "Open folder settings",
      },
    ];
  }
  const root = lists.get("");
  const rootOpen = open.has(id);
  if (root?.isError && reasonOf(root.error) === "not_git") {
    return [
      {
        id,
        label: ws.name,
        depth: 0,
        kind: "leaf",
        icon: <Icon icon={FolderIcon} />,
        detail: "Not a git project",
        disabled: true,
        title: `${ws.name}, not a git project`,
      },
    ];
  }
  const git = source?.git ?? null;
  const out: TreeItem[] = [
    {
      id,
      label: ws.name,
      depth: 0,
      kind: "branch",
      expanded: rootOpen,
      icon: <Icon icon={rootOpen ? FolderOpenIcon : FolderIcon} />,
      detail: label || undefined,
      title: source?.reason
        ? `${ws.name}. ${label}. ${source.reason}`
        : label
          ? `${ws.name}. ${label}`
          : ws.name,
      trailing:
        source?.source === "disk" && git ? (
          <AheadBehind ahead={git.ahead} behind={git.behind} upstream={git.upstream} />
        ) : undefined,
    },
  ];
  if (!rootOpen) return out;

  const addList = (path: string, depth: number) => {
    const q = lists.get(path);
    if (!q || q.isPending) {
      out.push({
        id: `~loading:${folderKey(ws.id, path)}`,
        label: "Loading…",
        depth,
        kind: "leaf",
        disabled: true,
      });
      return;
    }
    if (q.isError || !q.data) {
      out.push({
        id: `~retry:${folderKey(ws.id, path)}`,
        label: "Couldn't load. Try again",
        depth,
        kind: "leaf",
      });
      return;
    }
    for (const e of q.data.entries) addEntry(e, depth);
    if (q.data.truncated) {
      out.push({
        id: `~more:${folderKey(ws.id, path)}`,
        label: `${q.data.total - q.data.entries.length} more not shown`,
        depth,
        kind: "leaf",
        disabled: true,
      });
    }
  };

  const addEntry = (e: Entry, depth: number) => {
    const key = folderKey(ws.id, e.path);
    const spoken = [e.name, statusWords(e.status)].filter(Boolean).join(", ");
    if (e.kind === "folder") {
      const expanded = open.has(key);
      out.push({
        id: key,
        label: nameOf(e),
        depth,
        kind: "branch",
        expanded,
        icon: iconOf(e, expanded),
        title: e.name,
        trailing: e.changesInside > 0 ? <ChangesCount n={e.changesInside} /> : undefined,
      });
      if (expanded) addList(e.path, depth + 1);
      return;
    }
    out.push({
      id: key,
      label: nameOf(e),
      depth,
      kind: "leaf",
      icon: iconOf(e, false),
      title: spoken,
      selected: key === selected,
      disabled: e.kind !== "file",
      trailing: e.kind === "file" ? <GitMark status={e.status} /> : undefined,
      actions: e.kind === "file" ? actionsOf?.(e) : undefined,
      draggable: draggable && e.kind === "file",
    });
  };

  addList("", 1);
  return out;
}

/** One listing's query: the disk's or polvo's copy's, under the keys the hooks of `api/` use. */
function listingQuery(mode: Mode | null, spaceId: string | null, id: string, path: string) {
  if (mode === "disk") {
    return {
      ...diskTreeQuery(spaceId, id, path),
      enabled: spaceId !== null,
      select: (t: FolderDiskTreeDto): Listing => ({
        entries: t.entries.map(fromDisk),
        total: t.total,
        truncated: t.truncated,
      }),
    };
  }
  return {
    ...folderTreeQuery(spaceId, id, path),
    enabled: spaceId !== null,
    select: (t: FolderTreeDto): Listing => ({
      entries: t.entries.map((e): Entry => ({
        name: e.name,
        path: e.path,
        kind: e.kind,
        sensitive: e.sensitive,
        status: null,
        changesInside: 0,
      })),
      total: t.total,
      truncated: t.truncated,
    }),
  };
}

/**
 * One folder in the sidebar: its root row (source, git, problems) and, once open, its files. Reads
 * from the disk when polvo can, from its own copy when not; a branch is fetched when it opens.
 */
export function FolderTree({
  workspace: ws,
  state,
  selected,
  refreshSignal,
  onOpenFile,
  onClose,
}: {
  workspace: Workspace;
  state: TreeState;
  /** The open file's row id in this folder (`<id>:<path>`), or null. */
  selected: string | null;
  /** Counts up when the band's Refresh is pressed. */
  refreshSignal: number;
  /** Replaces the plain navigation when a row is picked (the drawer closes itself with it). */
  onOpenFile?: (url: string) => void;
  /** Called after a row menu opened a file, so a drawer closes even where nothing navigates. */
  onClose?: () => void;
}) {
  const spaceId = useActiveSpaceId();
  const navigate = useNavigate();
  const ready = ws.status === "ready";
  const sourceQ = useFolderSource(ready ? ws.id : "");
  const mode: Mode | null = !ready
    ? null
    : (sourceQ.data?.source ?? (sourceQ.isError ? "copy" : null));

  const { open } = state;
  const rootOpen = open.has(rootKey(ws.id));
  // paths asked for: the root and each open folder whose parents are all open
  const paths = useMemo(() => {
    if (!ready || !rootOpen || mode === null) return [];
    const prefix = `${ws.id}:`;
    const found = [...open]
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length))
      .filter((p) =>
        p
          .split("/")
          .slice(0, -1)
          .every((_, i, parts) => open.has(folderKey(ws.id, parts.slice(0, i + 1).join("/")))),
      );
    return ["", ...found];
  }, [open, ready, rootOpen, mode, ws.id]);

  const results = useQueries({
    queries: paths.map((path) => listingQuery(mode, spaceId, ws.id, path)),
  });
  const lists = new Map(paths.map((p, i) => [p, results[i]!]));

  // a disk read that finds the folder gone: ask where it is read from again (the copy answers)
  const gone =
    mode === "disk" && results.some((r) => r.isError && reasonOf(r.error) === "not_on_disk");
  const refetchSource = sourceQ.refetch;
  useEffect(() => {
    if (gone) void refetchSource();
  }, [gone, refetchSource]);

  const { toast } = useToast();
  const refresh = useRefreshFolder(ws.id, () =>
    toast({ title: `Couldn't refresh ${ws.name}`, variant: "danger" }),
  );
  const refreshNow = refresh.mutate;
  const lastSignal = useRef(refreshSignal);
  useEffect(() => {
    if (lastSignal.current === refreshSignal) return;
    lastSignal.current = refreshSignal;
    if (ready) refreshNow();
  }, [refreshSignal, ready, refreshNow]);

  const choices = useOpenChoices();
  const actionsOf = choices
    ? (e: Entry) => (
        <Menu
          aria-label={`${e.name} actions`}
          trigger={(p) => (
            <IconButton
              {...p}
              tabIndex={-1}
              size="sm"
              icon={<Icon icon={DotsThreeIcon} />}
              aria-label={`More actions for ${e.name}`}
            />
          )}
        >
          <OpenItems
            full={choices.full}
            onOpen={(mode) => {
              choices.open(fileTabId(ws.id, e.path), mode);
              onClose?.();
            }}
          />
        </Menu>
      )
    : undefined;
  const carry = useContentDrag();
  const items = buildFolderItems({
    ws,
    open,
    selected,
    source: sourceQ.data,
    lists,
    actionsOf,
    draggable: carry.desktop,
  });
  // a file row carried out onto the stage opens where it is let go; files are never reordered
  const sourceOf = (id: string): ContentDrag | null => {
    const prefix = `${ws.id}:`;
    if (!id.startsWith(prefix)) return null;
    const path = id.slice(prefix.length);
    return { kind: "content", content: fileTabId(ws.id, path), label: path.split("/").pop() ?? path };
  };

  const go = (url: string) => (onOpenFile ? onOpenFile(url) : void navigate(url));
  const onActivate = (id: string) => {
    if (id.startsWith("~settings:")) {
      go("/settings/workspaces");
      return;
    }
    if (id.startsWith("~retry:")) {
      const key = id.slice("~retry:".length);
      const path = key === ws.id ? "" : key.slice(ws.id.length + 1);
      void lists.get(path)?.refetch();
      return;
    }
    if (id.startsWith("~")) return;
    go(fileUrl(ws.id, id.slice(ws.id.length + 1)));
  };

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    const row = box.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [selected, items.length]);

  return (
    <div className="folders-tree" ref={box} data-workspace-id={ws.id}>
      <TreeView
        items={items}
        onToggle={state.toggle}
        onActivate={onActivate}
        aria-label={ws.name}
        {...(carry.desktop
          ? {
              onDragMove: (id: string, point: TreeDragPoint | null) => {
                const source = sourceOf(id);
                if (source) carry.move(source, point);
              },
              onDrop: (id: string, point: TreeDragPoint) => {
                const source = sourceOf(id);
                if (source) carry.drop(source, point, { keep: false });
              },
            }
          : {})}
      />
    </div>
  );
}
