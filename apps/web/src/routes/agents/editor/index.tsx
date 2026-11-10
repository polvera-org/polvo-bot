import type { RouteObject } from "react-router";

import { AgentEditor } from "./AgentEditor";

/** Create and edit an agent (owner: `ui-agent-editor`). */
export const agentEditorRoutes: RouteObject[] = [
  { path: "agents/new", element: <AgentEditor /> },
  { path: "agents/:agentId/edit", element: <AgentEditor /> },
];
