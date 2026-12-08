import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import {
  PolvoCharacter,
  PolvoIcon,
  silhouetteOutline,
  silhouetteSpecForSeed,
  PolvoMotion,
  PolvoWordmark,
  generatePolvoAgent,
  polvoStillFrame,
  normalizePolvoSpec,
  type PolvoCharacterHandle,
} from "../src/index.js";

const part = (svg: Element, name: string) => svg.querySelector(`[data-part="${name}"]`)!;

describe("PolvoCharacter", () => {
  it("draws Polvo and names both who it is and the state it is in", () => {
    render(<PolvoCharacter animated={false} />);
    const svg = screen.getByRole("img", { name: "Polvo, idle" });
    expect(svg).toHaveAttribute("viewBox", "0 0 100 100");
    expect(svg).toHaveAttribute("width", "96");
    expect(svg).toHaveAttribute("data-tier", "full");
    const still = polvoStillFrame(normalizePolvoSpec(), "full", "idle");
    expect(part(svg, "head")).toHaveAttribute("d", still.head);
    expect(part(svg, "arms")).toHaveAttribute("d", still.arms);
    expect(part(svg, "mouth")).toHaveAttribute("d", still.mouth!.d);
  });

  it("is decorative when the text beside it already says who and what", () => {
    const { container } = render(<PolvoCharacter animated={false} label="" />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).not.toHaveAttribute("role");
  });

  it("shows a new state as a new face, a new pose and a glyph", () => {
    const { rerender } = render(<PolvoCharacter animated={false} expression="idle" />);
    const svg = screen.getByRole("img");
    const idleArms = part(svg, "arms").getAttribute("d");
    expect(part(svg, "glyphB")).toHaveAttribute("d", "");

    rerender(<PolvoCharacter animated={false} expression="needs" />);
    expect(screen.getByRole("img", { name: "Polvo, needs you" })).toBe(svg);
    expect(svg).toHaveAttribute("data-expression", "needs");
    const needs = polvoStillFrame(normalizePolvoSpec(), "full", "needs");
    expect(part(svg, "arms").getAttribute("d")).toBe(needs.arms);
    expect(part(svg, "arms").getAttribute("d")).not.toBe(idleArms);
    expect(part(svg, "glyphA")).toHaveAttribute("d", needs.glyph!.a!.d);
    expect((part(svg, "glyphA") as SVGElement).style.fill).toBe("var(--polvo-char-lime)");

    rerender(<PolvoCharacter animated={false} expression="idle" />);
    expect(part(svg, "glyphB")).toHaveAttribute("d", "");
    expect(part(svg, "arms").getAttribute("d")).toBe(idleArms);
  });

  it("shows listening, the state of a call while the person speaks", () => {
    render(<PolvoCharacter animated={false} expression="listening" />);
    const svg = screen.getByRole("img", { name: "Polvo, listening" });
    expect(svg).toHaveAttribute("data-expression", "listening");
    const listening = polvoStillFrame(normalizePolvoSpec(), "full", "listening");
    expect(part(svg, "eye0")).toHaveAttribute("d", listening.eyes[0].d);
    expect(part(svg, "mouth")).toHaveAttribute("d", listening.mouth!.d);
    expect(part(svg, "glyphB")).toHaveAttribute("d", "");
  });

  it("picks the detail tier from the size, unless one is forced", () => {
    const { rerender } = render(<PolvoCharacter animated={false} size={24} label="a" />);
    const svg = screen.getByRole("img", { name: "a" });
    expect(svg).toHaveAttribute("data-tier", "tiny");
    rerender(<PolvoCharacter animated={false} size={40} label="a" />);
    expect(svg).toHaveAttribute("data-tier", "small");
    expect(part(svg, "head")).toHaveAttribute(
      "d",
      polvoStillFrame(normalizePolvoSpec(), "small", "idle").head,
    );
    rerender(<PolvoCharacter animated={false} size={200} detail="tiny" label="a" />);
    expect(svg).toHaveAttribute("data-tier", "tiny");
    expect(svg).toHaveAttribute("width", "200");
  });

  it("draws an agent in the same grammar: its crayon, its accessory, an ink face", () => {
    const agent = generatePolvoAgent("team-001:engineering", {
      id: "engineering",
      title: "Engineering lead",
      acc: "cap",
      job: "Builds.",
    });
    render(<PolvoCharacter animated={false} spec={agent} size={48} />);
    const svg = screen.getByRole("img", { name: `${agent.name}, idle` });
    expect((part(svg, "head") as SVGElement).style.fill).toBe(`var(--polvo-char-${agent.color})`);
    expect((part(svg, "arms") as SVGElement).style.stroke).toBe(`var(--polvo-char-${agent.color})`);
    expect(part(svg, "accFill").getAttribute("d")).not.toBe("");
    expect((part(svg, "accFill") as SVGElement).style.fill).toBe("var(--polvo-char-fg)");
    expect((part(svg, "eye0") as SVGElement).style.stroke).toBe("var(--polvo-char-ink)");
  });

  it("is flat solid ink: no gradients, filters, opacity or raw colours", () => {
    const { container } = render(
      <>
        <PolvoCharacter animated={false} expression="failed" />
        <PolvoCharacter
          animated={false}
          expression="done"
          spec={{ color: "rose", accessory: "beret" }}
        />
        <PolvoIcon />
      </>,
    );
    expect(
      container.querySelector("linearGradient, radialGradient, filter, pattern, mask"),
    ).toBeNull();
    expect(container.innerHTML).not.toMatch(/opacity|#[0-9a-f]{3,8}\b|rgb\(/i);
  });

  it("reduces quiet mode to a head and two eyes", () => {
    render(<PolvoCharacter quiet expression="working" label="quiet" />);
    const svg = screen.getByRole("img", { name: "quiet" });
    expect(part(svg, "arms")).toHaveAttribute("d", "");
    expect(part(svg, "mouth")).toHaveAttribute("d", "");
    expect(part(svg, "glyphB")).toHaveAttribute("d", "");
    expect(part(svg, "eye0").getAttribute("d")).not.toBe("");
  });

  it("stands still where motion is switched off, and says a whole line at once", () => {
    const ref = createRef<PolvoCharacterHandle>();
    render(
      <PolvoMotion motion={false}>
        <PolvoCharacter ref={ref} expression="thinking" />
      </PolvoMotion>,
    );
    const svg = screen.getByRole("img", { name: "Polvo, thinking" });
    const still = polvoStillFrame(normalizePolvoSpec(), "full", "thinking");
    expect(part(svg, "arms")).toHaveAttribute("d", still.arms);
    expect(ref.current?.element).toBe(svg);

    const words: number[] = [];
    let ended = 0;
    ref.current!.say("Hi, I'm Polvo!", { onWord: (i) => words.push(i), onEnd: () => ended++ });
    expect(words).toEqual([0, 1, 2]);
    expect(ended).toBe(1);
    expect(part(svg, "arms")).toHaveAttribute("d", still.arms);
  });

  it("can be given a life of its own, and takes a tap without changing the state it names", () => {
    const ref = createRef<PolvoCharacterHandle>();
    const { unmount } = render(<PolvoCharacter ref={ref} alive expression="idle" />);
    const svg = screen.getByRole("img", { name: "Polvo, idle" });
    fireEvent.pointerMove(window, { clientX: 400, clientY: 20 });
    fireEvent.pointerDown(svg);
    ref.current!.hop();
    ref.current!.emote("happy", 1);
    /* play is not state: the name and the state attribute still say idle */
    expect(svg).toHaveAttribute("data-expression", "idle");
    expect(screen.getByRole("img", { name: "Polvo, idle" })).toBe(svg);
    unmount();
    fireEvent.pointerMove(window, { clientX: 10, clientY: 10 });
  });

  it("has no life of its own where motion is switched off", () => {
    render(
      <PolvoMotion motion={false}>
        <PolvoCharacter alive expression="idle" />
      </PolvoMotion>,
    );
    const svg = screen.getByRole("img", { name: "Polvo, idle" });
    const still = polvoStillFrame(normalizePolvoSpec(), "full", "idle");
    fireEvent.pointerMove(window, { clientX: 400, clientY: 20 });
    fireEvent.pointerDown(svg);
    expect(part(svg, "arms")).toHaveAttribute("d", still.arms);
    expect(part(svg, "eye0")).toHaveAttribute("d", still.eyes[0].d);
    expect(svg.querySelector('[data-part="root"]')).toHaveAttribute("transform", still.transform);
  });

  it("passes attributes through and cleans up when it leaves", () => {
    const { unmount, container } = render(
      <PolvoCharacter className="mine" data-testid="p" style={{ width: "100%" }} />,
    );
    const svg = screen.getByTestId("p");
    expect(svg).toHaveClass("polvo-character", "mine");
    expect(svg.style.width).toBe("100%");
    unmount();
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("PolvoIcon and PolvoWordmark", () => {
  it("draws the icon as Polvo, the lagoon octopus with ink eyes, on an ink tile", () => {
    const { container } = render(<PolvoIcon size={32} />);
    const icon = screen.getByRole("img", { name: "Polvo" });
    expect(icon).toHaveAttribute("width", "32");
    expect(container.querySelector("rect")!.style.fill).toBe("var(--polvo-char-ink)");
    const polvo = silhouetteSpecForSeed("polvo");
    expect(polvo).toMatchObject({ shape: "octopus", color: "lagoon" });
    expect(part(icon, "shape")).toHaveAttribute("d", silhouetteOutline("octopus", polvo.wobble));
    expect(part(icon, "shape")!.getAttribute("style")).toContain("var(--polvo-char-sil-lagoon)");
    expect(part(icon, "eye0")!.getAttribute("style")).toContain("var(--polvo-char-ink)");
    expect(part(icon, "mouth")).toHaveAttribute("d", "");
  });

  it("drops the tile when bare", () => {
    const { container } = render(<PolvoIcon size={16} bare label="" />);
    const icon = container.querySelector("svg")!;
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("rect")).toBeNull();
    expect(part(icon, "shape")).not.toBeNull();
  });

  it("draws the lowercase wordmark in the text colour", () => {
    render(<PolvoWordmark height={24} />);
    const mark = screen.getByRole("img", { name: "polvo" });
    expect(mark).toHaveAttribute("height", "24");
    expect(mark.querySelector("path")).toHaveAttribute("stroke", "currentColor");
  });
});
