import { Navigate, type RouteObject } from "react-router";

import { CredentialsSettings } from "./CredentialsSettings";
import { GeneralSettings } from "./GeneralSettings";
import { SettingsLayout } from "./SettingsLayout";
import { WorkspacesSettings } from "./WorkspacesSettings";

export const settingsRoutes: RouteObject[] = [
  {
    path: "settings",
    element: <SettingsLayout />,
    children: [
      { index: true, element: <Navigate to="general" replace /> },
      { path: "general", element: <GeneralSettings /> },
      { path: "workspaces", element: <WorkspacesSettings /> },
      { path: "credentials", element: <CredentialsSettings /> },
    ],
  },
];
