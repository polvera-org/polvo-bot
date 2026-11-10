import type { RouteObject } from "react-router";

import { PageDetail } from "./PageDetail";
import { PagesPage } from "./PagesPage";

export const pagesRoutes: RouteObject[] = [
  { path: "pages", element: <PagesPage /> },
  { path: "pages/:pageName", element: <PageDetail /> },
];
