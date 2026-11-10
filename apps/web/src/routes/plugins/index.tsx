import type { RouteObject } from "react-router";

import { PluginDetail } from "./PluginDetail";
import { PluginsPage } from "./PluginsPage";

/** Plugins list and one plugin (owner: `ui-plugins`). */
export const pluginsRoutes: RouteObject[] = [
  { path: "plugins", element: <PluginsPage /> },
  { path: "plugins/:pluginId", element: <PluginDetail /> },
];
