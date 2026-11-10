import type { RouteObject } from "react-router";

import { ChatHome } from "./ChatHome";
import { ChatsPage } from "./ChatsPage";
import { ChatView } from "./ChatView";

/** Chat: home composer, a session thread, and the list of every session. */
export const chatRoutes: RouteObject[] = [
  { index: true, element: <ChatHome /> },
  { path: "chat/:sessionId", element: <ChatView /> },
  { path: "chats", element: <ChatsPage /> },
];
