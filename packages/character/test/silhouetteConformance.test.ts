// The `silhouette` style against the conformance suite every style must pass. Its own file, so no
// other live character shares the page while the suite counts frames and timers.
import { describe, it } from "vitest";

import { silhouetteStyle } from "../src/index.js";
import { styleConformance } from "../src/testing/index.js";

describe("silhouette style conformance", () => {
  for (const c of styleConformance(silhouetteStyle)) it(c.name, () => c.run());
});
