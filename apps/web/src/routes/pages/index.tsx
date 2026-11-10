import type { RouteObject } from "react-router";

import { PageDetail } from "./PageDetail";
import { PagesPage } from "./PagesPage";

/** Pages list and one page (owner: `ui-pages`). */
export const pagesRoutes: RouteObject[] = [
  { path: "pages", element: <PagesPage /> },
  { path: "pages/:pageName", element: <PageDetail /> },
];
