import type { RouteObject } from "react-router";

import { ChatFileScreen } from "./ChatFileScreen";
import { FoldersRedirect } from "./FoldersRedirect";

/**
 * The Folders routes: the place itself is gone (its bare addresses redirect to the Workspace with
 * Files open), but a file sent to a chat has a screen here. One file of a folder
 * (`/folders/:workspaceId/*`) and one space file (`/folders/space/*`) are a pane's content: the
 * stage draws them (`layout/panes`, `FilePane`, `SpaceFilePane`).
 */
export const foldersRoutes: RouteObject[] = [
  { path: "folders", element: <FoldersRedirect /> },
  { path: "folders/space", element: <FoldersRedirect /> },
  { path: "folders/chat/:threadId/:attachmentId", element: <ChatFileScreen /> },
  { path: "folders/:workspaceId", element: <FoldersRedirect /> },
];

export { FilePane } from "./FileScreen";
export { SpaceFilePane } from "./SpaceFileScreen";
