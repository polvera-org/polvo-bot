import type { RouteObject } from "react-router";

import { ChatFileScreen } from "./ChatFileScreen";
import { FileScreen } from "./FileScreen";
import { FoldersHome } from "./FoldersHome";
import { SpaceFileScreen } from "./SpaceFileScreen";

/** The Folders place: the space's folders, one file of one folder read-only, and a file sent to a chat. */
export const foldersRoutes: RouteObject[] = [
  { path: "folders", element: <FoldersHome /> },
  { path: "folders/space", element: <FoldersHome /> },
  { path: "folders/space/*", element: <SpaceFileScreen /> },
  { path: "folders/chat/:threadId/:attachmentId", element: <ChatFileScreen /> },
  { path: "folders/:workspaceId", element: <FoldersHome /> },
  { path: "folders/:workspaceId/*", element: <FileScreen /> },
];
