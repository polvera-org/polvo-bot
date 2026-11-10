import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { AGENT_AVATAR_PALETTE_COUNT, AgentAvatar, agentAvatarTraits } from "../src/index.js";

const seeds = Array.from({ length: 200 }, (_, i) => `agent-${i}`);

describe("agentAvatarTraits", () => {
  it("is deterministic", () => {
    for (const seed of ["Polvo", "Finance Bot", "Reviewer"]) {
      expect(agentAvatarTraits(seed)).toEqual(agentAvatarTraits(seed));
    }
  });

  it("varies across seeds", () => {
    const all = seeds.map(agentAvatarTraits);
    const distinct = (pick: (t: (typeof all)[number]) => unknown) => new Set(all.map(pick)).size;
    expect(distinct((t) => t.eyes)).toBeGreaterThanOrEqual(4);
    expect(distinct((t) => t.mouth)).toBeGreaterThanOrEqual(4);
    expect(distinct((t) => t.background)).toBeGreaterThanOrEqual(4);
    expect(distinct((t) => t.palette)).toBe(AGENT_AVATAR_PALETTE_COUNT);
  });

  it("keeps palette and wobble in range", () => {
    for (const t of seeds.map(agentAvatarTraits)) {
      expect(t.palette).toBeGreaterThanOrEqual(1);
      expect(t.palette).toBeLessThanOrEqual(AGENT_AVATAR_PALETTE_COUNT);
      for (const w of t.wobble) expect(Math.abs(w)).toBeLessThanOrEqual(1);
    }
  });

  it("falls back to a stable seed when empty", () => {
    expect(agentAvatarTraits("")).toEqual(agentAvatarTraits("   "));
    expect(agentAvatarTraits("").seed).not.toBe("");
  });
});

describe("AgentAvatar", () => {
  it("renders the same markup for the same seed", () => {
    const a = renderToStaticMarkup(<AgentAvatar seed="Builder" />);
    const b = renderToStaticMarkup(<AgentAvatar seed="Builder" />);
    expect(a).toBe(b);
    expect(a).not.toBe(renderToStaticMarkup(<AgentAvatar seed="Reviewer" />));
  });

  it("uses only theme tokens for color", () => {
    for (const seed of seeds.slice(0, 40)) {
      const html = renderToStaticMarkup(<AgentAvatar seed={seed} />);
      expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(html).not.toMatch(/rgb|hsl/i);
      const { palette } = agentAvatarTraits(seed);
      expect(html).toContain(`var(--polvo-avatar-${palette}-bg)`);
      expect(html).toContain(`var(--polvo-avatar-${palette}-accent)`);
    }
  });

  it("is a named image with name, decorative without", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="Polvo" name="Polvo" size="xl" />
        <AgentAvatar seed="Ana" />
      </>,
    );
    const img = screen.getByRole("img", { name: "Polvo" });
    expect(img).toHaveClass("polvo-agent-avatar", "polvo-agent-avatar--xl");
    expect(screen.getAllByRole("img")).toHaveLength(1);
    const decorative = container.querySelectorAll(".polvo-agent-avatar")[1];
    expect(decorative).toHaveAttribute("aria-hidden", "true");
    expect(decorative).toHaveClass("polvo-agent-avatar--md");
  });

  it("gives every avatar its own clip id", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="Polvo" />
        <AgentAvatar seed="Polvo" />
      </>,
    );
    const ids = [...container.querySelectorAll("clipPath")].map((c) => c.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toMatch(/^[\w-]+$/);
      expect(container.querySelector(`[clip-path="url(#${id})"]`)).not.toBeNull();
    }
  });

  it("forwards ref and merges className", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<AgentAvatar ref={ref} seed="Polvo" name="Polvo" className="extra" />);
    expect(ref.current).toBe(screen.getByRole("img", { name: "Polvo" }));
    expect(ref.current).toHaveClass("polvo-agent-avatar", "extra");
  });
});
