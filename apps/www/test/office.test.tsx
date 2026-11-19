// The office on the reef: its data, its layout and its picture.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEMO_STEPS, OFFICE } from "../src/content";
import { OfficeScene } from "../src/office";
import {
  OFFICE_FOOT,
  OFFICE_WIDE,
  TAB_MAX,
  agentSentence,
  askSentence,
  fitLabel,
  folderSentence,
  kelpSentence,
  officeCount,
  officeLayout,
  officeTabs,
  onTile,
  stepSpot,
  tileOf,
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

  it("gives a working agent the steps of its run, and nobody else any", () => {
    for (const step of DEMO_STEPS) {
      for (const agent of officeView(demoView(step.id)).agents) {
        if (agent.state === "working") {
          expect(agent.steps, `${agent.who} at ${step.id}`).toBe(OFFICE.steps[agent.who]);
          expect(agent.steps.length).toBeGreaterThan(0);
        } else expect(agent.steps, `${agent.who} at ${step.id}`).toEqual([]);
      }
    }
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

describe("the office layout", () => {
  it("is wide from 560px and compact under it", () => {
    expect(officeLayout(OFFICE_WIDE).wide).toBe(true);
    expect(officeLayout(OFFICE_WIDE - 1).wide).toBe(false);
  });

  it.each([274, 296, 430, 559, 560, 678])("keeps everything apart at %i px", (width) => {
    const l = officeLayout(width);
    const who = Object.keys(l.agents) as (keyof typeof l.agents)[];
    for (const a of who) {
      /* no octopus on another, all of them in the picture and under the water */
      for (const b of who) {
        if (a < b) expect(overlap(l.agents[a].box, l.agents[b].box), `${a}/${b}`).toBe(false);
      }
      expect(l.agents[a].box.x).toBeGreaterThanOrEqual(0);
      expect(l.agents[a].box.x + l.agents[a].box.w).toBeLessThanOrEqual(l.width);
      expect(l.agents[a].box.y).toBeGreaterThan(l.waterline);
      expect(l.agents[a].y).toBeLessThan(l.height);
      /* each stands on its own rock, and on no other */
      for (const [id, tile] of Object.entries(l.tiles)) {
        expect(onTile(tile, l.agents[a].x, l.agents[a].y), `${a} on ${id}`).toBe(id === tileOf(a));
      }
      /* its buoy surfaces inside the picture */
      expect(l.buoys[a]).toBeGreaterThan(0);
      expect(l.buoys[a]).toBeLessThan(l.width);
    }
    /* whoever has a folder stands in its room; Quill on the step cut into Pixel's */
    expect(tileOf("pixel")).toBe("studio-site");
    expect(tileOf("juno")).toBe("class-plans");
    expect(tileOf("quill")).toBe("nook");
    /* height is rank: the lead highest, the agents it asks under it, their helper lowest */
    for (const tier2 of ["scout", "pixel", "juno"] as const) {
      expect(l.agents.polvo.y).toBeLessThan(l.agents[tier2].box.y);
      expect(l.agents[tier2].y).toBeLessThan(l.agents.quill.y);
    }
    expect(l.tiles.nook.c[1]).toBeGreaterThan(l.tiles["studio-site"].c[1] + l.tiles.nook.r[1]);
    /* you are on the water, above the lead */
    expect(l.you.cy).toBeLessThan(l.waterline);
    expect(l.height).toBeLessThanOrEqual(width < OFFICE_WIDE ? 760 : 520);
  });

  /* The picture once flickered: sized by width alone it could be a little taller than its pane,
     so a scrollbar came, took width, the picture shrank and fitted, the scrollbar left, and round
     again. These hold the two things that make that impossible. */
  it("fits the wide picture and its readout in the pane, whatever the pane", () => {
    for (let width = OFFICE_WIDE; width <= 1000; width += 7) {
      for (const height of [300, 480, 506, 535, 536, 537, 600, 900]) {
        const l = officeLayout(width, { width, height });
        expect(l.wide).toBe(true);
        expect(l.height + OFFICE_FOOT.wide, `${width}x${height}`).toBeLessThanOrEqual(height);
        /* and it is still the whole picture: everyone in it, under the water */
        for (const spot of Object.values(l.agents)) {
          expect(spot.box.x).toBeGreaterThanOrEqual(0);
          expect(spot.box.x + spot.box.w).toBeLessThanOrEqual(l.width);
          expect(spot.y).toBeLessThan(l.height);
        }
      }
    }
    /* with room to spare it is sized by the width, as before */
    expect(officeLayout(678, { width: 678, height: 900 }).height).toBe(officeLayout(678).height);
  });

  it("picks wide or compact by the pane, not by the width a scrollbar leaves", () => {
    for (const bar of [0, 8, 11, 15, 17]) {
      for (let pane = OFFICE_WIDE - 30; pane <= OFFICE_WIDE + 30; pane += 1) {
        const l = officeLayout(pane - bar, { width: pane, height: 506 });
        expect(l.wide, `${pane} less ${bar}`).toBe(pane >= OFFICE_WIDE);
      }
    }
  });

  it("keeps every agent's step off the folders' tabs and inside the picture, at any width", () => {
    const panes = [506, 536];
    for (let width = 260; width <= 1000; width += 3) {
      for (const height of panes) {
        const l = officeLayout(width, { width, height });
        const tabs = Object.values(officeTabs(l));
        for (const who of Object.keys(l.agents) as (keyof typeof l.agents)[]) {
          const spot = stepSpot(who, l);
          const at = `${who} at ${width}x${height}`;
          /* pixel by pixel across the line: the tab there is a band over its wall's top */
          for (const tab of tabs) {
            for (let x = Math.ceil(spot.box.x); x <= spot.box.x + spot.box.w; x += 1) {
              if (x < tab.box.x || x > tab.box.x + tab.box.w) continue;
              const wall = tab.y0 + tab.slope * (x - tab.box.x);
              const off = spot.box.y >= wall || spot.box.y + spot.box.h <= wall - tab.tab;
              expect(off, `${at}, x ${x}`).toBe(true);
            }
          }
          expect(spot.box.x, at).toBeGreaterThanOrEqual(0);
          expect(spot.box.x + spot.box.w, at).toBeLessThanOrEqual(l.width);
          expect(spot.box.y, at).toBeGreaterThanOrEqual(0);
          /* still wide enough to read */
          expect(spot.max, at).toBeGreaterThanOrEqual(84);
          /* and, in the wide picture, hung right over its own agent */
          if (l.wide) {
            expect(spot.box.x, at).toBeLessThanOrEqual(l.agents[who].x);
            expect(spot.box.x + spot.box.w, at).toBeGreaterThanOrEqual(l.agents[who].x);
            expect(spot.bottom, at).toBeLessThanOrEqual(l.agents[who].box.y + l.agents[who].size);
          }
        }
      }
    }
  });

  it("counts in the header exactly the octopuses the picture draws, the lead among them", () => {
    for (const { id } of DEMO_STEPS) {
      const view = officeView(demoView(id));
      const { container, unmount } = render(<OfficeScene view={view} onOpen={() => {}} />);
      const count = officeCount(view);
      expect(count.of, id).toBe(container.querySelectorAll("[data-agent]").length);
      expect(count.working, id).toBe(
        container.querySelectorAll('[data-agent][data-state="working"]').length,
      );
      unmount();
    }
    const busy = officeCount(officeView(demoView("scout")));
    expect(busy).toEqual({ working: 3, of: 5 });
  });

  it("cuts a folder's name to fit its tab, and only when it must", () => {
    expect(fitLabel("api", 12, 100)).toMatchObject({ text: "api" });
    const long = fitLabel("quarterly-investor-update-2026", 12, 100);
    expect(long.text.endsWith("…")).toBe(true);
    expect(long.text.length).toBeLessThan(30);
    expect(long.width).toBeLessThanOrEqual(100);
    /* the two folders of the story fit their own tabs whole, at the hero's size and on a phone */
    for (const width of [274, 430, 678]) {
      const l = officeLayout(width);
      const size = Math.max(7.5, 11 * l.unit + 1);
      for (const folder of OFFICE.folders) {
        const room =
          TAB_MAX * l.tiles[folder.id].r[0] - 2 * (4 * l.unit + 2) - 2 * (3 * l.unit + 2);
        if (width >= OFFICE_WIDE) expect(fitLabel(folder.name, size, room).text).toBe(folder.name);
        expect(fitLabel(folder.name, size, room).width).toBeLessThanOrEqual(room);
      }
    }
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
  it("clips the wide picture, and scrolls only the compact one in a kept gutter", () => {
    render(<OfficeScene view={officeView(demoView("scout"))} onOpen={() => {}} />);
    /* wide: a window with no scrollbar to gain or lose */
    const view = screen.getByTestId("office-view");
    expect(view).not.toHaveClass("polvo-scroll");
    expect(view).toContainElement(screen.getByRole("group", { name: OFFICE.label }));
    expect(view).not.toContainElement(
      screen.getByText(OFFICE.words.hierarchy, { selector: ".office__readout" }),
    );

    const rule = (selector: string) => {
      /* vitest runs from the package's own folder */
      const css = readFileSync(resolve(process.cwd(), "src/www.css"), "utf8");
      const at = css.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThan(-1);
      return css.slice(at, css.indexOf("}", at));
    };
    expect(rule(".office__view")).toContain("overflow: clip");
    expect(rule(".office__scene")).toContain("overflow: clip");
    expect(rule(".office--compact .office__view")).toContain("scrollbar-gutter: stable");
    expect(rule(".demo__body--fit")).toContain("overflow: hidden");
  });

  it("shows every state with the engine's own face, and the loud ones with a flat mark", () => {
    render(<OfficeScene view={EVERY} onOpen={() => {}} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    const face = (who: string) =>
      scene
        .querySelector(`[data-agent="${who}"] .polvo-character`)
        ?.getAttribute("data-expression");
    expect(face("polvo")).toBe("needs");
    expect(face("pixel")).toBe("working");
    expect(face("scout")).toBe("done");
    expect(face("juno")).toBe("failed");
    expect(face("quill")).toBe("sleeping");
    /* a pad, a ring and a flag under what waits on you and under what failed; nothing else */
    expect(
      [...scene.querySelectorAll("[data-mark]")].map((m) => m.getAttribute("data-mark")),
    ).toEqual(["needs", "failed"]);
    /* what waits surfaces as a buoy, tied to whoever asks by one line */
    expect(scene.querySelectorAll(".office__buoy")).toHaveLength(1);
    expect(scene.querySelectorAll(".office__tether")).toHaveLength(1);
    expect(within(scene).getByText(EVERY.asks[0]!.action)).toBeInTheDocument();
    /* a desk screen takes the state's colour */
    expect(scene.querySelector('[data-screen="working"]')).not.toBeNull();
    /* no kelp, no seabed */
    expect(scene.querySelector('[class*="kelp"], [class*="bed"]')).toBeNull();
    /* the drawing says nothing to a screen reader; the hierarchy is said in words */
    for (const svg of scene.querySelectorAll("svg.office__art-layer")) {
      expect(svg).toHaveAttribute("aria-hidden", "true");
    }
    expect(within(scene).getByText(OFFICE.words.hierarchy)).toBeInTheDocument();
  });

  it("prints each folder's name on its tab", () => {
    render(<OfficeScene view={EVERY} onOpen={() => {}} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    expect(
      [...scene.querySelectorAll(".office__tab-name")].map((t) => t.textContent).sort(),
    ).toEqual(OFFICE.folders.map((f) => f.name).sort());
  });

  it("tails a working agent's run: one step, the next after a while, four when you are on it", () => {
    vi.useFakeTimers();
    try {
      const view = officeView(demoView("handoff"));
      render(<OfficeScene view={view} onOpen={() => {}} />);
      const scene = screen.getByRole("group", { name: OFFICE.label });
      const lines = (who: string) =>
        [...scene.querySelectorAll(`[data-agent="${who}"] .office__step > span`)].map(
          (line) => line.textContent,
        );
      /* only who works wears a step, and the ticking line is not announced */
      expect(scene.querySelectorAll(".office__step")).toHaveLength(3);
      expect(scene.querySelector('[data-agent="juno"] .office__step')).toBeNull();
      expect(scene.querySelector(".office__step")).toHaveAttribute("aria-live", "off");
      expect(lines("scout")).toEqual([OFFICE.steps.scout[0]]);
      act(() => void vi.advanceTimersByTime(2400));
      expect(lines("scout")).toEqual([OFFICE.steps.scout[1]]);
      act(() => void vi.advanceTimersByTime(2400 * 3));
      expect(lines("scout")).toEqual([OFFICE.steps.scout[4]]);
      /* on it: the last four, newest last; and its name carries the last one */
      const scout = scene.querySelector<HTMLElement>('[data-agent="scout"]')!;
      act(() => scout.focus());
      expect(lines("scout")).toEqual(OFFICE.steps.scout.slice(1, 5));
      expect(scout.getAttribute("aria-label")).toContain(
        `${OFFICE.lastStep} ${OFFICE.steps.scout[4]}.`,
      );
      /* the run holds on its last step */
      act(() => void vi.advanceTimersByTime(2400 * 4));
      expect(lines("scout").at(-1)).toBe(OFFICE.steps.scout[4]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds still when it is off screen", () => {
    vi.useFakeTimers();
    try {
      render(<OfficeScene view={officeView(demoView("handoff"))} paused onOpen={() => {}} />);
      const scene = screen.getByRole("group", { name: OFFICE.label });
      act(() => void vi.advanceTimersByTime(10_000));
      expect(scene.querySelector('[data-agent="scout"] .office__step')!.textContent).toBe(
        OFFICE.steps.scout[0],
      );
      expect(screen.getByTestId("demo-office")).toHaveAttribute("data-paused");
    } finally {
      vi.useRealTimers();
    }
  });

  it("wears only the lead's step in the compact picture, until you are on another", () => {
    const narrow = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 300,
      height: 0,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 300,
      bottom: 0,
    } as DOMRect);
    try {
      const view = officeView(demoView("handoff"));
      render(<OfficeScene view={view} onOpen={() => {}} />);
      const scene = screen.getByRole("group", { name: OFFICE.label });
      expect(screen.getByTestId("demo-office")).toHaveClass("office--compact");
      expect(
        [...scene.querySelectorAll(".office__step")].map((s) => s.parentElement!.dataset.agent),
      ).toEqual(["polvo"]);
      const pixel = scene.querySelector<HTMLElement>('[data-agent="pixel"]')!;
      act(() => pixel.focus());
      expect(pixel.querySelector(".office__step")).not.toBeNull();
    } finally {
      narrow.mockRestore();
    }
  });

  it("is one tab stop, walked with the arrow keys in reading order", () => {
    render(<OfficeScene view={EVERY} onOpen={() => {}} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    const order = [
      "ask:polvo",
      "agent:polvo",
      "agent:scout",
      "agent:pixel",
      "agent:juno",
      "agent:quill",
      "cave:studio-site",
      "cave:class-plans",
    ];
    const all = [...scene.querySelectorAll<HTMLElement>("[data-item]")];
    expect(all.map((item) => item.dataset.item).sort()).toEqual([...order].sort());
    const item = (key: string) => scene.querySelector<HTMLElement>(`[data-item="${key}"]`)!;
    expect(all.filter((el) => el.tabIndex === 0)).toEqual([item("ask:polvo")]);
    act(() => item(order[0]!).focus());
    for (let i = 1; i < order.length; i++) {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
      expect((document.activeElement as HTMLElement).dataset.item).toBe(order[i]);
    }
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(item("ask:polvo"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(item("cave:class-plans"));
    /* the stop follows the focus */
    act(() => item("agent:pixel").focus());
    expect(all.filter((el) => el.tabIndex === 0)).toEqual([item("agent:pixel")]);
  });

  it("opens a chat from an octopus or from a buoy, and pins a room", () => {
    const onOpen = vi.fn();
    render(<OfficeScene view={EVERY} onOpen={onOpen} />);
    const scene = screen.getByRole("group", { name: OFFICE.label });
    const readout = () => document.querySelector(".office__readout")!.textContent;
    expect(readout()).toBe(OFFICE.words.hierarchy);

    fireEvent.click(scene.querySelector('[data-item="agent:pixel"]')!);
    expect(onOpen).toHaveBeenLastCalledWith("pixel");
    const buoy = scene.querySelector<HTMLElement>('[data-item="ask:polvo"]')!;
    expect(buoy).toHaveAttribute("aria-label", askSentence(EVERY.asks[0]!, EVERY));
    fireEvent.click(buoy);
    expect(onOpen).toHaveBeenLastCalledWith("polvo");

    const room = scene.querySelector<HTMLElement>('[data-item="cave:studio-site"]')!;
    fireEvent.click(room);
    expect(room).toHaveAttribute("aria-pressed", "true");
    expect(readout()).toBe(folderSentence("studio-site", EVERY));
    expect(scene.querySelector(".office__room.is-pinned")).not.toBeNull();
    /* whoever does not work in it steps back */
    expect(scene.querySelector('[data-agent="juno"]')).toHaveClass("is-dim");
    expect(scene.querySelector('[data-agent="pixel"]')).not.toHaveClass("is-dim");
    fireEvent.keyDown(room, { key: "Escape" });
    expect(room).toHaveAttribute("aria-pressed", "false");
    expect(readout()).toBe(OFFICE.words.hierarchy);
    fireEvent.click(room);
    fireEvent.click(room);
    expect(scene.querySelector(".office__room.is-pinned")).toBeNull();
  });
});
