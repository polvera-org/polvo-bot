import type { RouteObject } from "react-router";

import { AboutSettings } from "./AboutSettings";
import { AccountSettings } from "./AccountSettings";
import { AdvancedSettings } from "./AdvancedSettings";
import { AiSettings } from "./AiSettings";
import { BudgetSettings } from "./BudgetSettings";
import { CredentialsSettings } from "./CredentialsSettings";
import { GeneralSettings } from "./GeneralSettings";
import { GithubSettings } from "./GithubSettings";
import { LeadsSettings } from "./LeadsSettings";
import { NotificationsSettings } from "./NotificationsSettings";
import { SecuritySettings } from "./SecuritySettings";
import { SettingsHome } from "./SettingsHome";
import { SpacesSettings } from "./SpacesSettings";
import { UpdatesSettings } from "./UpdatesSettings";
import { WorkspacesSettings } from "./WorkspacesSettings";

/**
 * Settings (owner: `ui-settings`): the home that leads to everything tucked away, and the
 * sections that have no domain of their own. Each section is a page pushed from the home.
 */
export const settingsRoutes: RouteObject[] = [
  { path: "settings", element: <SettingsHome /> },
  { path: "settings/general", element: <GeneralSettings /> },
  { path: "settings/spaces", element: <SpacesSettings /> },
  { path: "settings/workspaces", element: <WorkspacesSettings /> },
  { path: "settings/credentials", element: <CredentialsSettings /> },
  { path: "settings/budgets", element: <BudgetSettings /> },
  { path: "settings/about", element: <AboutSettings /> },
  { path: "settings/updates", element: <UpdatesSettings /> },
  { path: "settings/github", element: <GithubSettings /> },
  { path: "settings/notifications", element: <NotificationsSettings /> },
  { path: "settings/leads", element: <LeadsSettings /> },
  { path: "settings/security", element: <SecuritySettings /> },
  { path: "settings/ai", element: <AiSettings /> },
  { path: "settings/account", element: <AccountSettings /> },
  { path: "settings/advanced", element: <AdvancedSettings /> },
];
