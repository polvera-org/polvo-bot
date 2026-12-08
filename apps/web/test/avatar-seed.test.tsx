// One agent, one character: the seed is normalised the same way in @polvo/shared (what the API
// saves) and @polvo/character (what draws it), and every view's helper draws an agent from the
// same seed.
import { normalizeSeed, silhouetteSpecForSeed } from "@polvo/character";
import { avatarSeedOf, normalizeAvatarSeed, randomAvatarSeed } from "@polvo/shared";
import { AgentAvatar, PolvoIcon } from "@polvo/ui";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { agentSeed, lookOf } from "../src/lib/agents";
import { isPolvoLook, lookName } from "../src/routes/auth/lead";

const SAMPLES = [
  "Polvo",
  " polvo ",
  "Finance Bot!",
  "João  Café",
  "東京 ラボ",
  "--x__y--",
  "!!!",
  "",
  "a".repeat(120),
  "Ünïcödé — Agent № 7",
  "emoji 🐙 seed",
  // 63 letters and one astral character: cut by whole characters, never half a surrogate pair
  "a".repeat(63) + "\u{20000}",
  "a".repeat(64) + "\u{20000}",
];

describe("avatar seeds", () => {
  it("never cut a character in half at the length cap", () => {
    for (const s of SAMPLES) {
      const seed = normalizeAvatarSeed(s);
      expect(seed, JSON.stringify(s)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      expect(Array.from(seed).length).toBeLessThanOrEqual(64);
    }
    expect(normalizeAvatarSeed("a".repeat(63) + "\u{20000}")).toBe("a".repeat(63) + "\u{20000}");
  });

  it("normalise the same way where they are saved and where they are drawn", () => {
    for (const s of [...SAMPLES, ...Array.from({ length: 20 }, () => randomAvatarSeed())]) {
      expect(normalizeAvatarSeed(s), JSON.stringify(s)).toBe(normalizeSeed(s));
    }
  });

  it("draw the seed polvo, however typed, as the lagoon octopus", () => {
    for (const s of ["polvo", "Polvo", " POLVO "]) {
      expect(silhouetteSpecForSeed(s)).toMatchObject({ shape: "octopus", color: "lagoon" });
      expect(isPolvoLook(s)).toBe(true);
    }
  });

  it("give every view the same seed for one agent", () => {
    const agent = { name: "Night Owl", slug: "night-owl", avatarSeed: "Moon Moth" };
    const seed = "moon-moth";
    expect(agentSeed(agent)).toBe(seed);
    expect(lookOf(agent).seed).toBe(seed);
    expect(avatarSeedOf(agent)).toBe(seed);
    // a row saved before seeds defaulted: the slug, never the id or a list position
    expect(agentSeed({ name: "Night Owl", slug: "night-owl-2", avatarSeed: null })).toBe(
      "night-owl-2",
    );
    expect(agentSeed({ name: "Night Owl", avatarSeed: null })).toBe("night-owl");
  });

  it("draw one agent as one picture at every size and in every spelling", () => {
    const shapeOf = (seed: string, size: number) =>
      render(<AgentAvatar seed={seed} size={size} />)
        .container.querySelector(".polvo-agent-avatar")!
        .getAttribute("data-shape");
    const want = silhouetteSpecForSeed("moon-moth").shape;
    for (const size of [20, 24, 32, 40, 44]) {
      expect(shapeOf("Moon Moth", size)).toBe(want);
      expect(shapeOf("moon-moth", size)).toBe(want);
    }
    expect(lookName("Moon Moth")).toBe(lookName("moon-moth"));
  });

  it("draws the app's own icon as the same octopus the seed polvo draws", () => {
    const icon = render(<PolvoIcon size={64} />).container;
    const avatar = render(<AgentAvatar seed="polvo" size={64} animated={false} />).container;
    const outline = (c: HTMLElement) => c.querySelector('[data-part="shape"]')!.getAttribute("d");
    expect(outline(icon)).toBe(outline(avatar));
  });
});
