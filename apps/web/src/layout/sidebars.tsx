import type { ComponentType } from "react";

import { FoldersSidebar } from "../routes/folders/FoldersSidebar";
import { SettingsSidebar } from "../routes/settings/SettingsSidebar";
import { placeOf, type PlaceId } from "./places";

/**
 * A place's own sidebar, shown under the sidebar's band (the space and Search) on tablet and
 * desktop in place of the agents, to move around inside that place. A place without one keeps the
 * agents: that is the default, and what Chats is for.
 */
export interface PlaceSidebar {
  /** The sidebar's name for assistive tech ("Settings"); the agents' one is "Chats". */
  label: string;
  /** What fills the sidebar under its band. It scrolls itself. */
  Body: ComponentType;
  /**
   * The list this sidebar already shows on screen: a page whose back arrow would lead there
   * (`PageScaffold`'s `back`) draws none while the sidebar is beside it.
   */
  root: string;
}

/**
 * The places that have a sidebar of their own. Adding one is a line here and a component in the
 * place's route folder; the shell does the rest (the band, the resize handle, the phone).
 */
const PLACE_SIDEBARS: Partial<Record<PlaceId, PlaceSidebar>> = {
  folders: { label: "Folders", Body: FoldersSidebar, root: "/folders" },
  settings: { label: "Settings", Body: SettingsSidebar, root: "/settings" },
};

/** The sidebar a path's place brings, or null for the agents (the default). */
export function sidebarOf(pathname: string): PlaceSidebar | null {
  const place = placeOf(pathname);
  return (place && PLACE_SIDEBARS[place]) ?? null;
}
