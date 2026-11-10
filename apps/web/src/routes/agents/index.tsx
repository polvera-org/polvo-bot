import type { RouteObject } from "react-router";

import { AgentDetail } from "./AgentDetail";
import { AgentsPage } from "./AgentsPage";

export const agentsRoutes: RouteObject[] = [
  { path: "agents", element: <AgentsPage /> },
  { path: "agents/:agentId", element: <AgentDetail /> },
];
