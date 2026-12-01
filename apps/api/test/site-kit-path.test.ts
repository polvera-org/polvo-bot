import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { harnessBuildPath, siteKitWrapper } from "../src/compose.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const mode = (p: string) => statSync(p).mode & 0o777;

describe("the polvo-site wrapper on a run's PATH", () => {
  it("can be reached and run by a user outside the service's group, even when an older start shut it", () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "polvo-kit-"));
    dirs.push(dataDir);
    // As an older build under a tight umask left it: group only, nothing for others.
    const bin = path.join(dataDir, "tools", "polvo-site", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, "polvo-site"), "#!/bin/sh\n");
    for (const p of [path.join(bin, "polvo-site"), bin, path.dirname(bin), path.join(dataDir, "tools")]) chmodSync(p, 0o750);

    expect(siteKitWrapper(dataDir, "/somewhere/polvo-site.mjs")).toBe(bin);

    for (const p of [path.join(dataDir, "tools"), path.dirname(bin), bin, path.join(bin, "polvo-site")]) expect(mode(p)).toBe(0o755);
  });
});

describe("a Sandcrab run's build path (issue #84)", () => {
  const config = { harness: { buildPath: null }, hostEnv: { path: "/nowhere" } } as unknown as Parameters<typeof harnessBuildPath>[0];

  it("starts with the exported kit's wrapper, then node's folder; nothing under the data folder, which a sandbox does not mount", () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "polvo-kit-"));
    dirs.push(dataDir);
    const bin = "/opt/polvo-harness/polvo-site/0123456789abcdef/bin";
    expect(harnessBuildPath(config, dataDir, { siteKitBin: bin })).toEqual([bin, path.dirname(process.execPath)]);
    expect(existsSync(path.join(dataDir, "tools"))).toBe(false);
  });

  it("without an export there is no polvo-site on it", () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "polvo-kit-"));
    dirs.push(dataDir);
    expect(harnessBuildPath(config, dataDir, { siteKitBin: null })).toEqual([path.dirname(process.execPath)]);
    expect(existsSync(path.join(dataDir, "tools"))).toBe(false);
  });

  it("keeps POLVO_BUILD_PATH, after the wrapper", () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "polvo-kit-"));
    dirs.push(dataDir);
    const own = { ...config, harness: { buildPath: ["/a/bin", "/b/bin"] } } as unknown as Parameters<typeof harnessBuildPath>[0];
    expect(harnessBuildPath(own, dataDir, { siteKitBin: "/h/polvo-site/x/bin" })).toEqual(["/h/polvo-site/x/bin", "/a/bin", "/b/bin"]);
  });
});
