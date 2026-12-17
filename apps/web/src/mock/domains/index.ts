import { routes as changes } from "./changeProposals";
import { route, type MockRoute } from "../http";
import { routes as agents } from "./agents";
import { routes as agentProfile } from "./agentProfile";
import { freshInstall, routes as auth } from "./auth";
import { routes as automations } from "./automations";
import { routes as calls } from "./calls";
import { routes as chat } from "./chat";
import { routes as chatFiles } from "./chatFiles";
import { routes as folderBrowse } from "./folderBrowse";
import { routes as folderDisk } from "./folderDisk";
import { routes as folders } from "./folders";
import { routes as github } from "./github";
import { routes as market } from "./market";
import { routes as memory } from "./memory";
import { routes as navPrefs } from "./navPrefs";
import { routes as reviewDecisions } from "./reviewDecisions";
import { routes as tabLayout } from "./tabLayout";
import { routes as office } from "./office";
import { routes as orchestration } from "./orchestration";
import { routes as plugins } from "./plugins";
import { routes as promptVersions } from "./promptVersions";
import { routes as push } from "./push";
import { routes as settings } from "./settings";
import { routes as skills } from "./skills";
import { routes as spaceFiles } from "./spaceFiles";
import { routes as spaces } from "./spaces";
import { routes as team } from "./team";
import { routes as threads } from "./threads";
import { routes as updates } from "./updates";
import { routes as work } from "./work";

/**
 * Every mock route. One module per domain under `domains/`, one fixture file under `fixtures/`.
 * A new domain adds its module here and its tables to `fixtures/index.ts`; nothing else changes.
 */
export const allRoutes: MockRoute[] = [
  ...auth,
  ...spaces,
  ...threads,
  ...orchestration,
  ...changes,
  ...work,
  ...memory,
  ...office,
  ...chat,
  ...chatFiles,
  ...agents,
  ...agentProfile,
  ...promptVersions,
  ...skills,
  ...team,
  ...automations,
  ...folders,
  ...folderBrowse,
  ...folderDisk,
  ...spaceFiles,
  ...plugins,
  ...github,
  ...market,
  ...settings,
  ...updates,
  ...push,
  ...navPrefs,
  ...reviewDecisions,
  ...tabLayout,
  ...calls,
  // Mock-only: Settings → General → Reset demo data. Back to a fresh install, so the first run
  // can be walked through again; `?demo=1` (POST /__mock/sample-data) brings the samples back.
  route("POST", "/__mock/reset", (ctx) => {
    freshInstall(ctx);
    return undefined;
  }),
];
