import type { RouteObject } from "react-router";

import { CallScreen } from "./CallScreen";
import { CallsList } from "./CallsList";
import { CallView } from "./CallView";

/**
 * Calls (voice calls plan §8, issue #64). `/call/:agentId` is a live voice call with an agent,
 * placed from its chat (`?thread=<id>`: the chat it came from, and the way back). The chat's header
 * shows `CallButton` (`./CallButton`) while calls are on. `/chats/:agentId/calls` lists the calls
 * with one agent (beside "All chats with …", from the chat's menu); `/calls/:callId` is one of them.
 * The live call itself is the shell's (`layout/LiveCall.tsx`): it goes on away from its screen,
 * shown there by the call bar (`layout/CallBar.tsx`).
 */
export const callRoutes: RouteObject[] = [
  { path: "call/:agentId", element: <CallScreen /> },
  { path: "chats/:agentId/calls", element: <CallsList /> },
  { path: "calls/:callId", element: <CallView /> },
];
