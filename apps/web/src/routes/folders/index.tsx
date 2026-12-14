import type { RouteObject } from "react-router";

import { FileScreen } from "./FileScreen";
import { FoldersHome } from "./FoldersHome";

/** The Folders place: the space's folders, and one file of one folder read-only. */
export const foldersRoutes: RouteObject[] = [
  { path: "folders", element: <FoldersHome /> },
  { path: "folders/:workspaceId", element: <FoldersHome /> },
  { path: "folders/:workspaceId/*", element: <FileScreen /> },
];
