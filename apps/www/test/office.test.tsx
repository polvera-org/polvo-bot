// The office under the water: its data, its layout and its picture, without a clock.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEMO_STEPS, OFFICE } from "../src/content";
import { OfficeScene } from "../src/office";
import {
  OFFICE_WIDE,
  agentSentence,
  folderSentence,
  kelpSentence,
  officeLayout,
  type Box,
} from "../src/office-model";
import { demoPlace, demoView, officeTiers, officeView, type OfficeView } from "../src/script";

const state = (view: OfficeView, who: string) => view.agents.find((a) => a.who === who)!.state;

describe("the office, as the job stands", () => {
  it("has one thing waiting on you at the approval, and Pixel at work", () => {
    const view = officeView(demoView("ask"));
    expect(view.asks.map((ask) => ask.who)).toEqual(["polvo"]);
    expect(state(view, "polvo")).toBe("needs");
    expect(state(view, "pixel")).toBe("working");
    expect(state(view, "scout")).toBe("done");
  });

  it("has nothing waiting once the job is done, or before it starts", () => {
    expect(officeView(demoView("result")).asks).toEqual([]);
    const rest = officeView(demoView("rest"));
    expect(rest.asks).toEqual([]);
    expect(rest.agents.every((agent) => agent.state === "idle")).toBe(true);
    expect(rest.lines.every((line) => !line.inUse && line.packet === "none")).toBe(true);
  });

  it("says who a working agent works for, at every step", () => {
    for (const step of DEMO_STEPS) {
      const view = officeView(demoView(step.id));
      for (const agent of view.agents) {
        if (agent.state === "working" && agent.who !== "polvo") {
          expect(agent.forWhom, `${agent.who} at ${step.id}`).not.toBeNull();
          expect(view.lines.find((l) => l.to === agent.who)!.inUse).toBe(true);
        }
      }
    }
  });

  it("has Pixel hand the words to Quill once Scout is back", () => {
    const view = officeView(demoView("scout"));
    const quill = view.agents.find((a) => a.who === "quill")!;
    expect(quill).toMatchObject({ state: "working", forWhom: "pixel" });
    expect(view.lines.find((l) => l.to === "quill")).toMatchObject({ inUse: true, packet: "down" });
    expect(view.lines.find((l) => l.to === "scout")).toMatchObject({ inUse: false, packet: "up" });
  });

  it("puts the lead on top, the agents it asks under it, and their helper under them", () => {
    const tiers = officeTiers(officeView(demoView("rest")).lines);
    expect(Object.fromEntries(tiers)).toEqual({ polvo: 1, scout: 2, pixel: 2, juno: 2, quill: 3 });
  });

  it("opens on the office, and comes back to it while the team works", () => {
    const open = DEMO_STEPS.filter((step) => demoPlace(step.id) === "overview").map((s) => s.id);
    expect(open).toEqual(["rest", "handoff", "scout"]);
  });

  it("says each thing in one sentence", () => {
    const view = officeView(demoView("ask"));
    const pixel = view.agents.find((a) => a.who === "pixel")!;
    expect(agentSentence(pixel, view)).toBe(
      "Pixel, pages. Working in studio-site for Polvo: Build a one-page price comparison. Polvo asks Pixel; Pixel can ask Quill.",
    );
    expect(
      agentSentence(
        view.agents.find((a) => a.who === "scout")!,
        view,
      ),
    ).toContain(OFFICE.words.scratch);
    expect(folderSentence("studio-site", view)).toBe(
      "Folder studio-site. Working here now: Pixel. Pixel, Quill and Polvo can use it.",
    );
    expect(kelpSentence("skills", view)).toBe(
      "Skills: Build a page, Research brief, Write in the house voice. Scout, Pixel and Quill can use them.",
    );
  });
});

const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

describe("the office layout", () => {
  it("is wide from 560px and compact under it", () => {
    expect(officeLayout(OFFICE_WIDE).wide).toBe(true);
    expect(officeLayout(OFFICE_WIDE - 1).wide).toBe(false);
  });

  it.each([274, 296, 430, 559, 560, 678])("keeps everything apart at %i px", (width) => {
    const l = officeLayout(width);
    const who = Object.keys(l.agents) as (keyof typeof l.agents)[];
    /* no octopus, with its words, on another */
    for (const a of who) {
      for (const b of who) {
        if (a < b) expect(overlap(l.agents[a].box, l.agents[b].box), `${a}/${b}`).toBe(false);
      }
      expect(l.agents[a].box.x).toBeGreaterThanOrEqual(0);
      expect(l.agents[a].box.x + l.agents[a].box.w).toBeLessThanOrEqual(l.width);
      /* everyone is in the water, above the seabed */
      expect(l.agents[a].box.y).toBeGreaterThan(l.waterline);
      expect(l.agents[a].box.y + l.agents[a].box.h).toBeLessThanOrEqual(l.seabed);
    }
    /* whoever has a folder sits inside its cave; the others are outside every cave */
    for (const member of OFFICE.members) {
      const box = l.agents[member.who].box;
      for (const folder of OFFICE.folders) {
        const cave = l.caves[folder.id];
        if (member.folder === folder.id) expect(inside(box, cave), member.who).toBe(true);
        else expect(overlap(box, cave), `${member.who}/${folder.id}`).toBe(false);
      }
    }
    expect(overlap(l.caves["studio-site"], l.caves["class-plans"])).toBe(false);
    /* depth is rank */
    expect(l.agents.polvo.cy).toBeLessThan(l.contours[0]!);
    for (const tier2 of ["scout", "pixel", "juno"] as const) {
      expect(l.agents[tier2].cy).toBeGreaterThan(l.contours[0]!);
      expect(l.agents[tier2].cy).toBeLessThan(l.contours[1]!);
    }
    expect(l.agents.quill.cy).toBeGreaterThan(l.contours[1]!);
    /* the stands stand apart, on the seabed */
    const roots = Object.values(l.kelp).map((k) => k.x);
    expect(roots[1]! - roots[0]!).toBeGreaterThan(30);
    expect(roots[2]! - roots[1]!).toBeGreaterThan(30);
  });
});

/** Every state once, though the story uses four. */
const EVERY: OfficeView = {
  ...officeView(demoView("ask")),
  agents: officeView(demoView("ask")).agents.map((agent) =>
    agent.who === "juno"
      ? { ...agent, state: "failed" as const }
      : agent.who === "quill"
        ? { ...agent, state: "paused" as const }
        : agent,
  ),
};

describe("the office picture", () => {
  it("shows every state in words, with the colour that has that job", () => {
    render(<OfficeScene view={EVERY} onOpen={() => {}} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    const pill = (who: string) =>
      scene.querySelector(`[data-agent="${who}"] .polvo-status`)?.getAttribute("data-tone");
    expect(pill("polvo")).toBe("needs");
    expect(pill("pixel")).toBe("working");
    expect(pill("scout")).toBe("done");
    expect(pill("juno")).toBe("failed");
    expect(pill("quill")).toBe("quiet");
    expect(within(scene).getByText(OFFICE.words.failed)).toBeInTheDocument();
    /* bubbles rise only from work in motion; the tether only from what waits on you */
    expect(scene.querySelectorAll(".office__bubbles")).toHaveLength(1);
    expect(scene.querySelectorAll(".office__tether")).toHaveLength(1);
    expect(scene.querySelectorAll(".office__line.is-used")).toHaveLength(1);
    /* the backdrop says nothing to a screen reader; the hierarchy is said in words */
    expect(scene.querySelector("svg.office__water")).toHaveAttribute("aria-hidden", "true");
    expect(within(scene).getByText(OFFICE.words.hierarchy)).toBeInTheDocument();
  });

  it("is one tab stop, walked with the arrow keys in reading order", () => {
    render(<OfficeScene view={EVERY} onOpen={() => {}} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    const items = [...scene.querySelectorAll<HTMLElement>("[data-item]")];
    expect(items.map((item) => item.dataset.item)).toEqual([
      "ask:polvo",
      "agent:polvo",
      "agent:scout",
      "agent:pixel",
      "agent:juno",
      "agent:quill",
      "cave:studio-site",
      "cave:class-plans",
      "kelp:memory",
      "kelp:skills",
      "kelp:connections",
    ]);
    expect(items.filter((item) => item.tabIndex === 0)).toHaveLength(1);
    act(() => items[0]!.focus());
    fireEvent.keyDown(items[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "End" });
    expect(document.activeElement).toBe(items.at(-1));
    fireEvent.keyDown(items.at(-1)!, { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
    /* the stop follows the focus */
    act(() => items[3]!.focus());
    expect(items.filter((item) => item.tabIndex === 0)).toEqual([items[3]]);
  });

  it("opens a chat from an octopus or from what waits, and pins a folder or a stand", () => {
    const onOpen = vi.fn();
    render(<OfficeScene view={EVERY} onOpen={onOpen} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    const readout = () => document.querySelector(".office__readout")!.textContent;
    expect(readout()).toBe(OFFICE.words.hierarchy);

    fireEvent.click(scene.querySelector('[data-item="agent:pixel"]')!);
    expect(onOpen).toHaveBeenLastCalledWith("pixel");
    fireEvent.click(scene.querySelector('[data-item="ask:polvo"]')!);
    expect(onOpen).toHaveBeenLastCalledWith("polvo");

    const stand = scene.querySelector<HTMLElement>('[data-item="kelp:skills"]')!;
    fireEvent.click(stand);
    expect(stand).toHaveAttribute("aria-pressed", "true");
    expect(readout()).toBe(kelpSentence("skills", EVERY));
    /* whoever cannot reach it steps back */
    expect(scene.querySelector('[data-agent="polvo"]')).toHaveClass("is-dim");
    expect(scene.querySelector('[data-agent="pixel"]')).not.toHaveClass("is-dim");
    fireEvent.keyDown(stand, { key: "Escape" });
    expect(stand).toHaveAttribute("aria-pressed", "false");
    expect(readout()).toBe(OFFICE.words.hierarchy);

    const tab = scene.querySelector<HTMLElement>('[data-item="cave:studio-site"]')!;
    fireEvent.click(tab);
    expect(readout()).toBe(folderSentence("studio-site", EVERY));
    expect(scene.querySelector(".office__cave.is-pinned")).not.toBeNull();
    fireEvent.click(tab);
    expect(scene.querySelector(".office__cave.is-pinned")).toBeNull();
  });
});
