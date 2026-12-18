import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { Banner, Button, Icon, IconButton, SkeletonList } from "@polvo/ui";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router";

import { useWorkspaces } from "../../api/settings";
import { AddFolderSheet, FOLDER_SENTENCE } from "../../components/AddFolderSheet";
import { useFilesPanel } from "../../layout/filesPanel";
import { useActiveSpaceId } from "../../state/activeSpace";
import { FolderTree } from "./FolderTree";
import { SpaceRootTree } from "./SpaceRootTree";
import { folderKey, keysForFile, rootKey, useTreeState } from "./treeState";
import { parseFileUrl } from "./urls";

import "./folders-sidebar.css";

/**
 * A folder another screen asked for (the open file's folder crumb, an old `/folders/<id>` link):
 * open it and scroll it into view, once. One that was deleted opens nothing and finds nothing to
 * scroll to.
 */
function useRevealRequest(reveal: (keys: readonly string[]) => void, scroll: RefObject<HTMLElement | null>) {
  const panel = useFilesPanel();
  const id = panel?.revealWorkspaceId ?? null;
  const clear = panel?.clearReveal;
  useEffect(() => {
    if (id === null) return;
    reveal([rootKey(id)]);
    const trees = scroll.current?.querySelectorAll<HTMLElement>("[data-workspace-id]") ?? [];
    [...trees].find((el) => el.dataset.workspaceId === id)?.scrollIntoView?.({ block: "nearest" });
    clear?.();
  }, [id, reveal, clear, scroll]);
}

export interface FoldersPaneProps {
  /**
   * "sidebar" (the default) is the docked column: a sunken band like the two bars beside it, no
   * close button. "drawer" is the phone and tablet drawer: a plain band with a close button when
   * `onClose` is given.
   */
  variant?: "sidebar" | "drawer";
  /** The drawer's close; also passed to the trees so a row menu's open closes the drawer. */
  onClose?: () => void;
  /** Replaces the plain navigation when a file or settings row is picked (the drawer's `go`). */
  onOpenFile?: (url: string) => void;
}

/**
 * The Files panel: a band ("Files", Refresh, Add a folder), then the space's own files, then the
 * owner's folders. It is the right sidebar of the Workspace on desktop and its right drawer on
 * phone and tablet (`layout/FilesDrawer.tsx`). Opening a file reveals its folders; a folder
 * another screen asked for (`useFilesPanel().revealWorkspaceId`) is opened and scrolled to once.
 */
export function FoldersPane({ variant = "sidebar", onClose, onOpenFile }: FoldersPaneProps = {}) {
  const spaceId = useActiveSpaceId();
  const { pathname } = useLocation();
  const workspaces = useWorkspaces();
  const state = useTreeState(spaceId);
  const [adding, setAdding] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  useRevealRequest(state.reveal, scroll);

  // arriving at a file opens what holds it, once per arrival
  const file = parseFileUrl(pathname);
  const arrivalKey = file ? `${file.workspaceId}:${file.path}` : null;
  const [seen, setSeen] = useState<string | null>(null);
  if (arrivalKey !== seen) {
    setSeen(arrivalKey);
    if (file && file.workspaceId !== "space")
      state.reveal(keysForFile(file.workspaceId, file.path));
  }
  const selected =
    file && file.workspaceId !== "space" ? folderKey(file.workspaceId, file.path) : null;

  const list = workspaces.data ?? [];
  const hasFolders = list.length > 0;

  return (
    <div className={`folders-side folders-side--${variant}`}>
      <header className="folders-side__bar">
        <h2 className="folders-side__title polvo-label">Files</h2>
        <div className="folders-side__actions">
          {hasFolders ? (
            <>
              <IconButton
                variant="ghost"
                size="sm"
                icon={<Icon icon={ArrowClockwiseIcon} />}
                aria-label="Refresh folders"
                onClick={() => setRefreshSignal((n) => n + 1)}
              />
              <IconButton
                variant="ghost"
                size="sm"
                icon={<Icon icon={PlusIcon} />}
                aria-label="Add a folder"
                onClick={() => setAdding(true)}
              />
            </>
          ) : null}
          {variant === "drawer" && onClose ? (
            <IconButton
              variant="ghost"
              size="sm"
              icon={<Icon icon={XIcon} />}
              aria-label="Close files"
              onClick={onClose}
            />
          ) : null}
        </div>
      </header>
      <div className="folders-side__scroll polvo-scroll" ref={scroll}>
        <SpaceRootTree onOpenFile={onOpenFile} onClose={onClose} />
        {workspaces.isPending ? <SkeletonList label="Loading folders" rows={3} /> : null}
        {workspaces.isError ? (
          <Banner
            tone="danger"
            title="Couldn't load your folders."
            action={
              <Button size="sm" onClick={() => void workspaces.refetch()}>
                Try again
              </Button>
            }
          />
        ) : null}
        {hasFolders
          ? list.map((w) => (
              <FolderTree
                key={w.id}
                workspace={w}
                state={state}
                selected={selected}
                refreshSignal={refreshSignal}
                onOpenFile={onOpenFile}
                onClose={onClose}
              />
            ))
          : null}
        {workspaces.isSuccess && !hasFolders ? (
          <div className="folders-side__empty">
            <p className="folders-side__empty-text">{FOLDER_SENTENCE}</p>
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Add a folder
            </Button>
          </div>
        ) : null}
      </div>
      <AddFolderSheet open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
