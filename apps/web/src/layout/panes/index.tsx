import type { RouteObject } from "react-router";

import { STAGE_ROUTE, TabStage } from "./TabStage";

/**
 * Every address that is a pane's content, under one pathless layout route: `TabStage` stays
 * mounted while the address moves between them and draws the pane. The children have no element;
 * their ids tell the stage which kind of content the address names. Spread into `router.tsx` in
 * place of the chat and file screens (multiplexing blueprint 2.5). Later steps add their children
 * here.
 */
export const stageRoutes: RouteObject[] = [
  {
    element: <TabStage />,
    children: [
      { id: STAGE_ROUTE.chat, path: "chat/:threadId" },
      { id: STAGE_ROUTE.spaceFile, path: "folders/space/*" },
      { id: STAGE_ROUTE.change, path: "folders/chat/:threadId/changes/:folder/*" },
      { id: STAGE_ROUTE.file, path: "folders/:workspaceId/*" },
      // `/tabs/<id>/files` is an old bookmark of the same pane (Files is no longer an address): one
      // route, so the stage keeps its one id for both, and the arrival replaces the long one.
      { id: STAGE_ROUTE.tabs, path: "tabs/:tabId/files?" },
    ],
  },
];
