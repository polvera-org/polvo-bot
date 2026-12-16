import { Navigate, type RouteObject } from "react-router";

import { GithubPage } from "./GithubPage";

/**
 * The GitHub place (#625): the bot account's connection and the repositories it reaches. The one
 * GitHub entry of the app; the old Settings address leads here, so a saved link still opens it.
 */
export const githubRoutes: RouteObject[] = [
  { path: "github", element: <GithubPage /> },
  { path: "settings/github", element: <Navigate to="/github" replace /> },
];
