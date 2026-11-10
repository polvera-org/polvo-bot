import type { RouteObject } from "react-router";

import type { RouteHandle } from "../../../layout/Shell";
import { AutomationEditor } from "./AutomationEditor";

// A canvas wants the whole width on a tablet (see `RouteHandle`).
const handle: RouteHandle = { focus: true };

/** Create and edit an automation on the canvas (owner: `ui-automation-editor`). */
export const automationEditorRoutes: RouteObject[] = [
  { path: "automations/new", element: <AutomationEditor />, handle },
  { path: "automations/:automationId/edit", element: <AutomationEditor />, handle },
];
