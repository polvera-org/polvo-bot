import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import {
  AGENT_AVATAR_PALETTE_COUNT,
  AgentAvatar,
  agentAvatarDetail,
  agentAvatarTraits,
} from "../src/index.js";
import {
  AGENT_AVATAR_VIEWBOX,
  octopusGeometry,
  type AgentAvatarDetail,
} from "../src/components/AgentAvatar/geometry.js";
import {
  AGENT_AVATAR_ARMS,
  AGENT_AVATAR_BODIES,
  AGENT_AVATAR_EYES,
  AGENT_AVATAR_MARKINGS,
  AGENT_AVATAR_MOUTHS,
} from "../src/components/AgentAvatar/traits.js";

const seeds = Array.from({ length: 200 }, (_, i) => `agent-${i}`);
const DETAILS: readonly AgentAvatarDetail[] = ["tiny", "small", "full"];

describe("agentAvatarTraits", () => {
  it("is deterministic", () => {
    for (const seed of ["Polvo", "Finance Bot", "Reviewer"]) {
      expect(agentAvatarTraits(seed)).toEqual(agentAvatarTraits(seed));
    }
  });

  it("covers every option across seeds", () => {
    const all = seeds.map(agentAvatarTraits);
    const distinct = (pick: (t: (typeof all)[number]) => unknown) => new Set(all.map(pick)).size;
    expect(distinct((t) => t.palette)).toBe(AGENT_AVATAR_PALETTE_COUNT);
    expect(distinct((t) => t.body)).toBe(AGENT_AVATAR_BODIES.length);
    expect(distinct((t) => t.eyes)).toBe(AGENT_AVATAR_EYES.length);
    expect(distinct((t) => t.mouth)).toBe(AGENT_AVATAR_MOUTHS.length);
    expect(distinct((t) => t.arms)).toBe(AGENT_AVATAR_ARMS.length);
    expect(distinct((t) => t.marking)).toBe(AGENT_AVATAR_MARKINGS.length);
    expect(distinct((t) => t.eyeGap)).toBe(3);
    expect(distinct((t) => t.curl)).toBe(3);
  });

  it("keeps 30 agents apart on the cues that survive at small sizes", () => {
    // colour, silhouette, eyes and marking are what read at 28–40px
    const looks = seeds
      .slice(0, 30)
      .map(agentAvatarTraits)
      .map((t) => `${t.palette}|${t.body}|${t.eyes}|${t.marking}|${t.arms}`);
    expect(new Set(looks).size).toBe(30);
  });

  it("keeps values in range", () => {
    for (const t of seeds.map(agentAvatarTraits)) {
      expect(t.palette).toBeGreaterThanOrEqual(1);
      expect(t.palette).toBeLessThanOrEqual(AGENT_AVATAR_PALETTE_COUNT);
      expect(t.phase).toBeGreaterThanOrEqual(0);
      expect(t.phase).toBeLessThan(1);
      for (const w of t.wobble) expect(Math.abs(w)).toBeLessThanOrEqual(1);
    }
  });

  it("has no hat or glasses trait: those belong to polvera", () => {
    const keys = Object.keys(agentAvatarTraits("Polvo")).join(" ");
    expect(keys).not.toMatch(/hat|glass/i);
  });

  it("falls back to a stable seed when empty", () => {
    expect(agentAvatarTraits("")).toEqual(agentAvatarTraits("   "));
    expect(agentAvatarTraits("").seed).not.toBe("");
  });
});

describe("octopusGeometry", () => {
  it("picks the detail tier from pixel size", () => {
    expect(agentAvatarDetail(20)).toBe("tiny");
    expect(agentAvatarDetail(24)).toBe("tiny");
    expect(agentAvatarDetail(32)).toBe("small");
    expect(agentAvatarDetail(40)).toBe("small");
    expect(agentAvatarDetail(64)).toBe("full");
    expect(agentAvatarDetail(128)).toBe("full");
  });

  it("always has a mantle, four front arms and two eyes; four back arms above tiny", () => {
    for (const seed of seeds) {
      const t = agentAvatarTraits(seed);
      for (const detail of DETAILS) {
        const g = octopusGeometry(t, detail);
        expect(g.frontArms).toHaveLength(4);
        expect(g.backArms).toHaveLength(detail === "tiny" ? 0 : 4);
        expect(g.eyes).toHaveLength(2);
      }
    }
  });

  it("simplifies at the smallest size instead of shrinking", () => {
    const t = seeds.map(agentAvatarTraits).find((x) => x.marking !== "none")!;
    const tiny = octopusGeometry(t, "tiny");
    expect(tiny.marking).toBeNull();
    expect(tiny.mouth).toBeNull();
    expect(tiny.backArms).toHaveLength(0);
    expect(tiny.viewBox.size).toBeLessThan(100);
    const full = octopusGeometry(t, "full");
    expect(full.marking).not.toBeNull();
    expect(full.mouth).not.toBeNull();
  });

  it("back arms start inside the mantle and rest low, like legs", () => {
    for (const seed of seeds) {
      const g = octopusGeometry(agentAvatarTraits(seed), "full");
      const mantleBottom = Math.max(...g.mantleOutline.map((p) => p[1]));
      for (const arm of g.backArms) {
        expect(arm.root[1]).toBeLessThan(mantleBottom);
        const lowest = Math.max(...arm.outline.map((p) => p[1]));
        const highest = Math.min(...arm.outline.map((p) => p[1]));
        expect(lowest).toBeGreaterThan(84); // the tip reaches the floor
        expect(highest).toBeGreaterThan(arm.root[1] - 6); // never raised like a wing
      }
    }
  });

  it("keeps every shape inside its viewBox", () => {
    for (const seed of seeds) {
      const t = agentAvatarTraits(seed);
      for (const detail of DETAILS) {
        const g = octopusGeometry(t, detail);
        const { x, y, size } = AGENT_AVATAR_VIEWBOX[detail];
        const points = [
          ...g.mantleOutline,
          ...[...g.backArms, ...g.frontArms].flatMap((a) => a.outline),
        ];
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        const where = `${seed} ${detail}`;
        expect(Math.min(...xs), where).toBeGreaterThanOrEqual(x);
        expect(Math.max(...xs), where).toBeLessThanOrEqual(x + size);
        expect(Math.min(...ys), where).toBeGreaterThanOrEqual(y);
        expect(Math.max(...ys), where).toBeLessThanOrEqual(y + size);
      }
    }
  });

  it("keeps the eyes inside the mantle", () => {
    for (const seed of seeds) {
      const t = agentAvatarTraits(seed);
      for (const detail of DETAILS) {
        const g = octopusGeometry(t, detail);
        const xs = g.mantleOutline.filter((p) => Math.abs(p[1] - 46) < 14).map((p) => p[0]);
        for (const eye of g.eyes) {
          const r = eye.kind === "ellipse" ? eye.rx : 6;
          expect(eye.cx - r).toBeGreaterThan(Math.min(...xs));
          expect(eye.cx + r).toBeLessThan(Math.max(...xs));
        }
      }
    }
  });
});

describe("AgentAvatar", () => {
  it("renders the same markup for the same seed", () => {
    const a = renderToStaticMarkup(<AgentAvatar seed="Builder" />);
    const b = renderToStaticMarkup(<AgentAvatar seed="Builder" />);
    expect(a).toBe(b);
    expect(a).not.toBe(renderToStaticMarkup(<AgentAvatar seed="Reviewer" />));
  });

  it("is flat solid ink: no gradients, opacity, filters, patterns or raw colours", () => {
    for (const seed of seeds.slice(0, 40)) {
      for (const size of ["xs", "lg", "2xl"] as const) {
        const html = renderToStaticMarkup(<AgentAvatar seed={seed} size={size} animated />);
        expect(html).not.toMatch(/gradient|opacity|filter|pattern|<mask|<image|shadow/i);
        expect(html).not.toMatch(/#[0-9a-f]{3,8}\b/i);
        expect(html).not.toMatch(/rgb|hsl/i);
        const { palette } = agentAvatarTraits(seed);
        for (const role of ["body", "back", "mark", "face"]) {
          expect(html).toContain(`var(--polvo-avatar-${palette}-${role})`);
        }
      }
    }
  });

  it("draws back arms before the mantle and front arms after it", () => {
    const { container } = render(<AgentAvatar seed="Polvo" size="xl" />);
    const parts = [...container.querySelectorAll("path")].map((p) => p.getAttribute("class") ?? "");
    const mantle = parts.findIndex((c) => c.includes("__mantle"));
    const back = parts.map((c, i) => (c.includes("__back") ? i : -1)).filter((i) => i >= 0);
    const front = parts
      .map((c, i) => (c.includes("__arm") && c.includes("__body") ? i : -1))
      .filter((i) => i >= 0);
    expect(back).toHaveLength(4);
    expect(front).toHaveLength(4);
    expect(Math.max(...back)).toBeLessThan(mantle);
    expect(Math.min(...front)).toBeGreaterThan(mantle);
  });

  it("is still by default; animated and working opt in", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="a" />
        <AgentAvatar seed="b" animated />
        <AgentAvatar seed="c" state="working" />
      </>,
    );
    const [still, idle, busy] = container.querySelectorAll(".polvo-agent-avatar");
    expect(still).not.toHaveClass("polvo-agent-avatar--animated");
    expect(still).not.toHaveClass("polvo-agent-avatar--working");
    expect(still).toHaveAttribute("data-state", "idle");
    expect(idle).toHaveClass("polvo-agent-avatar--animated");
    expect(busy).toHaveClass("polvo-agent-avatar--working");
    expect(busy).toHaveAttribute("data-state", "working");
  });

  it("accepts a pixel size and picks the detail from it", () => {
    const { container } = render(
      <>
        <AgentAvatar seed="a" size={64} />
        <AgentAvatar seed="a" size="xs" />
        <AgentAvatar seed="a" size="xs" detail="full" />
      </>,
    );
    const [px, xs, forced] = container.querySelectorAll<HTMLElement>(".polvo-agent-avatar");
    expect(px!.style.width).toBe("64px");
    expect(px).toHaveAttribute("data-detail", "full");
    expect(xs).toHaveAttribute("data-detail", "tiny");
    expect(forced).toHaveAttribute("data-detail", "full");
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

  it("gives every marking its own clip id", () => {
    const seed = seeds.find((s) => agentAvatarTraits(s).marking !== "none")!;
    const { container } = render(
      <>
        <AgentAvatar seed={seed} />
        <AgentAvatar seed={seed} />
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
