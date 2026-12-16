import { createBrowserRouter, createMemoryRouter, parsePath, type RouteObject } from "react-router";

import { NotFound } from "./components/NotFound";
import { RouteError } from "./components/RouteError";
import { AuthDoor, RequireAuth, RequireSpace } from "./layout/guards";
import { stageRoutes } from "./layout/panes";
import { Shell } from "./layout/Shell";
import { agentsRoutes } from "./routes/agents";
import { agentEditorRoutes } from "./routes/agents/editor";
import { signInRoutes, startRoutes, welcomeRoutes } from "./routes/auth";
import { automationsRoutes } from "./routes/automations";
import { automationEditorRoutes } from "./routes/automations/editor";
import { callRoutes } from "./routes/call";
import { chatRoutes } from "./routes/chat";
import { marketRoutes } from "./routes/market";
import { officeRoutes } from "./routes/office";
import { foldersRoutes } from "./routes/folders";
import { githubRoutes } from "./routes/github";
import { pluginsRoutes } from "./routes/plugins";
import { reviewRoutes } from "./routes/review";
import { settingsRoutes } from "./routes/settings";
import { skillsRoutes } from "./routes/skills";
import { skillEditorRoutes } from "./routes/skills/editor";
import { teamRoutes } from "./routes/team";

/**
 * The route table, complete for v1 (docs/design/ux.md, "Screen inventory"). Each flow step owns
 * one folder under `routes/` and exports its routes from that folder's `index.tsx`; a step changes
 * its own folder, never this file.
 *
 * Tree:
 *   AuthDoor → /welcome, /sign-in            (no frame)
 *   RequireAuth → RequireSpace → /start      (no frame: the first run after the account)
 *   RequireAuth → RequireSpace → Shell → …   (the app: chat list, stage, dock)
 * A pathless child with an errorElement keeps the frame alive when one view throws.
 */
export const appRoutes: RouteObject[] = [
  { element: <AuthDoor only="welcome" />, errorElement: <RouteError />, children: welcomeRoutes },
  { element: <AuthDoor only="sign-in" />, errorElement: <RouteError />, children: signInRoutes },
  {
    element: <RequireAuth />,
    errorElement: <RouteError />,
    children: [
      {
        element: <RequireSpace />,
        children: [
          { errorElement: <RouteError />, children: startRoutes },
          {
            element: <Shell />,
            children: [
              {
                errorElement: <RouteError />,
                children: [
                  ...chatRoutes,
                  ...stageRoutes,
                  ...callRoutes,
                  ...agentsRoutes,
                  ...agentEditorRoutes,
                  ...skillsRoutes,
                  ...skillEditorRoutes,
                  ...teamRoutes,
                  ...officeRoutes,
                  ...automationsRoutes,
                  ...automationEditorRoutes,
                  ...foldersRoutes,
                  ...githubRoutes,
                  ...reviewRoutes,
                  ...pluginsRoutes,
                  ...marketRoutes,
                  ...settingsRoutes,
                  { path: "*", element: <NotFound /> },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];

export const createAppRouter = () => createBrowserRouter(appRoutes);

/** In-memory router for tests: same table, starts at `path` (with `state`, as a navigation leaves it). */
export const createTestRouter = (path = "/", state?: unknown) =>
  createMemoryRouter(appRoutes, {
    initialEntries: [state === undefined ? path : { ...parsePath(path), state }],
  });
