import type { RouteObject } from "react-router";

import { MarketEntry } from "./MarketEntry";
import { MarketPage } from "./MarketPage";

/**
 * Marketplace and one listing (owner: `ui-market`). A listing's id is a bundle key with a slash
 * (`core/juno`), so its path is a splat: `/market/core/juno`.
 */
export const marketRoutes: RouteObject[] = [
  { path: "market", element: <MarketPage /> },
  { path: "market/*", element: <MarketEntry /> },
];
