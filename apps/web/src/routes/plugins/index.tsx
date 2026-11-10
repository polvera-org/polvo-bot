import type { RouteObject } from "react-router";

import { PluginsPage } from "./PluginsPage";

export const pluginsRoutes: RouteObject[] = [{ path: "plugins", element: <PluginsPage /> }];
