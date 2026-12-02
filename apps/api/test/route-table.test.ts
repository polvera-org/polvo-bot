// The route table, pinned: every route the app serves, one line each, against
// `test/fixtures/route-table.txt`. A plain comparison, not a snapshot, so no run rewrites the
// file. A new or changed route updates it: `POLVO_UPDATE_ROUTE_TABLE=1 pnpm --filter @polvo/api
// exec vitest run test/route-table.test.ts`, and the API surface shows in the diff.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/route-table.txt", import.meta.url));

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("route table", () => {
  let w: World;
  beforeAll(async () => {
    w = await startWorld();
  });
  afterAll(async () => {
    await w?.close();
  });

  it("matches test/fixtures/route-table.txt", () => {
    const lines = w.app.polvoRoutes.map((r) =>
      [
        r.method,
        r.url,
        r.public ? "public" : "private",
        r.space ? "space" : "no-space",
        r.signedOutRedirect ? "redirect" : "-",
      ].join(" "),
    );
    const text = `${lines.sort().join("\n")}\n`;
    if (process.env.POLVO_UPDATE_ROUTE_TABLE === "1") writeFileSync(FIXTURE, text);
    expect(text).toBe(readFileSync(FIXTURE, "utf8"));
  });
});
