// The page draws the bundled team with the app's own looks: one source (`@polvo/ui` presets),
// reached through the seed each agent is saved with in packages/bundles/content/agents.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { agentAvatarSpec } from "@polvo/ui";

import { CAST, CAST_SEEDS } from "../src/cast";
import { CONNECTIONS } from "../src/content";

const here = dirname(fileURLToPath(import.meta.url));
const agentsDir = join(here, "../../../packages/bundles/content/agents/");
/** Bundled agent name → its saved avatar seed. */
const bundled = new Map(
  readdirSync(agentsDir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => {
      const text = readFileSync(agentsDir + f, "utf8");
      return [
        /^name:\s*(.+)$/m.exec(text)![1]!.trim(),
        /^avatarSeed:\s*(\S+)$/m.exec(text)![1]!,
      ] as const;
    }),
);

const look = ({ color, head, accessory }: { color: string; head: string; accessory: string }) => ({
  color,
  head,
  accessory,
});

describe("the cast", () => {
  it("draws each cast member with its bundled agent's look", () => {
    for (const [id, spec] of Object.entries(CAST)) {
      const seed = CAST_SEEDS[id as keyof typeof CAST_SEEDS];
      expect(bundled.get(spec.name), id).toBe(seed);
      expect(look(spec), id).toEqual(look(agentAvatarSpec(seed)));
    }
  });

  it("lists all nine bundled agents in the Market by their saved seed", () => {
    expect(CONNECTIONS.agents.map((a) => a.name).sort()).toEqual([...bundled.keys()].sort());
    for (const a of CONNECTIONS.agents) expect(a.seed, a.name).toBe(bundled.get(a.name));
    // and draws each one from its seed's preset, never a generated look
    const market = readFileSync(join(here, "../src/market/Market.tsx"), "utf8");
    expect(market).toContain("spec={agentAvatarSpec(agent.seed)}");
  });

  it("keeps no colour, head or accessory of its own", () => {
    const srcDir = join(here, "../src/");
    const files = readdirSync(srcDir, { recursive: true, encoding: "utf8" });
    for (const f of files.filter((x) => /\.tsx?$/.test(x))) {
      const text = readFileSync(srcDir + f, "utf8");
      expect(text, f).not.toMatch(/accessory:\s*"/);
      expect(text, f).not.toMatch(/\bhead:\s*"(round|wide|tall|bulb|bell|polvo)"/);
      expect(text, f).not.toMatch(/generatePolvoAgent/);
    }
  });
});
