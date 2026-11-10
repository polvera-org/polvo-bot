import { createBrowserRouter, createMemoryRouter, type RouteObject } from "react-router";

import { RouteError } from "./components/RouteError";
import { AppLayout } from "./layout/AppLayout";
import { RequireAuth, RequireSpace } from "./layout/guards";
import { agentsRoutes } from "./routes/agents";
import { automationsRoutes } from "./routes/automations";
import { chatRoutes } from "./routes/chat";
import { marketRoutes } from "./routes/market";
import { pagesRoutes } from "./routes/pages";
import { pluginsRoutes } from "./routes/plugins";
import { settingsRoutes } from "./routes/settings";
import { skillsRoutes } from "./routes/skills";
import { teamRoutes } from "./routes/team";

/**
 * The route table, complete for v1. Each domain owns `routes/<domain>/index.tsx` and exports its
 * `<domain>Routes`; later steps change those files, never this one.
 *
 * Tree: RequireAuth (owner signed in) → RequireSpace (a valid space is pinned) → AppLayout →
 * a pathless child whose errorElement keeps the frame alive when one view throws.
 */
export const appRoutes: RouteObject[] = [
  {
    element: <RequireAuth />,
    errorElement: <RouteError />,
    children: [
      {
        element: <RequireSpace />,
        children: [
          {
            element: <AppLayout />,
            children: [
              {
                errorElement: <RouteError />,
                children: [
                  ...chatRoutes,
                  ...agentsRoutes,
                  ...skillsRoutes,
                  ...teamRoutes,
                  ...automationsRoutes,
                  ...pagesRoutes,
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

function NotFound(): never {
  // React Router idiom: a thrown Response reaches the errorElement as a route error response.
  // eslint-disable-next-line @typescript-eslint/only-throw-error
  throw new Response("Not Found", { status: 404, statusText: "Not Found" });
}

export const createAppRouter = () => createBrowserRouter(appRoutes);

/** In-memory router for tests: same table, starts at `path`. */
export const createTestRouter = (path = "/") =>
  createMemoryRouter(appRoutes, { initialEntries: [path] });
