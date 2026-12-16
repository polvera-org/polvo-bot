import type { RouteObject } from "react-router";

import { AgentChats } from "./AgentChats";
import { Home } from "./Home";
import { WorkScreen } from "./WorkScreen";

/**
 * Chat (owner: `proto-chat`). `/` is the chat list on a phone and the team on wider screens;
 * a thread is the one conversation with an agent, or a routine's run log. `/chat/:threadId` is a
 * pane's content: the stage draws it (`layout/panes`, `ChatPane`).
 */
export const chatRoutes: RouteObject[] = [
  { index: true, element: <Home /> },
  { path: "chats/:agentId", element: <AgentChats /> },
  { path: "chat/:threadId/work/:sessionId", element: <WorkScreen /> },
];

export { ChatPane } from "./ThreadScreen";
