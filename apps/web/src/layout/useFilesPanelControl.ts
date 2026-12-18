import { useCallback, useId, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import {
  filesDrawerState,
  readFilesOpen,
  revealOfState,
  storeFilesOpen,
  type FilesPanelControl,
} from "./filesPanel";
import type { FilesDrawerControl } from "./FilesDrawer";

/**
 * The files panel's state for the shell: the docked sidebar's open flag on desktop (kept on this
 * device, open until closed), or the drawer's history entry on phone and tablet, behind the one
 * control the rest of the app uses (`filesPanel.ts`). `inWorkspace` is where Files shows at all:
 * from anywhere else, `openAndShow` goes to the Workspace first.
 */
export function useFilesPanelControl(opts: {
  desktop: boolean;
  inWorkspace: boolean;
  drawer: FilesDrawerControl;
}): { control: FilesPanelControl; docked: boolean; sidebarOpen: boolean } {
  const { desktop, inWorkspace, drawer } = opts;
  const navigate = useNavigate();
  const location = useLocation();
  const asideId = useId();
  const id = desktop ? asideId : drawer.id;
  const [sidebarOpen, setSidebarOpen] = useState(readFilesOpen);
  const [revealWorkspaceId, setReveal] = useState<string | null>(null);

  // A folder to show that came with the address (an old `/folders/<id>` link, on a drawer).
  const fromState = revealOfState(location.state);
  const [stateSeen, setStateSeen] = useState<string | null>(null);
  if (fromState && stateSeen !== location.key) {
    setStateSeen(location.key);
    setReveal(fromState);
  }

  const setOpen = useCallback((next: boolean) => {
    setSidebarOpen(next);
    storeFilesOpen(next);
  }, []);
  const docked = desktop && inWorkspace && sidebarOpen;
  const drawerOpen = drawer.open;
  const drawerClose = drawer.close;

  const open = useCallback(
    (o?: { revealWorkspaceId?: string }) => {
      if (o?.revealWorkspaceId) setReveal(o.revealWorkspaceId);
      if (desktop) {
        if (!sidebarOpen) setOpen(true);
        else
          document
            .querySelector<HTMLElement>(".shell__files [role='tree'] [tabindex='0']")
            ?.focus();
      } else if (!drawer.isOpen) drawerOpen();
    },
    [desktop, sidebarOpen, setOpen, drawer.isOpen, drawerOpen],
  );
  const openAndShow = useCallback(
    (o?: { revealWorkspaceId?: string }) => {
      if (inWorkspace) return open(o);
      if (o?.revealWorkspaceId) setReveal(o.revealWorkspaceId);
      if (desktop) {
        setOpen(true);
        void navigate("/");
      } else void navigate("/", { state: filesDrawerState() });
    },
    [inWorkspace, open, desktop, setOpen, navigate],
  );
  const close = useCallback(() => {
    if (desktop) setOpen(false);
    else drawerClose();
  }, [desktop, setOpen, drawerClose]);
  const isOpen = desktop ? docked : drawer.isOpen;
  const toggle = useCallback(
    () => (isOpen ? close() : openAndShow()),
    [isOpen, close, openAndShow],
  );
  const clearReveal = useCallback(() => setReveal(null), []);

  const control = useMemo<FilesPanelControl>(
    () => ({ isOpen, id, open, openAndShow, close, toggle, revealWorkspaceId, clearReveal }),
    [isOpen, id, open, openAndShow, close, toggle, revealWorkspaceId, clearReveal],
  );
  return { control, docked, sidebarOpen };
}
