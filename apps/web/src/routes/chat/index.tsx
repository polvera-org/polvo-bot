import type { RouteObject } from "react-router";

import { AgentChats } from "./AgentChats";
import { Home } from "./Home";
import { ThreadScreen } from "./ThreadScreen";
import { WorkScreen } from "./WorkScreen";

/**
 * Chat (owner: `proto-chat`). `/` is the chat list on a phone and the team on wider screens;
 * a thread is the one conversation with an agent, or a routine's run log.
 */
export const chatRoutes: RouteObject[] = [
  { index: true, element: <Home /> },
  { path: "chat/:threadId", element: <ThreadScreen /> },
  { path: "chats/:agentId", element: <AgentChats /> },
  { path: "chat/:threadId/work/:sessionId", element: <WorkScreen /> },
];
