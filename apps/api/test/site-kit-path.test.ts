import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { harnessBuildPath } from "../src/compose.js";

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

    const onPath = harnessBuildPath({ PATH: process.env.PATH }, dataDir);

    expect(onPath[0]).toBe(bin);
    for (const p of [path.join(dataDir, "tools"), path.dirname(bin), bin, path.join(bin, "polvo-site")]) expect(mode(p)).toBe(0o755);
  });
});
