import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { FolderSimpleIcon } from "@phosphor-icons/react/dist/csr/FolderSimple";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { CubeIcon } from "@phosphor-icons/react/dist/csr/Cube";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import type { FolderEntryDto, SpaceFilesRoot, SpaceFilesTreeDto } from "@polvo/shared";
import {
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  TreeView,
  type TreeDragPoint,
  type TreeItem,
} from "@polvo/ui";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { spaceTreeQuery, useSpaceRoots } from "../../api/spaceFiles";
import type { ContentDrag } from "../../layout/panes/dragState";
import { OpenItems, useOpenChoices } from "../../layout/panes/OpenItems";
import { useContentDrag } from "../../layout/panes/useContentDrag";
import { useActiveSpaceId } from "../../state/activeSpace";
import { useActiveSpace } from "../../state/useActiveSpace";
import { DeleteSpacePathDialog, type SpaceDeleteTarget } from "./DeleteSpacePathDialog";
import { SpaceRootMedia, rootWords } from "./SpaceRootLabel";
import { parseSpaceFileUrl, spaceFileUrl, spaceTabId } from "./spaceUrls";
import { ancestorsOf, useTreeState } from "./treeState";

import "./space-root.css";

/** The tree row of the space itself; a path can never be this. */
const ROOT_ID = "~root";
const storageKey = (spaceId: string) => `polvo.spaceRoot.v1.${spaceId}`;
/** First visit: the space's own row is open. Bad JSON: none open. */
const TREE_OPTIONS = { storageKey, initial: [ROOT_ID] };

const fileIcon = (name: string) => (
  <Icon icon={/\.(md|mdx|txt)$/i.test(name) ? FileTextIcon : FileIcon} />
);

interface BuildInput {
  /** The active space's name: the label of the first row. */
  spaceName: string;
  open: ReadonlySet<string>;
  arrived: string | null;
  roots: { isPending: boolean; isError: boolean; list: SpaceFilesRoot[] };
  treeOf: Map<string, UseQueryResult<SpaceFilesTreeDto>>;
  /** The row menu of a file or folder inside a root, or null. Roots and the space row have none. */
  actionsOf: (e: FolderEntryDto) => ReactNode;
  /** File rows can be carried onto the stage (desktop, #824). */
  draggable: boolean;
}

/** The visible rows, flattened: the space, then the roots, then whatever is open below them. */
function buildItems({
  spaceName,
  open,
  arrived,
  roots,
  treeOf,
  actionsOf,
  draggable,
}: BuildInput): TreeItem[] {
  const rootOpen = open.has(ROOT_ID);
  const out: TreeItem[] = [
    {
      id: ROOT_ID,
      label: spaceName,
      depth: 0,
      kind: "branch",
      expanded: rootOpen,
      icon: <Icon icon={CubeIcon} className="space-root__glyph" />,
      detail: "This space",
      title: `${spaceName}, this space`,
    },
  ];
  if (!rootOpen) return out;

  const addChildren = (path: string, depth: number) => {
    const q = treeOf.get(path);
    if (!q || q.isPending) {
      out.push({
        id: `~loading:${path}`,
        label: "Loading…",
        depth,
        kind: "leaf",
        disabled: true,
      });
      return;
    }
    if (q.isError || !q.data) {
      out.push({
        id: `~retry:${path}`,
        label: "Couldn't load. Try again",
        depth,
        kind: "leaf",
      });
      return;
    }
    for (const e of q.data.entries) addEntry(e, depth);
    if (q.data.truncated) {
      out.push({
        id: `~more:${path}`,
        label: `${q.data.total - q.data.entries.length} more not shown`,
        depth,
        kind: "leaf",
        disabled: true,
      });
    }
  };

  const addEntry = (e: FolderEntryDto, depth: number) => {
    if (e.kind === "folder") {
      const expanded = open.has(e.path);
      out.push({
        id: e.path,
        label: e.name,
        depth,
        kind: "branch",
        expanded,
        icon: <Icon icon={FolderSimpleIcon} />,
        actions: actionsOf(e),
      });
      if (expanded) addChildren(e.path, depth + 1);
      return;
    }
    out.push({
      id: e.path,
      label: e.name,
      depth,
      kind: "leaf",
      icon: fileIcon(e.name),
      selected: e.path === arrived,
      actions: actionsOf(e),
      draggable,
    });
  };

  if (roots.isPending) {
    out.push({ id: "~loading:roots", label: "Loading…", depth: 1, kind: "leaf", disabled: true });
  } else if (roots.isError) {
    out.push({ id: "~retry:roots", label: "Couldn't load. Try again", depth: 1, kind: "leaf" });
  }
  for (const r of roots.list) {
    const expanded = open.has(r.handle);
    out.push({
      id: r.handle,
      label: r.label,
      depth: 1,
      kind: "branch",
      expanded,
      icon: <SpaceRootMedia root={r} />,
      title: rootWords(r),
      disabled: false,
    });
    if (expanded) addChildren(r.handle, 2);
  }
  return out;
}

/**
 * The fixed first root of the Folders tree: this space's own polvo files, shared knowledge and
 * each agent's memory. A file or folder inside a root has a row menu: a file opens in a new tab or
 * a split from it (#631, when `useOpenChoices` offers that), and for the space's owner Delete,
 * behind a confirmation. A root and the space row have none, nor does a member's folder. A root
 * shows its name and avatar, never its handle. A branch is fetched when it opens.
 */
export function SpaceRootTree({
  onOpenFile,
  onClose,
}: {
  /** Replaces the plain navigation when a file is picked (the drawer closes itself with it). */
  onOpenFile?: (url: string) => void;
  /** Called after a row menu opened a file, so a drawer closes even where nothing navigates. */
  onClose?: () => void;
} = {}) {
  const spaceId = useActiveSpaceId();
  const space = useActiveSpace().space;
  const spaceName = space?.name || "This space";
  // Delete is the owner's: a member's rows have no menu (an unknown role shows it; the server
  // answers).
  const canChange = space?.role !== "member";
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const arrived = parseSpaceFileUrl(pathname);
  const roots = useSpaceRoots();

  const { open, toggle, reveal } = useTreeState(spaceId, TREE_OPTIONS);
  const [deleting, setDeleting] = useState<SpaceDeleteTarget | null>(null);

  const choices = useOpenChoices();
  const actionsOf = useCallback(
    (e: FolderEntryDto) => {
      const opens = choices !== null && e.kind !== "folder";
      if (!opens && !canChange) return null;
      return (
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
          {opens ? (
            <OpenItems
              full={choices.full}
              onOpen={(mode) => {
                choices.open(spaceTabId(e.path), mode);
                onClose?.();
              }}
            />
          ) : null}
          {opens && canChange ? <MenuSeparator /> : null}
          {canChange ? (
            <MenuItem
              danger
              icon={<Icon icon={TrashIcon} />}
              onSelect={() =>
                setDeleting({ path: e.path, kind: e.kind === "folder" ? "folder" : "file" })
              }
            >
              {e.kind === "folder" ? "Delete folder…" : "Delete file…"}
            </MenuItem>
          ) : null}
        </Menu>
      );
    },
    [choices, canChange, onClose],
  );

  // arrival at a space file URL opens the row's ancestors
  const arrivedKeys = useMemo(() => (arrived ? [ROOT_ID, ...ancestorsOf(arrived)] : []), [arrived]);
  useEffect(() => {
    if (arrivedKeys.length > 0) reveal(arrivedKeys);
  }, [arrivedKeys, reveal]);

  const carry = useContentDrag();
  const desktop = carry.desktop;
  const rootList: SpaceFilesRoot[] = useMemo(() => roots.data?.roots ?? [], [roots.data]);
  const rootOpen = open.has(ROOT_ID);

  // every open folder path asks for its entries, and only those
  const openPaths = useMemo(
    () => (rootOpen ? [...open].filter((p) => p !== ROOT_ID) : []),
    [open, rootOpen],
  );
  const trees = useQueries({
    queries: openPaths.map((path) => ({
      ...spaceTreeQuery(spaceId, path),
      enabled: spaceId !== null,
    })),
  });
  const treeOf = useMemo(
    () => new Map(openPaths.map((p, i) => [p, trees[i]!])),
    [openPaths, trees],
  );

  const items = useMemo(
    () =>
      buildItems({
        spaceName,
        open,
        arrived,
        roots: { isPending: roots.isPending, isError: roots.isError, list: rootList },
        treeOf,
        actionsOf,
        draggable: desktop,
      }),
    [spaceName, open, arrived, roots.isPending, roots.isError, rootList, treeOf, actionsOf, desktop],
  );

  const onToggle = toggle;

  // a file row carried out onto the stage opens where it is let go; files are never reordered
  const sourceOf = (id: string): ContentDrag | null =>
    id.startsWith("~") ? null : { kind: "content", content: spaceTabId(id), label: id.split("/").pop() ?? id };

  const onActivate = (id: string) => {
    if (id === "~retry:roots") {
      void roots.refetch();
      return;
    }
    if (id.startsWith("~retry:")) {
      void treeOf.get(id.slice("~retry:".length))?.refetch();
      return;
    }
    if (id.startsWith("~")) return;
    const url = spaceFileUrl(id);
    if (onOpenFile) onOpenFile(url);
    else void navigate(url);
  };

  // the arrival row is scrolled into view once it is drawn
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!arrived) return;
    const row = box.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [arrived, items.length]);

  // a deleted folder is closed; the open file, when it went, gives way to the Workspace home
  const onDeleted = (gone: { path: string }) => {
    if (open.has(gone.path)) toggle(gone.path);
    if (arrived && (arrived === gone.path || arrived.startsWith(`${gone.path}/`))) {
      void navigate("/");
    }
  };

  return (
    <div className="space-root__tree" ref={box}>
      <TreeView
        items={items}
        onToggle={onToggle}
        onActivate={onActivate}
        aria-label="Polvo's own files"
        {...(desktop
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
      <DeleteSpacePathDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={onDeleted}
      />
    </div>
  );
}
