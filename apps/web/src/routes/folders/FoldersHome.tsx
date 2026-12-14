import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { Button, EmptyState, Icon } from "@polvo/ui";
import { useState } from "react";

import { useWorkspaces } from "../../api/settings";
import { AddFolderSheet, FOLDER_SENTENCE } from "../../components/AddFolderSheet";
import { useGoBack } from "../../lib/back";
import { useIsPhone } from "../../lib/viewport";
import { FoldersPane } from "./FoldersSidebar";

/**
 * Routes `/folders` and `/folders/:workspaceId`. Wide: nothing is open yet, so it says what to
 * do (the sidebar beside it holds the tree, and opens the folder in the path). Phone: no sidebar,
 * so the tree itself, full width.
 */
export function FoldersHome() {
  const phone = useIsPhone();
  const workspaces = useWorkspaces();
  const [adding, setAdding] = useState(false);
  // Folders is not on the phone dock: it is opened from Settings, and back leads there.
  const goBack = useGoBack("/settings");
  if (phone) {
    return (
      <div className="folders-home folders-home--phone">
        <FoldersPane onBack={goBack} />
      </div>
    );
  }
  const none = workspaces.isSuccess && workspaces.data.length === 0;
  return (
    <>
      {none ? (
        <EmptyState
          icon={<Icon icon={FolderIcon} />}
          title="No folders yet"
          description={FOLDER_SENTENCE}
          action={<Button onClick={() => setAdding(true)}>Add a folder</Button>}
        />
      ) : (
        <EmptyState
          title="Pick a file on the left"
          description="Open a folder and choose a file to read it here."
        />
      )}
      <AddFolderSheet open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
