import type { RouteObject } from "react-router";

import { AgentProfile } from "./AgentProfile";
import { AgentsPage } from "./AgentsPage";

/** Agents list and profile (owner: `ui-agent-profile`). Create and edit live in `./editor`. */
export const agentsRoutes: RouteObject[] = [
  { path: "agents", element: <AgentsPage /> },
  { path: "agents/:agentId", element: <AgentProfile /> },
];
