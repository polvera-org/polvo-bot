import { act, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  AGENT_AVATAR_MOODS,
  AGENT_AVATAR_STATES,
  AgentAvatar,
  POLVO,
  POLVO_ACCESSORIES,
  POLVO_HEADS,
  POLVO_PRESETS,
  POLVO_TEAM_COLORS,
  PolvoMotion,
  agentAvatarDetail,
  agentAvatarExpression,
  agentAvatarSpec,
  isPolvoExpression,
  polvoStillFrame,
  type AgentAvatarProps,
  type AgentAvatarState,
} from "../src/index.js";

/** The bundled team's saved seeds (packages/bundles/content/agents). */
const BUNDLED = {
  "otto-lead": "polvo",
  "scout-researcher": "scout",
  "pixel-page-maker": "pixel",
  "quill-writer": "quill",
  "juno-planner": "juno",
  "noor-clarifier": "noor",
  "sweep-operator": "sweep",
  "bram-builder": "bram",
  "wren-reviewer": "wren",
} as const;

const SEEDS = Array.from({ length: 200 }, (_, i) => `agent-${i}`);

function avatar(container: HTMLElement): HTMLElement {
  const root = container.querySelector<HTMLElement>(".polvo-agent-avatar");
  if (!root) throw new Error("no avatar rendered");
  return root;
}

function drawing(container: HTMLElement): string {
  return avatar(container).querySelector("svg")?.innerHTML ?? "";
}

describe("agentAvatarSpec", () => {
  it("gives the same seed the same look, every time", () => {
    for (const seed of SEEDS.slice(0, 40)) {
      expect(agentAvatarSpec(seed)).toEqual(agentAvatarSpec(seed));
    }
  });

  it("draws every agent from the engine's crayons, heads and accessories", () => {
    for (const seed of SEEDS) {
      const spec = agentAvatarSpec(seed);
      expect(POLVO_TEAM_COLORS).toContain(spec.color);
      expect(Object.keys(POLVO_HEADS)).toContain(spec.head);
      expect(POLVO_ACCESSORIES).toContain(spec.accessory);
    }
  });

  it("spreads seeds over every crayon, many body shapes and more than one accessory", () => {
    const specs = SEEDS.map((seed) => agentAvatarSpec(seed));
    expect(new Set(specs.map((s) => s.color)).size).toBe(POLVO_TEAM_COLORS.length);
    expect(new Set(specs.map((s) => polvoStillFrame(s, "full", "idle").head)).size).toBeGreaterThan(
      SEEDS.length / 2,
    );
    expect(new Set(specs.map((s) => s.accessory)).size).toBeGreaterThan(4);
  });

  it("keeps sky for Polvo: no seeded agent takes the main agent's colour", () => {
    for (const seed of SEEDS) expect(agentAvatarSpec(seed).color).not.toBe("sky");
  });

  it("draws Polvo for an empty seed and for the lead agent: sky, no accessory", () => {
    for (const seed of ["", "   ", "polvo", "otto-lead"]) {
      const spec = agentAvatarSpec(seed);
      expect(spec.color).toBe("sky");
      expect(spec.head).toBe("blob");
      expect(spec.accessory).toBe("none");
    }
    expect(POLVO_PRESETS.polvo).toEqual({
      color: POLVO.color,
      head: POLVO.head,
      accessory: POLVO.accessory,
    });
  });

  it("gives each bundled agent its fixed look", () => {
    for (const [seed, preset] of Object.entries(BUNDLED)) {
      expect(agentAvatarSpec(seed)).toMatchObject(POLVO_PRESETS[preset]);
    }
    // the bundled team never repeats a colour
    const colors = Object.values(POLVO_PRESETS).map((look) => look.color);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it("lets `look` override the seed: a preset id, or parts of a spec", () => {
    expect(agentAvatarSpec("agent-1", "polvo")).toMatchObject(POLVO_PRESETS.polvo);
    expect(agentAvatarSpec("agent-1", "quill")).toMatchObject(POLVO_PRESETS.quill);
    const custom = agentAvatarSpec("agent-1", { color: "moss", accessory: "cap" });
    expect(custom.color).toBe("moss");
    expect(custom.accessory).toBe("cap");
    expect(custom.head).toBe(agentAvatarSpec("agent-1").head);
  });
});

describe("agentAvatarExpression", () => {
  it("maps every state to an engine expression", () => {
    for (const state of AGENT_AVATAR_STATES) {
      expect(isPolvoExpression(agentAvatarExpression(state))).toBe(true);
    }
    expect(agentAvatarExpression("needs-you")).toBe("needs");
    expect(agentAvatarExpression("failed")).toBe("failed");
    expect(agentAvatarExpression("done")).toBe("done");
    expect(agentAvatarExpression("thinking")).toBe("thinking");
  });

  it("gives every state its own expression", () => {
    const seen = new Set(AGENT_AVATAR_STATES.map((state) => agentAvatarExpression(state)));
    expect(seen.size).toBe(AGENT_AVATAR_STATES.length);
  });

  it("keeps the old state names working", () => {
    expect(agentAvatarExpression("waiting")).toBe(agentAvatarExpression("needs-you"));
    expect(agentAvatarExpression("error")).toBe(agentAvatarExpression("failed"));
  });

  it("lets a mood change the idle face only", () => {
    expect(agentAvatarExpression("idle", "happy")).toBe("happy");
    expect(agentAvatarExpression("idle", "playful")).toBe("happy");
    expect(agentAvatarExpression("idle", "sleepy")).toBe("sleeping");
    expect(agentAvatarExpression("idle", "calm")).toBe("idle");
    for (const mood of AGENT_AVATAR_MOODS) {
      expect(agentAvatarExpression("working", mood)).toBe("working");
      expect(agentAvatarExpression("failed", mood)).toBe("failed");
    }
  });
});

describe("agentAvatarDetail", () => {
  it("follows the engine's size tiers", () => {
    expect(agentAvatarDetail(20)).toBe("tiny");
    expect(agentAvatarDetail(28)).toBe("tiny");
    expect(agentAvatarDetail(32)).toBe("small");
    expect(agentAvatarDetail(44)).toBe("small");
    expect(agentAvatarDetail(48)).toBe("mid");
    expect(agentAvatarDetail(96)).toBe("full");
  });
});

describe("AgentAvatar", () => {
  it("renders the same drawing for the same seed", () => {
    const a = render(<AgentAvatar seed="Planner" />);
    const b = render(<AgentAvatar seed="Planner" />);
    expect(drawing(a.container)).not.toBe("");
    expect(drawing(a.container)).toBe(drawing(b.container));
  });

  it("renders different drawings for different agents", () => {
    const scout = render(<AgentAvatar seed="scout-researcher" />);
    const quill = render(<AgentAvatar seed="quill-writer" />);
    expect(drawing(scout.container)).not.toBe(drawing(quill.container));
    expect(avatar(scout.container)).toHaveAttribute("data-style", "silhouette");
    expect(avatar(scout.container)).toHaveAttribute("data-shape", "bunny");
    expect(avatar(scout.container)).toHaveAttribute("data-color", "sage");
    expect(avatar(quill.container)).toHaveAttribute("data-shape", "bubble");
    expect(avatar(quill.container)).toHaveAttribute("data-color", "mauve");
  });

  it("draws one agent the same whatever case or spacing its seed is saved in", () => {
    const a = render(<AgentAvatar seed="Finance Bot" />);
    const b = render(<AgentAvatar seed="finance-bot" />);
    expect(drawing(a.container)).toBe(drawing(b.container));
  });

  it("is decorative without a name, and an image with one", () => {
    const { container, rerender } = render(<AgentAvatar seed="Planner" />);
    expect(avatar(container)).toHaveAttribute("aria-hidden", "true");
    expect(avatar(container)).not.toHaveAttribute("role");
    rerender(<AgentAvatar seed="Planner" name="Planner" />);
    expect(screen.getByRole("img", { name: "Planner" })).toBe(avatar(container));
    // the drawing inside never adds a second name
    expect(avatar(container).querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("applies named sizes as classes and pixel sizes inline", () => {
    const named = render(<AgentAvatar seed="a" size="lg" />);
    expect(avatar(named.container)).toHaveClass("polvo-agent-avatar--lg");
    const px = render(<AgentAvatar seed="a" size={48} />);
    expect(avatar(px.container)).toHaveStyle({ width: "48px", height: "48px" });
    expect(avatar(px.container).className).not.toMatch(/polvo-agent-avatar--(xs|sm|md|lg|xl|2xl)/);
  });

  it("picks the detail tier from the size, and lets `detail` override it", () => {
    expect(avatar(render(<AgentAvatar seed="a" size="sm" />).container)).toHaveAttribute(
      "data-detail",
      "tiny",
    );
    expect(avatar(render(<AgentAvatar seed="a" size="lg" />).container)).toHaveAttribute(
      "data-detail",
      "small",
    );
    expect(avatar(render(<AgentAvatar seed="a" size={48} />).container)).toHaveAttribute(
      "data-detail",
      "mid",
    );
    expect(avatar(render(<AgentAvatar seed="a" size="xl" />).container)).toHaveAttribute(
      "data-detail",
      "full",
    );
    expect(
      avatar(render(<AgentAvatar seed="a" size="sm" detail="full" />).container),
    ).toHaveAttribute("data-detail", "full");
  });

  it("shows each state as its own drawing, and says which on the element", () => {
    const seen = new Set<string>();
    for (const state of AGENT_AVATAR_STATES) {
      const { container, unmount } = render(<AgentAvatar seed="Planner" size={40} state={state} />);
      const root = avatar(container);
      expect(root).toHaveAttribute("data-state", state);
      expect(root).toHaveAttribute("data-expression", agentAvatarExpression(state));
      seen.add(drawing(container));
      unmount();
    }
    expect(seen.size).toBe(AGENT_AVATAR_STATES.length);
  });

  it("keeps the state it was given, old names included", () => {
    const legacy: AgentAvatarState[] = ["waiting", "error"];
    for (const state of legacy) {
      const { container, unmount } = render(<AgentAvatar seed="Planner" state={state} />);
      expect(avatar(container)).toHaveAttribute("data-state", state);
      expect(avatar(container)).toHaveClass(`polvo-agent-avatar--${state}`);
      unmount();
    }
  });

  it("badges the three states that matter above 28px: lime, a check, flame", () => {
    const badge = (size: number, state: AgentAvatarState): string | null => {
      const { container, unmount } = render(<AgentAvatar seed="Planner" size={size} state={state} />);
      const found = container.querySelector(".polvo-agent-avatar__badge")?.getAttribute("data-badge") ?? null;
      unmount();
      return found;
    };
    expect(badge(24, "needs-you")).toBeNull();
    expect(badge(40, "needs-you")).toBe("needs");
    expect(badge(40, "waiting")).toBe("needs");
    expect(badge(40, "done")).toBe("done");
    expect(badge(40, "failed")).toBe("failed");
    expect(badge(40, "working")).toBeNull();
    expect(badge(40, "idle")).toBeNull();
  });

  it("rings a working agent in the working colour at every size, and only a working one (#738)", () => {
    const ring = (size: AgentAvatarProps["size"], state: AgentAvatarState) => {
      const { container, unmount } = render(<AgentAvatar seed="Planner" size={size} state={state} />);
      const found = container.querySelector<HTMLElement>(".polvo-agent-avatar__working");
      const seen = found ? { hidden: found.getAttribute("aria-hidden"), motion: found.dataset.motion } : null;
      unmount();
      return seen;
    };
    for (const size of ["xs", "sm", 44, "xl", 96, "2xl"] as const) {
      expect(ring(size, "working")).toEqual({ hidden: "true", motion: "turning" });
    }
    for (const state of AGENT_AVATAR_STATES.filter((s) => s !== "working")) {
      expect(ring(44, state)).toBeNull();
    }
  });

  it("keeps the working ring, still, when motion is off (#738)", () => {
    const { container } = render(
      <PolvoMotion motion={false}>
        <AgentAvatar seed="Planner" size={44} state="working" animated />
      </PolvoMotion>,
    );
    const found = container.querySelector<HTMLElement>(".polvo-agent-avatar__working");
    expect(found).not.toBeNull();
    expect(found?.dataset.motion).toBe("still");
  });

  it("stays still in a list: small sizes do not animate unless asked", () => {
    for (const size of ["xs", "sm", "md", "lg"] as const) {
      const { container, unmount } = render(<AgentAvatar seed="a" size={size} state="working" />);
      expect(avatar(container)).not.toHaveClass("polvo-agent-avatar--animated");
      unmount();
    }
    const asked = render(<AgentAvatar seed="a" size="lg" animated />);
    expect(avatar(asked.container)).toHaveClass("polvo-agent-avatar--animated");
  });

  it("stays still by default at any size: a list of idle agents mounts no live character", () => {
    const { container } = render(
      <div>
        {Array.from({ length: 12 }, (_, i) => (
          <AgentAvatar key={i} seed={`agent-${i}`} size={i % 2 ? 56 : "xl"} />
        ))}
      </div>,
    );
    expect(container.querySelectorAll(".polvo-agent-avatar")).toHaveLength(12);
    expect(container.querySelectorAll(".polvo-agent-character")).toHaveLength(0);
    expect(container.querySelectorAll(".polvo-agent-avatar--animated")).toHaveLength(0);
  });

  it("moves only when asked, and never when motion is off", () => {
    const large = render(<AgentAvatar seed="a" size="xl" animated />);
    expect(avatar(large.container)).toHaveClass("polvo-agent-avatar--animated");
    expect(large.container.querySelectorAll(".polvo-agent-character")).toHaveLength(1);
    const off = render(<AgentAvatar seed="a" size="xl" animated={false} />);
    expect(avatar(off.container)).not.toHaveClass("polvo-agent-avatar--animated");
    const reduced = render(
      <PolvoMotion motion={false}>
        <AgentAvatar seed="a" size="xl" animated state="needs-you" />
      </PolvoMotion>,
    );
    const root = avatar(reduced.container);
    expect(root).not.toHaveClass("polvo-agent-avatar--animated");
    // the state still shows with motion off
    expect(root).toHaveAttribute("data-expression", "needs");
    expect(drawing(reduced.container)).not.toBe("");
  });

  it("animated: a working agent's live picture keeps moving frame after frame (#486)", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "performance"] });
    try {
      const { container } = render(<AgentAvatar seed="a" size={56} state="working" animated />);
      expect(avatar(container)).toHaveClass("polvo-agent-avatar--animated");
      /*
       * Every avatar draws in the silhouette style (`polvo` is a legacy id that maps to it), so the
       * loop under test is `tick` in packages/character/src/silhouette/style.ts, not `runtime.ts`:
       * this fails when that tick stops scheduling the next frame or stops painting.
       */
      expect(container.querySelector(".polvo-agent-character")).toHaveAttribute("data-style", "silhouette");
      const svg = () => container.querySelector(".polvo-agent-character svg")?.outerHTML ?? "";
      expect(svg()).not.toBe("");
      const seen = new Set<string>();
      for (let i = 0; i < 6; i++) {
        act(() => {
          vi.advanceTimersByTime(400);
        });
        seen.add(svg());
      }
      // the loop draws new frames while it works: not one still picture
      expect(seen.size).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("alive: a live character that follows the pointer, still when motion is off", () => {
    const live = render(<AgentAvatar seed="a" size="xl" alive />);
    expect(avatar(live.container)).toHaveClass("polvo-agent-avatar--animated");
    expect(live.container.querySelectorAll(".polvo-agent-character")).toHaveLength(1);
    const reduced = render(
      <PolvoMotion motion={false}>
        <AgentAvatar seed="a" size="xl" alive />
      </PolvoMotion>,
    );
    expect(reduced.container.querySelectorAll(".polvo-agent-character")).toHaveLength(0);
    expect(drawing(reduced.container)).not.toBe("");
  });

  it("draws Polvo itself, the lagoon octopus, with `look` or the seed polvo", () => {
    const { container } = render(<AgentAvatar seed="someone-else" look="polvo" />);
    expect(avatar(container)).toHaveAttribute("data-shape", "octopus");
    expect(avatar(container)).toHaveAttribute("data-color", "lagoon");
    const polvo = render(<AgentAvatar seed="polvo" />);
    expect(drawing(container)).toBe(drawing(polvo.container));
  });

  it("forwards the ref, className, style and native attributes", () => {
    const ref = createRef<HTMLSpanElement>();
    const { container } = render(
      <AgentAvatar
        ref={ref}
        seed="a"
        className="mine"
        style={{ opacity: 0.5 }}
        title="Planner"
        data-testid="x"
      />,
    );
    const root = avatar(container);
    expect(ref.current).toBe(root);
    expect(root).toHaveClass("polvo-agent-avatar", "mine");
    expect(root).toHaveStyle({ opacity: "0.5" });
    expect(root).toHaveAttribute("title", "Planner");
    expect(screen.getByTestId("x")).toBe(root);
  });
});
