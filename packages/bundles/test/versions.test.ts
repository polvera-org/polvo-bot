// Guards "update available": the content of an entry may change only together with its version.
// `pnpm --filter @polvo/bundles lock` rewrites test/versions.lock.json after you bump a version.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { contentHash } from "@polvo/kernel";

import { catalog, contentOf, sourceHash } from "../src/index.js";

const lockPath = fileURLToPath(new URL("./versions.lock.json", import.meta.url));
type Lock = Record<string, { version: number; hash: string }>;

const current: Lock = {};
for (const a of catalog.bundle.agents) current[a.key] = { version: a.version, hash: sourceHash("agent", a) };
for (const s of catalog.bundle.skills) current[s.key] = { version: s.version, hash: sourceHash("skill", s) };
for (const x of catalog.bundle.automations) current[x.key] = { version: x.version, hash: sourceHash("automation", x) };

describe("versions", () => {
  if (process.env.UPDATE_LOCK) {
    it("writes the lock", () => {
      writeFileSync(lockPath, JSON.stringify(Object.fromEntries(Object.entries(current).sort()), null, 2) + "\n");
    });
    return;
  }
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as Lock;

  it("has an entry in the lock for every key, and none extra", () => {
    expect(Object.keys(current).sort()).toEqual(Object.keys(lock).sort());
  });

  for (const [key, now] of Object.entries(current)) {
    it(`${key}: content changed only with a version bump`, () => {
      const was = lock[key]!;
      expect(now.version).toBeGreaterThanOrEqual(was.version);
      if (now.version === was.version)
        expect(now.hash, `content of ${key} changed: bump its version, then run \`pnpm --filter @polvo/bundles lock\``).toBe(was.hash);
    });
  }

  it("hashes are stable and sensitive to edits", () => {
    const agent = catalog.bundle.agents[0]!;
    const h = sourceHash("agent", agent);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceHash("agent", { ...agent })).toBe(h);
    expect(sourceHash("agent", { ...agent, instructions: agent.instructions + " " })).not.toBe(h);
    // identity and listing data are not content
    expect(sourceHash("agent", { ...agent, version: 99, summary: "x", tags: ["x"] })).toBe(h);
    expect(h).toBe(contentHash(contentOf("agent", agent)));
  });
});
