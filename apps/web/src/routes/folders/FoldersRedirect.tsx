import { useEffect } from "react";
import { Navigate, useParams } from "react-router";

import { useFilesPanel } from "../../layout/filesPanel";

/**
 * Routes `/folders`, `/folders/space` and `/folders/:workspaceId`: the Folders place is gone, so a
 * bookmark or a link lands on the Workspace home with Files open (and on the folder it named, when
 * it is still there). The files themselves keep their addresses (`/folders/<id>/<path>`).
 */
export function FoldersRedirect() {
  const { workspaceId } = useParams();
  const files = useFilesPanel();
  const open = files?.open;
  const reveal = workspaceId && workspaceId !== "space" ? workspaceId : undefined;
  useEffect(() => {
    open?.(reveal ? { revealWorkspaceId: reveal } : undefined);
  }, [open, reveal]);
  return <Navigate to="/" replace />;
}
