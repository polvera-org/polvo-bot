import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { FolderSimpleIcon } from "@phosphor-icons/react/dist/csr/FolderSimple";
import { PlanetIcon } from "@phosphor-icons/react/dist/csr/Planet";
import type { FolderEntryDto, SpaceFilesRoot, SpaceFilesTreeDto } from "@polvo/shared";
import { Icon, TreeView, type TreeItem } from "@polvo/ui";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { SPACE_FILES_STALE_MS, getSpaceTree, useSpaceRoots } from "../../api/spaceFiles";
import { spaceKey } from "../../api/queryClient";
import { useActiveSpaceId } from "../../state/activeSpace";
import { useActiveSpace } from "../../state/useActiveSpace";
import { SpaceRootMedia, rootWords } from "./SpaceRootLabel";
import { parseSpaceFileUrl, spaceFileUrl } from "./spaceUrls";

import "./space-root.css";

/** The tree row of the space itself; a path can never be this. */
const ROOT_ID = "~root";
const OPEN_CAP = 500;
const storageKey = (spaceId: string) => `polvo.spaceRoot.v1.${spaceId}`;

/** The open rows, from localStorage. Absent: first visit, the space row open. Bad JSON: none open. */
function loadOpen(spaceId: string | null): Set<string> {
  if (!spaceId) return new Set([ROOT_ID]);
  try {
    const raw = window.localStorage.getItem(storageKey(spaceId));
    if (raw === null) return new Set([ROOT_ID]);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string").slice(0, OPEN_CAP));
  } catch {
    return new Set();
  }
}

function saveOpen(spaceId: string | null, open: Set<string>): void {
  if (!spaceId) return;
  try {
    window.localStorage.setItem(storageKey(spaceId), JSON.stringify([...open].slice(0, OPEN_CAP)));
  } catch {
    /* best effort */
  }
}

/** `a/b/c.md` → `["a", "a/b"]`. */
const ancestorsOf = (path: string): string[] => {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
};

const fileIcon = (name: string) => (
  <Icon icon={/\.(md|mdx|txt)$/i.test(name) ? FileTextIcon : FileIcon} />
);

interface BuildInput {
  /** The active space's name: the label of the first row. */
  spaceName: string;
  open: Set<string>;
  arrived: string | null;
  roots: { isPending: boolean; isError: boolean; list: SpaceFilesRoot[] };
  treeOf: Map<string, UseQueryResult<SpaceFilesTreeDto>>;
}

/** The visible rows, flattened: the space, then the roots, then whatever is open below them. */
function buildItems({ spaceName, open, arrived, roots, treeOf }: BuildInput): TreeItem[] {
  const rootOpen = open.has(ROOT_ID);
  const out: TreeItem[] = [
    {
      id: ROOT_ID,
      label: spaceName,
      depth: 0,
      kind: "branch",
      expanded: rootOpen,
      icon: <Icon icon={PlanetIcon} className="space-root__glyph" />,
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
 * each agent's memory. Read only: no menu, no remove. A root shows its name and avatar, never its
 * handle. A branch is fetched when it opens.
 */
export function SpaceRootTree() {
  const spaceId = useActiveSpaceId();
  const spaceName = useActiveSpace().space?.name || "This space";
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const arrived = parseSpaceFileUrl(pathname);
  const roots = useSpaceRoots();

  const [open, setOpen] = useState<Set<string>>(() => loadOpen(spaceId));
  const loadedFor = useRef(spaceId);
  useEffect(() => {
    if (loadedFor.current === spaceId) return;
    loadedFor.current = spaceId;
    setOpen(loadOpen(spaceId));
  }, [spaceId]);

  const update = useCallback(
    (fn: (prev: Set<string>) => Set<string>) => {
      setOpen((prev) => {
        const next = fn(prev);
        saveOpen(spaceId, next);
        return next;
      });
    },
    [spaceId],
  );

  // arrival at a space file URL opens the row's ancestors (state adjusted while rendering)
  const [seen, setSeen] = useState<string | null>(null);
  if (arrived !== seen) {
    setSeen(arrived);
    if (arrived) {
      const need = [ROOT_ID, ...ancestorsOf(arrived)];
      if (!need.every((p) => open.has(p))) {
        const next = new Set([...open, ...need]);
        setOpen(next);
        saveOpen(spaceId, next);
      }
    }
  }

  const rootList: SpaceFilesRoot[] = roots.data?.roots ?? [];
  const rootOpen = open.has(ROOT_ID);

  // every open folder path asks for its entries, and only those
  const openPaths = useMemo(
    () => (rootOpen ? [...open].filter((p) => p !== ROOT_ID) : []),
    [open, rootOpen],
  );
  const trees = useQueries({
    queries: openPaths.map((path) => ({
      queryKey: spaceKey(spaceId, "spaceFiles", "tree", path),
      queryFn: () => getSpaceTree(path),
      enabled: spaceId !== null,
      staleTime: SPACE_FILES_STALE_MS,
    })),
  });
  const treeOf = new Map(openPaths.map((p, i) => [p, trees[i]!]));

  const items = useMemo(
    () =>
      buildItems({
        spaceName,
        open,
        arrived,
        roots: { isPending: roots.isPending, isError: roots.isError, list: rootList },
        treeOf,
      }),
    // treeOf is rebuilt every render from `trees`
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spaceName, open, arrived, roots.isPending, roots.isError, rootList, trees],
  );

  const onToggle = (id: string) =>
    update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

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
    void navigate(spaceFileUrl(id));
  };

  // the arrival row is scrolled into view once it is drawn
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!arrived) return;
    const row = box.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [arrived, items.length]);

  return (
    <div className="space-root__tree" ref={box}>
      <TreeView
        items={items}
        onToggle={onToggle}
        onActivate={onActivate}
        aria-label="Polvo's own files"
      />
    </div>
  );
}
