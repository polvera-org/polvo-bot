import { Navigate, useLocation, useParams, type RouteObject } from "react-router";

import { MarketEntry } from "./MarketEntry";
import { listingPath } from "./lib";

/**
 * The marketplace used to be its own page at `/market`; it is now a section of the Plugins page
 * (#624). An old link still lands: `/market?show=skills` opens the Plugins page on that group,
 * `/market/core/juno` the listing at its new address.
 */
function OldMarket() {
  const { search } = useLocation();
  return <Navigate replace to={{ pathname: "/plugins", search }} />;
}

function OldListing() {
  const params = useParams();
  const { search } = useLocation();
  return <Navigate replace to={{ pathname: listingPath(params["*"] ?? ""), search }} />;
}

/**
 * One listing of the marketplace (owner: `ui-market`); the shelf itself is `Catalog`, on the
 * Plugins page. A listing's id is a bundle key with a slash (`core/juno`), so its path is a
 * splat: `/plugins/catalog/core/juno`. It ranks above `/plugins/:pluginId` (a static segment).
 */
export const marketRoutes: RouteObject[] = [
  { path: "plugins/catalog", element: <Navigate replace to="/plugins" /> },
  { path: "plugins/catalog/*", element: <MarketEntry /> },
  { path: "market", element: <OldMarket /> },
  { path: "market/*", element: <OldListing /> },
];
