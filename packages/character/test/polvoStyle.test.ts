// The `polvo` style behind the contract: its looks, its avatar, mount, and the style registry.
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_STYLE_ID,
  POLVO_PRESETS,
  collectPolvoNodes,
  getStyle,
  listStyles,
  loadedStyle,
  normalizePolvoSpec,
  polvoColor,
  polvoLookOf,
  polvoSpecForSeed,
  polvoSpecOfLook,
  polvoStillFrame,
  polvoStyle,
  polvoSvgMarkup,
  registerStyle,
  silhouetteStyle,
  styleIdFor,
  type CharacterHandle,
  type CharacterStyle,
  type Look,
} from "../src/index.js";

const SEEDS = [
  "",
  "polvo",
  "otto-lead",
  "scout-researcher",
  "quill-writer",
  "Planner",
  "Finance Bot",
  ...Array.from({ length: 120 }, (_, i) => `agent-${i}`),
];

describe("the polvo style's looks", () => {
  it("gives every seed the face AgentAvatar has always drawn for it", () => {
    for (const seed of SEEDS) {
      const look = polvoStyle.defaultLook(seed);
      const stored = JSON.parse(JSON.stringify(look)) as Look;
      const spec = polvoSpecOfLook(stored);
      const today = polvoSpecForSeed(seed);
      expect(spec, seed).toEqual(today);
      for (const tier of ["full", "small"] as const)
        expect(polvoStillFrame(spec, tier, "idle"), `${seed} ${tier}`).toEqual(
          polvoStillFrame(today, tier, "idle"),
        );
    }
  });

  it("keeps the bundled team's presets", () => {
    const spec = polvoSpecOfLook(polvoStyle.defaultLook("scout-researcher"));
    expect(spec).toMatchObject(POLVO_PRESETS.scout);
    expect(polvoSpecOfLook(polvoStyle.defaultLook("")).color).toBe("sky");
  });

  it("reads a stored look carefully: crayons only, numbers in range, the seed for the rest", () => {
    const base = polvoStyle.defaultLook("agent-3");
    const tampered: Look = {
      ...base,
      data: {
        ...base.data,
        color: "red; background: url(x)",
        head: "square",
        accessory: 7,
        gapK: 50,
        phase: "half",
      },
    };
    const spec = polvoSpecOfLook(tampered);
    const seeded = polvoSpecForSeed("agent-3");
    expect(spec.color).toBe(seeded.color);
    expect(spec.head).toBe(seeded.head);
    expect(spec.accessory).toBe(seeded.accessory);
    expect(spec.gapK).toBe(1.16);
    expect(spec.phase).toBe(seeded.phase);

    const chosen = polvoSpecOfLook({
      ...base,
      data: { ...base.data, color: "moss", accessory: "cap" },
    });
    expect(chosen).toMatchObject({ color: "moss", accessory: "cap", head: "blob" });
    expect(polvoSpecOfLook({ style: "polvo", version: 1, data: {} })).toEqual(polvoSpecForSeed(""));
  });

  it("draws a look stored with an old head as a blob, its other fields kept, the data untouched", () => {
    for (const head of ["polvo", "round", "tall", "wide", "bulb", "bell"]) {
      const base = polvoStyle.defaultLook("agent-3");
      const stored: Look = { ...base, data: { ...base.data, head, color: "moss" } };
      const before = JSON.stringify(stored);
      const spec = polvoSpecOfLook(stored);
      expect(spec, head).toMatchObject({ head: "blob", color: "moss" });
      expect(JSON.stringify(stored), head).toBe(before);
      expect(polvoStyle.avatar(stored, 48), head).toEqual(
        polvoStyle.avatar({ ...stored, data: { ...stored.data, head: "blob" } }, 48),
      );
    }
  });

  it("writes a look of a spec that reads back as the same spec", () => {
    const spec = polvoSpecForSeed("agent-9", { color: "leaf", accessory: "cap" });
    expect(polvoSpecOfLook(polvoLookOf(spec))).toMatchObject({ color: "leaf", accessory: "cap" });
  });
});

describe("the polvo style's avatar", () => {
  it("is the still frame, as markup with the same parts PolvoParts draws", () => {
    const look = polvoStyle.defaultLook("Planner");
    const source = polvoStyle.avatar(look, 40);
    expect(source.kind).toBe("svg");
    if (source.kind !== "svg") return;
    expect(source.width).toBe(40);
    const frame = polvoStillFrame(polvoSpecOfLook(look), "small", "idle");
    const doc = new DOMParser().parseFromString(source.markup, "image/svg+xml");
    const svg = doc.documentElement;
    expect(svg.getAttribute("data-tier")).toBe("small");
    expect(svg.getAttribute("width")).toBe("40");
    const d = (part: string) => svg.querySelector(`[data-part="${part}"]`)?.getAttribute("d");
    expect(d("head")).toBe(frame.head);
    expect(d("arms")).toBe(frame.arms);
    expect(d("eye0")).toBe(frame.eyes[0].d);
    expect(d("mouth")).toBe(frame.mouth!.d);
    expect(svg.querySelector('[data-part="head"]')?.getAttribute("style")).toBe(
      `fill:var(--polvo-char-${frame.color})`,
    );
  });

  it("draws every part PolvoParts draws, so mount can paint onto it: tone, blush, marks, brow", () => {
    const specs = SEEDS.map((seed) => polvoSpecForSeed(seed));
    const twoTone = specs.find((s) => s.tone !== "none" && s.color2 !== "");
    const marked = specs.find((s) => s.quirks.length > 0);
    expect(twoTone, "a two-tone seed").toBeDefined();
    expect(marked, "a seed with a quirk").toBeDefined();
    for (const spec of [normalizePolvoSpec(), twoTone!, marked!]) {
      const frame = polvoStillFrame(spec, "full", "idle");
      const doc = new DOMParser().parseFromString(polvoSvgMarkup(frame), "image/svg+xml");
      const svg = doc.documentElement as unknown as SVGSVGElement;
      expect(collectPolvoNodes(svg), spec.seed).not.toBeNull();
      const d = (part: string) => svg.querySelector(`[data-part="${part}"]`)?.getAttribute("d");
      expect(d("tone"), spec.seed).toBe(frame.tone);
      expect(d("blush"), spec.seed).toBe(frame.blush);
      expect(d("marks"), spec.seed).toBe(frame.marks.d);
      expect(d("brow"), spec.seed).toBe(frame.brow.d);
    }
    const tone = polvoStillFrame(twoTone!, "full", "idle");
    const markup = polvoSvgMarkup(tone);
    expect(markup).toContain(`fill:${polvoColor(tone.color2 || tone.color)}`);
  });

  it("holds no raw colour: every paint is a token, a mix of tokens, or none", () => {
    const token = String.raw`var\(--polvo-char-[a-z-]+\)`;
    const mix = String.raw`color-mix\(in oklab, ${token} \d+%, ${token}\)`;
    const allowed = new RegExp(`^(none|${token}|${mix})$`);
    const specs = [normalizePolvoSpec(), ...SEEDS.map((seed) => polvoSpecForSeed(seed))];
    for (const spec of specs) {
      const markup = polvoSvgMarkup(polvoStillFrame(spec, "full", "needs"));
      for (const [, paint] of markup.matchAll(/(?:fill|stroke):([^;"]+)/g))
        expect(paint, spec.seed).toMatch(allowed);
    }
  });
});

describe("mount", () => {
  let handle: CharacterHandle | null = null;
  afterEach(() => {
    handle?.dispose();
    handle = null;
    document.body.innerHTML = "";
  });

  const mounted = () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    handle = polvoStyle.mount(el, polvoStyle.defaultLook("Planner"));
    return { el, svg: el.querySelector("svg")!, handle };
  };

  it("draws the character into the element, without React", () => {
    const { svg } = mounted();
    expect(svg.getAttribute("viewBox")).toBe("0 0 100 100");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    /* it is live: the first frame already breathes, so compare the paint, not the still path */
    const head = svg.querySelector<SVGElement>('[data-part="head"]')!;
    expect(head.getAttribute("d")).toMatch(/^M[\d.-]+ [\d.-]+Q.*Z$/);
    expect(head.style.fill).toBe(`var(--polvo-char-${polvoSpecForSeed("Planner").color})`);
  });

  it("shows the state, and an emotion over it until it is cleared", () => {
    const { svg, handle: h } = mounted();
    h.setState("listening");
    expect(svg.getAttribute("data-expression")).toBe("listening");
    h.express("happy", 1);
    expect(svg.getAttribute("data-expression")).toBe("happy");
    h.setState("thinking");
    expect(svg.getAttribute("data-expression")).toBe("happy");
    h.express("happy", 0);
    expect(svg.getAttribute("data-expression")).toBe("thinking");
    h.setState("shouting" as never);
    expect(svg.getAttribute("data-expression")).toBe("thinking");
  });

  it("takes the drawing out on dispose", () => {
    const { el, handle: h } = mounted();
    h.dispose();
    expect(el.childNodes).toHaveLength(0);
  });
});

describe("the style registry", () => {
  it("has silhouette, the default, and polvo ready at once", async () => {
    expect(DEFAULT_STYLE_ID).toBe("silhouette");
    expect(listStyles()).toContainEqual({ id: "polvo", name: "Polvo" });
    expect(loadedStyle()).toBe(silhouetteStyle);
    expect(loadedStyle("polvo")).toBe(polvoStyle);
    expect(await getStyle()).toBe(silhouetteStyle);
    expect(await getStyle("no-such-style")).toBe(silhouetteStyle);
    expect(await getStyle("polvo")).toBe(polvoStyle);
  });

  it("draws an agent saved with no style, polvo, dither or an unknown style in silhouette", () => {
    for (const stored of [null, undefined, "", "polvo", "dither", "no-such-style"]) {
      expect(styleIdFor(stored), String(stored)).toBe("silhouette");
    }
    expect(styleIdFor("silhouette")).toBe("silhouette");
  });

  it("ships polvo and silhouette; an agent saved with the removed dither style draws as the default", async () => {
    expect(listStyles()[0]).toEqual({ id: "polvo", name: "Polvo" });
    expect(listStyles().filter((s) => !s.id.startsWith("fake-"))).toEqual([
      { id: "polvo", name: "Polvo" },
      { id: "silhouette", name: "Silhouette" },
    ]);
    expect(await getStyle("dither")).toBe(silhouetteStyle);
    expect(loadedStyle("dither")).toBeUndefined();
  });

  it("loads a lazy style once, on first use, and tries again after a failed load", async () => {
    const fake: CharacterStyle = { ...polvoStyle, id: "fake-lazy", name: "Fake" };
    let calls = 0;
    registerStyle({
      id: "fake-lazy",
      name: "Fake",
      load: () => {
        calls++;
        return calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(fake);
      },
    });
    expect(listStyles()).toContainEqual({ id: "fake-lazy", name: "Fake" });
    expect(loadedStyle("fake-lazy")).toBeUndefined();
    expect(calls).toBe(0);
    await expect(getStyle("fake-lazy")).rejects.toThrow("offline");
    expect(await getStyle("fake-lazy")).toBe(fake);
    expect(await getStyle("fake-lazy")).toBe(fake);
    expect(calls).toBe(2);
    expect(loadedStyle("fake-lazy")).toBe(fake);
  });

  it("refuses a loader that returns another style", async () => {
    registerStyle({ id: "fake-wrong", name: "Wrong", load: () => Promise.resolve(polvoStyle) });
    await expect(getStyle("fake-wrong")).rejects.toThrow('returned the style "polvo"');
  });
});
