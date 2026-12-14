import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { Banner, Button, Icon, IconButton, SkeletonList } from "@polvo/ui";
import { useState } from "react";
import { useLocation } from "react-router";

import { useWorkspaces } from "../../api/settings";
import { AddFolderSheet, FOLDER_SENTENCE } from "../../components/AddFolderSheet";
import { BackButton } from "../../components/BackButton";
import { useActiveSpaceId } from "../../state/activeSpace";
import { FolderTree } from "./FolderTree";
import { SpaceRootTree } from "./SpaceRootTree";
import { folderKey, keysForFile, rootKey, useTreeState } from "./treeState";
import { parseFileUrl } from "./urls";

import "./folders-sidebar.css";

/** The folder `/folders/<id>` names, when the path is exactly that. */
function folderOnly(pathname: string): string | null {
  const m = /^\/folders\/([^/]+)\/?$/.exec(pathname);
  if (!m || m[1] === "space") return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/**
 * Where the Folders place's navigation lives: a band ("Folders", Refresh, Add a folder), then the
 * space's own files, then the owner's folders. The sidebar on tablet and desktop; on a phone
 * `FoldersHome` draws it full width, with `onBack` for the arrow (Folders is not on the dock).
 */
export function FoldersPane({ onBack }: { onBack?: () => void } = {}) {
  const spaceId = useActiveSpaceId();
  const { pathname } = useLocation();
  const workspaces = useWorkspaces();
  const state = useTreeState(spaceId);
  const [adding, setAdding] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);

  // arriving at a file (or a folder) opens what holds it, once per arrival
  const file = parseFileUrl(pathname);
  const arrivalKey = file ? `${file.workspaceId}:${file.path}` : folderOnly(pathname);
  const [seen, setSeen] = useState<string | null>(null);
  if (arrivalKey !== seen) {
    setSeen(arrivalKey);
    if (file && file.workspaceId !== "space")
      state.reveal(keysForFile(file.workspaceId, file.path));
    else {
      const id = folderOnly(pathname);
      if (id) state.reveal([rootKey(id)]);
    }
  }
  const selected =
    file && file.workspaceId !== "space" ? folderKey(file.workspaceId, file.path) : null;

  const list = workspaces.data ?? [];
  const hasFolders = list.length > 0;

  return (
    <div className="folders-side">
      <header className="folders-side__bar">
        {onBack ? <BackButton onClick={onBack} /> : null}
        <h2 className="folders-side__title polvo-label">Folders</h2>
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
        </div>
      </header>
      <div className="folders-side__scroll polvo-scroll">
        <SpaceRootTree />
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

/** The place's sidebar (`layout/sidebars.tsx`). */
export function FoldersSidebar() {
  return <FoldersPane />;
}
