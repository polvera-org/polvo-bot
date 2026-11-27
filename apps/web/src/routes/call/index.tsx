import type { RouteObject } from "react-router";

import { CallScreen } from "./CallScreen";

/**
 * Calls (voice calls plan §8, issue #64). `/call/:agentId` is a live voice call with an agent,
 * placed from its chat (`?thread=<id>`: the chat it came from, and the way back). The chat's header
 * shows `CallButton` (`./CallButton`) while calls are on.
 */
export const callRoutes: RouteObject[] = [{ path: "call/:agentId", element: <CallScreen /> }];
