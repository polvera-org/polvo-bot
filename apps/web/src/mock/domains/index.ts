import { route, type MockRoute } from "../http";
import { routes as agents } from "./agents";
import { routes as auth } from "./auth";
import { routes as automations } from "./automations";
import { routes as chat } from "./chat";
import { routes as market } from "./market";
import { routes as pages } from "./pages";
import { routes as plugins } from "./plugins";
import { routes as settings } from "./settings";
import { routes as skills } from "./skills";
import { routes as spaces } from "./spaces";
import { routes as team } from "./team";
import { routes as threads } from "./threads";

/**
 * Every mock route. One module per domain under `domains/`, one fixture file under `fixtures/`.
 * A new domain adds its module here and its tables to `fixtures/index.ts`; nothing else changes.
 */
export const allRoutes: MockRoute[] = [
  ...auth,
  ...spaces,
  ...threads,
  ...chat,
  ...agents,
  ...skills,
  ...team,
  ...automations,
  ...pages,
  ...plugins,
  ...market,
  ...settings,
  // Mock-only: reseed everything (Settings → General → Reset demo data).
  route("POST", "/__mock/reset", (ctx) => {
    ctx.reset();
    return undefined;
  }),
];
