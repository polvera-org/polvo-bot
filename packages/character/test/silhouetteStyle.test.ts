// The `silhouette` style: seed to look, stored looks read back, the still picture, and the live
// character's depth (the eyes on a nearer layer, kept inside the face-safe zone).
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SILHOUETTE_COLORS,
  SILHOUETTE_DEPTH_FROM,
  SILHOUETTE_PRESETS,
  SILHOUETTE_SHAPES,
  SILHOUETTE_SHAPE_TABLE,
  createSilhouetteMover,
  normalizeSeed,
  getStyle,
  loadedStyle,
  silhouetteEyeSize,
  silhouetteLookOf,
  silhouetteSpecForSeed,
  silhouetteSpecOfLook,
  silhouetteStyle,
  silhouetteSvgMarkup,
  type Look,
  type SilhouetteInput,
} from "../src/index.js";

const SEEDS = [
  "",
  "otto-lead",
  "Planner",
  "Finance Bot",
  ...Array.from({ length: 400 }, (_, i) => `agent-${i}`),
];

/** The bundled team, by the avatar seed each is saved with. */
const ROSTER = {
  Ori: "otto-lead",
  Mila: "scout-researcher",
  Vero: "wren-reviewer",
  Pixel: "pixel-page-maker",
  Pena: "quill-writer",
  Iza: "juno-planner",
  Ayan: "bram-builder",
} as const;

describe("the silhouette style's looks", () => {
  it("gives the same seed the same look, and it survives JSON", () => {
    for (const seed of SEEDS) {
      const look = silhouetteStyle.defaultLook(seed);
      expect(silhouetteStyle.defaultLook(seed)).toEqual(look);
      const stored = JSON.parse(JSON.stringify(look)) as Look;
      expect(stored).toEqual(look);
      expect(silhouetteSpecOfLook(stored)).toEqual(silhouetteSpecForSeed(seed));
    }
  });

  it("pins the seed to the look: a changed generator would redraw every agent", () => {
    expect(silhouetteSpecForSeed("agent-7")).toEqual({
      seed: "agent-7",
      shape: "mug",
      color: "rose",
      tilt: 0.9,
      wobble: 0.938,
      eyes: 1.01,
    });
    expect(silhouetteSpecForSeed("Finance Bot")).toEqual({
      seed: "finance-bot",
      shape: "cactus",
      color: "mauve",
      tilt: 0.3,
      wobble: 0.212,
      eyes: 0.95,
    });
  });

  it("keeps the rose brain upright with its eyes at the front of the profile", () => {
    const brain = silhouetteSpecForSeed("Brain");
    expect(brain).toMatchObject({ shape: "brain", color: "rose", tilt: 0 });
    expect(SILHOUETTE_SHAPE_TABLE[brain.shape].face).toEqual({
      x: 33,
      y: 45,
      gap: 9,
      k: 1,
      safe: [6, 4],
    });
  });

  it("uses every non-exclusive shape and every colour across hashed seeds", () => {
    /* hashed seeds only: "" and otto-lead are Polvo's octopus by preset */
    const specs = SEEDS.filter((s) => s !== "" && s !== "otto-lead").map((s) =>
      silhouetteSpecForSeed(s),
    );
    expect(new Set(specs.map((s) => s.shape))).toEqual(
      new Set(SILHOUETTE_SHAPES.filter((shape) => shape !== "octopus" && shape !== "brain")),
    );
    expect(new Set(specs.map((s) => s.color))).toEqual(new Set(SILHOUETTE_COLORS));
    for (const s of specs) {
      expect(Math.abs(s.tilt)).toBeLessThanOrEqual(4);
      expect(s.wobble).toBeGreaterThanOrEqual(0);
      expect(s.wobble).toBeLessThanOrEqual(1);
    }
  });

  it("draws the bundled team as seven different shapes in seven different colours", () => {
    const specs = Object.values(ROSTER).map((seed) => silhouetteSpecForSeed(seed));
    expect(new Set(specs.map((s) => s.shape)).size).toBe(7);
    expect(new Set(specs.map((s) => s.color)).size).toBe(7);
    for (const [seed, preset] of Object.entries(SILHOUETTE_PRESETS)) {
      expect(silhouetteSpecForSeed(seed)).toMatchObject(preset);
    }
    /* each team member is the same drawing by its name and by the seed older builds saved */
    for (const [name, seed] of Object.entries(ROSTER)) {
      const { shape, color } = silhouetteSpecForSeed(seed);
      expect(silhouetteSpecForSeed(name), name).toMatchObject({ shape, color });
    }
  });

  it("draws the seed polvo, and an empty one, as the brand: the lagoon octopus", () => {
    for (const seed of ["polvo", "Polvo", " POLVO ", "", "   "]) {
      expect(silhouetteSpecForSeed(seed), JSON.stringify(seed)).toMatchObject({
        seed: "polvo",
        shape: "octopus",
        color: "lagoon",
        tilt: 0,
      });
    }
    /* the octopus means Polvo's main bot: of the team only Ori, the main agent, wears it */
    expect(silhouetteSpecForSeed("otto-lead")).toMatchObject({ shape: "octopus", color: "lagoon" });
    for (const seed of Object.values(ROSTER).filter((s) => s !== "otto-lead"))
      expect(silhouetteSpecForSeed(seed).shape).not.toBe("octopus");
  });

  it("normalises a seed, so one agent is one drawing however its seed is typed", () => {
    expect(normalizeSeed("Mila")).toBe("mila");
    expect(normalizeSeed("  Finance Bot! ")).toBe("finance-bot");
    expect(normalizeSeed("João  Café")).toBe("joao-cafe");
    expect(normalizeSeed("--x__y--")).toBe("x-y");
    /* other scripts stay (their marks drop with the accents) */
    expect(normalizeSeed("東京 ラボ")).toMatch(/^東京-ラ.$/);
    expect(normalizeSeed("!!!")).toBe("");
    expect(normalizeSeed("a".repeat(80))).toHaveLength(64);
    // capped by whole characters: an astral character is kept whole or left out, never split
    expect(normalizeSeed("a".repeat(63) + "\u{20000}")).toBe("a".repeat(63) + "\u{20000}");
    expect(normalizeSeed("a".repeat(64) + "\u{20000}")).toBe("a".repeat(64));
    expect(silhouetteSpecForSeed("Finance Bot")).toEqual(silhouetteSpecForSeed("finance-bot"));
    expect(silhouetteSpecForSeed("MILA")).toEqual(silhouetteSpecForSeed("mila"));
  });

  it("reads a stored look field by field: unknown shapes and colours and wild numbers come from the seed", () => {
    const seed = "agent-3";
    const own = silhouetteSpecForSeed(seed);
    const look: Look = {
      style: "silhouette",
      version: 1,
      data: { seed, shape: "dragon", color: "#ff0000", tilt: 90, wobble: "x", eyes: Number.NaN },
    };
    const read = silhouetteSpecOfLook(look);
    expect(read.shape).toBe(own.shape);
    expect(read.color).toBe(own.color);
    expect(read.tilt).toBe(4);
    expect(read.wobble).toBe(own.wobble);
    expect(read.eyes).toBe(own.eyes);
    const chosen = silhouetteSpecOfLook(silhouetteLookOf({ ...own, shape: "mug", color: "oat" }));
    expect(chosen).toMatchObject({ shape: "mug", color: "oat" });
  });
});

describe("the silhouette style's picture", () => {
  it("draws every shape in every colour as a token-coloured svg with an ink face", () => {
    for (const shape of SILHOUETTE_SHAPES) {
      for (const color of SILHOUETTE_COLORS) {
        const spec = { ...silhouetteSpecForSeed("x"), shape, color };
        const markup = silhouetteSvgMarkup(spec, 48, undefined, { size: 48 });
        expect(markup).not.toMatch(/NaN|Infinity|undefined|#[0-9a-f]{3,8}\b/i);
        expect(markup).toContain(`fill:var(--polvo-char-sil-${color})`);
        expect(markup).toContain("stroke:var(--polvo-char-ink)");
        const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
        expect(doc.querySelector("parsererror")).toBeNull();
      }
    }
  });

  it("gives small pictures chunkier eyes, so a 24 px avatar keeps its face", () => {
    const small = silhouetteEyeSize(24);
    const large = silhouetteEyeSize(256);
    expect(small.w).toBeGreaterThan(large.w);
    expect(small.w * 24).toBeGreaterThanOrEqual(200); /* about 2 px wide */
  });

  it("draws a state or a feeling into the still picture", () => {
    const look = silhouetteStyle.defaultLook("states");
    const rest = silhouetteStyle.avatar(look, 64);
    const eye = (a: ReturnType<typeof silhouetteStyle.avatar>) =>
      a.kind === "svg" ? /data-part="eye0" d="([^"]*)"/.exec(a.markup)![1] : "";
    const mouth = (a: ReturnType<typeof silhouetteStyle.avatar>) =>
      a.kind === "svg" ? /data-part="mouth" d="([^"]*)"/.exec(a.markup)![1] : "";
    expect(silhouetteStyle.avatar(look, 64, { state: "idle" })).toEqual(rest);
    expect(eye(silhouetteStyle.avatar(look, 64, { emotion: "happy" }))).not.toBe(eye(rest));
    expect(eye(silhouetteStyle.avatar(look, 64, { emotion: "sleeping" }))).not.toBe(eye(rest));
    expect(mouth(rest)).toBe("");
    expect(mouth(silhouetteStyle.avatar(look, 64, { state: "talking" }))).not.toBe("");
  });

  it("draws the avatar of the seed's look", () => {
    const a = silhouetteStyle.avatar(silhouetteStyle.defaultLook("Pixel"), 40);
    expect(a).toMatchObject({ kind: "svg", width: 40, height: 40 });
    expect(a.kind === "svg" && a.markup).toContain(
      `data-shape="${silhouetteSpecForSeed("Pixel").shape}"`,
    );
  });

  it("is registered and ready at once", async () => {
    expect(loadedStyle("silhouette")).toBe(silhouetteStyle);
    expect(await getStyle("silhouette")).toBe(silhouetteStyle);
  });
});

describe("the silhouette style's depth", () => {
  const input = (over: Partial<SilhouetteInput> = {}): SilhouetteInput => ({
    state: "idle",
    emotion: null,
    emotionAge: 0,
    level: 0,
    pointer: null,
    depth: true,
    still: false,
    ...over,
  });
  /** Run a mover for `seconds` with this input and return the last frame. */
  const settle = (
    shape: (typeof SILHOUETTE_SHAPES)[number],
    over: Partial<SilhouetteInput>,
    seconds = 2,
  ) => {
    const mover = createSilhouetteMover({ ...silhouetteSpecForSeed("depth"), shape }, 256);
    let last = mover.step(1 / 60, input(over));
    for (let t = 0; t < seconds; t += 1 / 60) last = mover.step(1 / 60, input(over));
    return last;
  };

  it("moves the eyes toward a close pointer and the body away from it", () => {
    const face = SILHOUETTE_SHAPE_TABLE.egg.face;
    const near = settle("egg", { pointer: [face.x + 60, face.y] });
    expect(near.gaze![0]).toBeGreaterThan(2);
    expect(near.body!.dx).toBeLessThan(-1);
    expect(near.faceScale!).toBeGreaterThan(1.03);
    const far = settle("egg", { pointer: [face.x + 900, face.y] });
    expect(far.body!.dx).toBeCloseTo(0, 1);
    expect(far.faceScale!).toBeCloseTo(1, 2);
    expect(far.gaze![0]).toBeGreaterThan(0); /* far away it only looks */
  });

  it("keeps the eyes inside every shape's face-safe zone, wherever the pointer is", () => {
    for (const shape of SILHOUETTE_SHAPES) {
      const [sx, sy] = SILHOUETTE_SHAPE_TABLE[shape].face.safe;
      for (const pointer of [
        [50, 50],
        [100, 0],
        [-200, 300],
        [50, -50],
        [130, 58],
      ] as const) {
        const f = settle(shape, { pointer }, 1.5);
        const rel = [f.gaze![0] - f.body!.dx, f.gaze![1] - f.body!.dy];
        expect(
          Math.hypot(rel[0]! / sx, rel[1]! / sy),
          `${shape} at ${pointer.join(",")}`,
        ).toBeLessThanOrEqual(1.001);
      }
    }
  });

  it("returns to rest when the pointer leaves", () => {
    const mover = createSilhouetteMover(silhouetteSpecForSeed("rest"), 256);
    for (let i = 0; i < 90; i++) mover.step(1 / 60, input({ pointer: [80, 40] }));
    let f = mover.step(1 / 60, input());
    for (let i = 0; i < 180; i++) f = mover.step(1 / 60, input({ state: "listening" }));
    expect(Math.abs(f.body!.dx) + Math.abs(f.body!.dy)).toBeLessThan(0.05);
    expect(f.faceScale!).toBeCloseTo(1, 2);
  });

  it("has no depth when it is not allowed (small or reduce motion)", () => {
    const f = settle("egg", { pointer: [60, 60], depth: false, state: "listening" });
    expect(Math.abs(f.body!.dx) + Math.abs(f.body!.dy) + Math.abs(f.body!.skew)).toBe(0);
    expect(Math.abs(f.gaze![0]) + Math.abs(f.gaze![1])).toBe(0);
    expect(f.faceScale).toBe(1);
  });
});

describe("the silhouette style live", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "matchMedia");
  });

  /** Animation frames run by hand. */
  const stubFrames = () => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (n: number) => frames.delete(n));
    let now = 1000;
    return {
      count: () => frames.size,
      step(n: number) {
        for (let i = 0; i < n; i++) {
          now += 16;
          const due = [...frames.values()];
          frames.clear();
          for (const cb of due) cb(now);
        }
      },
    };
  };

  it("ignores the pointer below the depth size", () => {
    const frames = stubFrames();
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { value: SILHOUETTE_DEPTH_FROM - 8 });
    Object.defineProperty(el, "clientHeight", { value: SILHOUETTE_DEPTH_FROM - 8 });
    document.body.appendChild(el);
    const handle = silhouetteStyle.mount(el, silhouetteStyle.defaultLook("small"));
    handle.setState("listening"); /* no glances of its own */
    frames.step(30);
    const face = () => el.querySelector('[data-part="face"]')!.getAttribute("transform");
    const before = face();
    handle.attend!([400, 50]);
    frames.step(60);
    expect(face()).toBe(before);
    handle.dispose();
    el.remove();
  });

  it("draws nothing while off screen or in a hidden tab, and starts again when seen", () => {
    const frames = stubFrames();
    let report: ((changes: { isIntersecting: boolean }[]) => void) | null = null;
    const watched: Element[] = [];
    let disconnected = false;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (changes: { isIntersecting: boolean }[]) => void) {
          report = cb;
        }
        observe(el: Element) {
          watched.push(el);
        }
        disconnect() {
          disconnected = true;
        }
      },
    );
    const el = document.createElement("div");
    document.body.appendChild(el);
    const handle = silhouetteStyle.mount(el, silhouetteStyle.defaultLook("away"));
    expect(watched).toEqual([el]);
    report!([{ isIntersecting: false }]);
    frames.step(3);
    handle.setState("thinking");
    handle.attend!([10, 10]);
    expect(frames.count()).toBe(0);
    report!([{ isIntersecting: true }]);
    expect(frames.count()).toBe(1);
    frames.step(1);
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event("visibilitychange"));
    frames.step(3);
    expect(frames.count()).toBe(0);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(frames.count()).toBe(1);
    handle.dispose();
    expect(disconnected).toBe(true);
    Reflect.deleteProperty(document, "hidden");
    el.remove();
  });

  it("drops to the idle rate when nothing but the bob moves", () => {
    const mover = createSilhouetteMover(silhouetteSpecForSeed("calm"), 160);
    const calm = {
      state: "listening" as const,
      emotion: null,
      emotionAge: 9,
      level: 0,
      pointer: null,
      depth: true,
      still: false,
    };
    for (let i = 0; i < 120; i++) mover.step(1 / 60, calm);
    /* between blinks nothing needs every frame */
    let idle = false;
    for (let i = 0; i < 600 && !idle; i++) {
      mover.step(1 / 60, calm);
      idle = !mover.busy;
    }
    expect(idle).toBe(true);
    mover.step(1 / 60, { ...calm, pointer: [80, 20] });
    expect(mover.busy).toBe(true);
  });

  it("holds a still pose under reduce motion and ignores the voice and the pointer", () => {
    const frames = stubFrames();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) =>
        ({
          matches: query.includes("reduce"),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    });
    const el = document.createElement("div");
    document.body.appendChild(el);
    const handle = silhouetteStyle.mount(el, silhouetteStyle.defaultLook("still"));
    const eye = () => el.querySelector('[data-part="eye0"]')!.getAttribute("d");
    const face = () => el.querySelector('[data-part="face"]')!.getAttribute("transform");
    const rest = face();
    handle.setState("talking");
    handle.setLevel(1);
    handle.attend!([90, 10]);
    expect(frames.count()).toBe(0);
    expect(el.querySelector('[data-part="mouth"]')!.getAttribute("d")).toBe("");
    expect(face()).toBe(rest);
    const open = eye();
    handle.express("happy", 1);
    expect(eye()).not.toBe(open);
    expect(frames.count()).toBe(0);
    handle.dispose();
    expect(el.childNodes).toHaveLength(0);
    el.remove();
  });
});
