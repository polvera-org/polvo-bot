import { describe, expect, it } from "vitest";

import { PI_NODE_MIN, PI_PIN, PI_RECIPE_ID } from "../src/pin.js";

interface LockEntry {
  version?: string;
  resolved?: string;
  integrity?: string;
  dev?: boolean;
}

describe("PI_PIN", () => {
  it("is the `pi` recipe for pi 1.8.0 exactly, started from its bundled CLI", () => {
    expect(PI_RECIPE_ID).toBe("pi");
    expect(PI_PIN).toMatchObject({
      id: "pi",
      package: "@earendil-works/pi-coding-agent",
      version: "1.8.0",
      entry: "dist/bundle/cli.js",
    });
    expect(PI_PIN.sizeMb).toBeGreaterThanOrEqual(171);
    expect("omitOptional" in PI_PIN).toBe(false);
    expect(PI_NODE_MIN).toBe("22.19.0");
  });

  it("names one exact dependency, and the lockfile resolves it with every tarball on the npm registry", () => {
    const manifest = JSON.parse(PI_PIN.manifest) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.dependencies).toEqual({ [PI_PIN.package]: PI_PIN.version });
    const lock = JSON.parse(PI_PIN.lockfile) as {
      name: string;
      lockfileVersion: number;
      packages: Record<string, LockEntry & { dependencies?: Record<string, string> }>;
    };
    expect(lock.name).toBe(manifest.name);
    expect(lock.lockfileVersion).toBe(3);
    expect(lock.packages[""]?.dependencies).toEqual(manifest.dependencies);
    expect(lock.packages[`node_modules/${PI_PIN.package}`]?.version).toBe(PI_PIN.version);
    const entries = Object.entries(lock.packages).filter(([key]) => key !== "");
    expect(entries.length).toBeGreaterThan(1);
    for (const [key, p] of entries) {
      expect(p.resolved, key).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(p.integrity, key).toMatch(/^sha512-/);
      // `npm ci --omit=dev` installs the whole lockfile: nothing in it is a dev dependency.
      expect({ key, dev: p.dev }).toEqual({ key, dev: undefined });
    }
  });
});
