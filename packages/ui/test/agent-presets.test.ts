// Guards the one source of the bundled team's looks: every agent `packages/bundles` ships must
// have a fixed preset here, or it would be drawn from its seed's hash. Reads the content files, so
// ui does not depend on bundles.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { POLVO_PRESETS, agentAvatarSpec } from "../src/index.js";
import { avatarPresetOf } from "../src/components/AgentAvatar/traits.js";

const agentsDir = join(dirname(fileURLToPath(import.meta.url)), "../../bundles/content/agents/");
const seeds = readdirSync(agentsDir)
  .filter((f) => f.endsWith(".md"))
  .map((f) => {
    const seed = /^avatarSeed:\s*(\S+)\s*$/m.exec(readFileSync(agentsDir + f, "utf8"))?.[1];
    return { file: f, seed };
  });

describe("bundled agent presets", () => {
  it("reads every bundled agent's seed", () => {
    expect(seeds.length).toBeGreaterThanOrEqual(9);
    for (const s of seeds) expect(s.seed, s.file).toBeTruthy();
  });

  it("has a preset for every bundled agent's avatar seed, and draws it", () => {
    for (const { file, seed } of seeds) {
      const preset = avatarPresetOf(seed!);
      expect(preset, `${file}: avatarSeed "${seed}" has no preset in packages/character/src/looks.ts`).toBeDefined();
      expect(agentAvatarSpec(seed!)).toMatchObject(POLVO_PRESETS[preset!]);
    }
  });

  it("gives no preset to a seed it does not know", () => {
    expect(avatarPresetOf("agent-7")).toBeUndefined();
    expect(avatarPresetOf("toString")).toBeUndefined();
  });
});
