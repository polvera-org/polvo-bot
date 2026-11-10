import type { RouteObject } from "react-router";

import { MarketEntry } from "./MarketEntry";
import { MarketPage } from "./MarketPage";

/** Marketplace and one listing (owner: `ui-market`). */
export const marketRoutes: RouteObject[] = [
  { path: "market", element: <MarketPage /> },
  { path: "market/:entryId", element: <MarketEntry /> },
];
