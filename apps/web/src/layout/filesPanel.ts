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

/** The history-state flag of an open drawer, and a folder to reveal that came with the address. */
export const FILES_DRAWER_FLAG = "filesDrawer";
const REVEAL_KEY = "filesReveal";

/**
 * Location state that opens the files drawer on arrival (a `Navigate` to `/` from an old
 * address): the same flag the drawer's own entry carries (`FilesDrawer.tsx`).
 */
export function filesDrawerState(revealWorkspaceId?: string): Record<string, unknown> {
  return {
    [FILES_DRAWER_FLAG]: true,
    ...(revealWorkspaceId ? { [REVEAL_KEY]: revealWorkspaceId } : {}),
  };
}

/** The folder a location's state asks Files to reveal, or null. */
export function revealOfState(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const id = (state as Record<string, unknown>)[REVEAL_KEY];
  return typeof id === "string" ? id : null;
}

/** Whether the docked sidebar is open on this device: open until the owner closes it. */
export function readFilesOpen(): boolean {
  try {
    return localStorage.getItem(FILES_OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

/** Keep the sidebar's open or closed state on this device. Best effort, like the theme. */
export function storeFilesOpen(open: boolean): void {
  try {
    localStorage.setItem(FILES_OPEN_KEY, open ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}
