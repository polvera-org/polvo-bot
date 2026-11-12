import type { RouteObject } from "react-router";

import type { RouteHandle } from "../../layout/Shell";
import { OfficePage } from "./OfficePage";

// The office is the team picture: a canvas that takes the whole width on a tablet.
const handle: RouteHandle = { focus: true };

/** The team live, read-only (plan "office"). */
export const officeRoutes: RouteObject[] = [{ path: "office", element: <OfficePage />, handle }];
