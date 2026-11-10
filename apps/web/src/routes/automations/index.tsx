import type { RouteObject } from "react-router";

import { AutomationDetail } from "./AutomationDetail";
import { AutomationRun } from "./AutomationRun";
import { AutomationsPage } from "./AutomationsPage";

/** Automations list, one automation, one run (owner: `ui-automations`). The canvas is `./editor`. */
export const automationsRoutes: RouteObject[] = [
  { path: "automations", element: <AutomationsPage /> },
  { path: "automations/:automationId", element: <AutomationDetail /> },
  { path: "automations/:automationId/runs/:runId", element: <AutomationRun /> },
];
