import type { RouteObject } from "react-router";

import { ReviewPage } from "./ReviewPage";

/** The owner's review queue (orchestration, `web-proto`). */
export const reviewRoutes: RouteObject[] = [{ path: "review", element: <ReviewPage /> }];
