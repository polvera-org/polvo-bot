import { createContext, useContext } from "react";

/** Whether the files sidebar (desktop) or drawer (phone, tablet) is open, kept on this device. */
export const FILES_OPEN_KEY = "polvo.files.open";

/**
 * What the shell lets the rest of the app do with the files panel. It lives in its own file, like
 * `navDrawerContext.ts`, so nothing that opens the panel imports the shell.
 */
export interface FilesPanelControl {
  /** True when the files sidebar (desktop in Workspace) or files drawer (phone/tablet) is visible. */
  isOpen: boolean;
  /** Drawer/aside element id, for aria-controls. */
  id: string;
  /** Open the files sidebar or drawer (and focus its header/tree if already open). */
  open: (opts?: { revealWorkspaceId?: string }) => void;
  /** Open and, if outside Workspace, navigate to the last tab or "/". */
  openAndShow: (opts?: { revealWorkspaceId?: string }) => void;
  close: () => void;
  toggle: () => void;
  /** Pending workspace id to reveal once the folders pane reads it (cleared on consumption). */
  revealWorkspaceId: string | null;
  clearReveal: () => void;
}

export const FilesPanelContext = createContext<FilesPanelControl | null>(null);

/** The files panel's control, or null outside the shell (a screen shown on its own). */
export function useFilesPanel(): FilesPanelControl | null {
  return useContext(FilesPanelContext);
}
