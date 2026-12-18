import { useEffect } from "react";
import { Navigate, useParams } from "react-router";

import { filesDrawerState, useFilesPanel } from "../../layout/filesPanel";
import { useIsDesktop } from "../../lib/viewport";

/**
 * Routes `/folders`, `/folders/space` and `/folders/:workspaceId`: the Folders place is gone, so a
 * bookmark or a link lands on the Workspace home with Files open (and on the folder it named, when
 * it is still there). The files themselves keep their addresses (`/folders/<id>/<path>`).
 *
 * On desktop the sidebar opens from here. On phone and tablet the drawer is a history entry, so
 * the redirect carries it in the state of the address it lands on, rather than pushing a second
 * entry from this one.
 */
export function FoldersRedirect() {
  const { workspaceId } = useParams();
  const desktop = useIsDesktop();
  const files = useFilesPanel();
  const open = files?.open;
  const reveal = workspaceId && workspaceId !== "space" ? workspaceId : undefined;
  useEffect(() => {
    if (desktop) open?.(reveal ? { revealWorkspaceId: reveal } : undefined);
  }, [desktop, open, reveal]);
  return <Navigate to="/" replace state={desktop ? undefined : filesDrawerState(reveal)} />;
}
