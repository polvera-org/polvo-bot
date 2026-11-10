import type { RouteObject } from "react-router";

import type { RouteHandle } from "../../layout/Shell";
import { TeamPage } from "./TeamPage";

// The team map is a canvas: it takes the whole width on a tablet (see `RouteHandle`).
const handle: RouteHandle = { focus: true };

/** Who can ask whom (owner: `ui-team`). */
export const teamRoutes: RouteObject[] = [{ path: "team", element: <TeamPage />, handle }];
