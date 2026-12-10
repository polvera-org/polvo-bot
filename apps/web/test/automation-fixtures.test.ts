import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as prettier from "prettier";
import { describe, expect, it } from "vitest";

import { fixtureFiles, type FixturePackages } from "./automations-gen/generate.mjs";

/**
 * The mock's automation fixtures are generated (automations-gen/catalog.mjs): the generator, run
 * here in memory on the packages' source, must write exactly what is committed. On a failure,
 * build the packages and run the generator (catalog.mjs, its first lines say how).
 *
 * The packages are not dependencies of the web app (scripts/cross-reads.mjs and turbo.json declare
 * this read): their source is loaded by path at run time, so the app's typecheck stays its own.
 */
const ROOT = resolve(__dirname, "../../..");

const load = (file: string): Promise<unknown> => import(/* @vite-ignore */ file);

/**
 * The bundles catalog's automations and agents, read from its build in a plain node process: it
 * loads its content from disk, next to its own module, which this test environment cannot do from
 * source. Null when the package is not built.
 */
function bundlesCatalog(): unknown {
  const dist = resolve(ROOT, "packages/bundles/dist/index.js");
  if (!existsSync(dist)) {
    // CI builds it first (turbo.json: @polvo/web#test depends on @polvo/bundles#build), so a
    // missing build there is a broken pipeline, not a reason to pass. Locally: skipped.
    if (process.env.CI)
      throw new Error(`packages/bundles is not built (${dist}); CI must build it`);
    return null;
  }
  const json = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { catalog } from ${JSON.stringify(dist)};
       const { automations, agents } = catalog.bundle;
       console.log(JSON.stringify({ automations, agents }));`,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return { catalog: { bundle: JSON.parse(json) as unknown } };
}

describe("automation fixtures match their generator", () => {
  it("catalog, bundled automations and validation goldens", async () => {
    const bundles = bundlesCatalog();
    if (!bundles) return;
    const pkgs: FixturePackages = {
      kernel: await load(`${ROOT}/packages/kernel/src/index.ts`),
      automations: await load(`${ROOT}/packages/automations/src/index.ts`),
      pagesTools: await load(`${ROOT}/packages/pages/src/tools.ts`),
      workStatus: await load(`${ROOT}/packages/engine/src/orchestration/work-status.ts`),
      bundles,
      research: await load(`${ROOT}/packages/plugins/research/src/index.ts`),
      slack: await load(`${ROOT}/packages/plugins/slack/src/index.ts`),
    };
    const files = await fixtureFiles(pkgs, prettier, ROOT);
    expect(Object.keys(files)).toHaveLength(3);
    for (const [rel, text] of Object.entries(files)) {
      const committed = readFileSync(resolve(ROOT, rel), "utf8");
      expect(committed, `${rel} differs from the generator: run automations-gen/catalog.mjs`).toBe(
        text,
      );
    }
  });
});
