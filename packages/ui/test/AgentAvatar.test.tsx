import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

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
      expect(spec.head).toBe("polvo");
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
    expect(avatar(scout.container)).toHaveAttribute("data-color", "sun");
    expect(avatar(quill.container)).toHaveAttribute("data-color", "lilac");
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

  it("draws a state glyph by size tier: none when tiny, the three that matter when small", () => {
    const glyph = (size: number, state: AgentAvatarState): boolean => {
      const { container, unmount } = render(
        <AgentAvatar seed="Planner" size={size} state={state} />,
      );
      const idle = render(<AgentAvatar seed="Planner" size={size} />);
      const marks = (root: HTMLElement): string =>
        ["glyphA", "glyphB"]
          .map((part) => root.querySelector(`[data-part="${part}"]`)?.outerHTML ?? "")
          .join("");
      const differs = marks(container) !== marks(idle.container);
      unmount();
      idle.unmount();
      return differs;
    };
    expect(glyph(24, "needs-you")).toBe(false);
    expect(glyph(24, "working")).toBe(false);
    expect(glyph(40, "needs-you")).toBe(true);
    expect(glyph(40, "done")).toBe(true);
    expect(glyph(40, "failed")).toBe(true);
    expect(glyph(40, "working")).toBe(false);
    expect(glyph(96, "working")).toBe(true);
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

  it("moves by default when large, and never when motion is off", () => {
    const large = render(<AgentAvatar seed="a" size="xl" />);
    expect(avatar(large.container)).toHaveClass("polvo-agent-avatar--animated");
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

  it("draws the main agent as Polvo with `look`", () => {
    const { container } = render(<AgentAvatar seed="someone-else" look="polvo" />);
    expect(avatar(container)).toHaveAttribute("data-color", "sky");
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
