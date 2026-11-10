import type { RouteObject } from "react-router";

import { AutomationDetail } from "./AutomationDetail";
import { AutomationsPage } from "./AutomationsPage";

export const automationsRoutes: RouteObject[] = [
  { path: "automations", element: <AutomationsPage /> },
  { path: "automations/:automationId", element: <AutomationDetail /> },
];
