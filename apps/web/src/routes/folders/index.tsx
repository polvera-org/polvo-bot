import type { RouteObject } from "react-router";

import { ChatFileScreen } from "./ChatFileScreen";
import { FoldersHome } from "./FoldersHome";

/**
 * The Folders place: the space's folders, and a file sent to a chat. One file of a folder
 * (`/folders/:workspaceId/*`) and one space file (`/folders/space/*`) are a pane's content: the
 * stage draws them (`layout/panes`, `FilePane`, `SpaceFilePane`).
 */
export const foldersRoutes: RouteObject[] = [
  { path: "folders", element: <FoldersHome /> },
  { path: "folders/space", element: <FoldersHome /> },
  { path: "folders/chat/:threadId/:attachmentId", element: <ChatFileScreen /> },
  { path: "folders/:workspaceId", element: <FoldersHome /> },
];

export { FilePane } from "./FileScreen";
export { SpaceFilePane } from "./SpaceFileScreen";
