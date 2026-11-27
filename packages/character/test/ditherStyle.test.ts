// The `dither` style beyond the conformance suite: looks from seeds and from storage, the contract's
// states and emotions mapped onto its poses, "reduce motion", disposal, no WebGL, and the loader
// the registry uses. On a fake WebGL (jsdom has none), from src/testing.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  CHARACTER_STATES,
  EMOTIONS,
  getStyle,
  listStyles,
  loadedStyle,
  polvoSpecForSeed,
  type CharacterStyle,
  type Look,
} from "../src/index.js";
import { buildControls } from "../src/dither/controls.js";
import {
  DITHER_CRAYONS,
  DITHER_STYLE_ID,
  EMOTION_POSE,
  POSES,
  STATE_POSE,
  createDitherStyle,
  ditherValuesForSeed,
  loadDitherStyle,
} from "../src/dither/index.js";
import { ditherLookValues } from "../src/dither/looks.js";
import { installFakeWebGL } from "../src/testing/index.js";
import { ditherMesh } from "./ditherMesh.js";

const SEEDS = Array.from({ length: 60 }, (_, i) => `agent-${i}`);

let restore: () => void = () => undefined;
let style: CharacterStyle;
beforeAll(() => {
  restore = installFakeWebGL();
  style = createDitherStyle(ditherMesh());
});
afterAll(() => restore());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const box = () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
};
const pixels = (el: HTMLElement) => el.querySelector("canvas")?.toDataURL() ?? "";
const json = (v: unknown) => JSON.stringify(v);
/** The system asks for less motion: every change is drawn at once as a still frame. */
const reduced = () =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );

describe("dither looks", () => {
  it("gives the same seed the same look, and the crayon the polvo style gives it", () => {
    for (const seed of ["", "polvo", ...SEEDS]) {
      const look = style.defaultLook(seed);
      expect(json(style.defaultLook(seed))).toBe(json(look));
      expect(look.style).toBe(DITHER_STYLE_ID);
      expect(look.data.color).toBe(polvoSpecForSeed(seed).color);
      expect(DITHER_CRAYONS.has(look.data.color as string)).toBe(true);
    }
  });

  it("varies the face, the hair, the beard and the glasses across seeds", () => {
    const values = SEEDS.map(ditherValuesForSeed);
    const distinct = (key: string) => new Set(values.map((v) => v[key] ?? "default")).size;
    expect(distinct("p:hairFront")).toBeGreaterThanOrEqual(6);
    expect(distinct("p:african")).toBeGreaterThanOrEqual(4);
    expect(distinct("p:gain")).toBeGreaterThanOrEqual(4);
    expect(distinct("s:head/head-round")).toBeGreaterThanOrEqual(2);
    const bearded = values.filter((v) => (v["p:beard"] ?? 0) > 0).length;
    const glasses = values.filter((v) => (v["p:glasses"] ?? 0) > 0).length;
    // most agents have neither, some have each
    expect(bearded).toBeGreaterThan(0);
    expect(bearded).toBeLessThan(SEEDS.length * 0.7);
    expect(glasses).toBeGreaterThan(0);
    expect(glasses).toBeLessThan(SEEDS.length * 0.7);
    expect(new Set(values.map(json)).size).toBe(SEEDS.length);
  });

  it("reads a stored look back with every part checked", () => {
    const controls = buildControls(ditherMesh());
    const seeded = ditherLookValues(style.defaultLook("Planner"), controls);
    const stored: Look = {
      style: DITHER_STYLE_ID,
      version: 1,
      data: {
        seed: "Planner",
        color: "#ff0000",
        values: { "p:slim": 99, "p:nope": 1, "p:gain": "bright", "s:head/head-round": 0.5 },
      },
    };
    const read = ditherLookValues(stored, controls);
    expect(read.color).toBe(seeded.color);
    expect(read.values["p:slim"]).toBe(1.5);
    expect(read.values["p:nope"]).toBeUndefined();
    expect(read.values["p:gain"]).toBe(seeded.values["p:gain"]);
    expect(read.values["s:head/head-round"]).toBe(0.5);
    // a look of another style, or none at all, is drawn from the seed
    const polvoLook: Look = { style: "polvo", version: 1, data: { seed: "x", color: "coral" } };
    expect(ditherLookValues(polvoLook, controls).values).toEqual(ditherValuesForSeed("x"));
    expect(ditherLookValues({ style: "dither", version: 1, data: {} }, controls).seed).toBe("");
  });
});

describe("dither states and emotions", () => {
  it("maps every state and every emotion of the contract to a pose", () => {
    for (const state of CHARACTER_STATES) expect(POSES[STATE_POSE[state]]).toBeDefined();
    for (const emotion of EMOTIONS) {
      const { pose, amount } = EMOTION_POSE[emotion];
      expect(POSES[pose], emotion).toBeDefined();
      expect(amount).toBeGreaterThan(0);
    }
  });

  it("draws each emotion differently from the resting face", () => {
    reduced();
    const el = box();
    const handle = style.mount(el, style.defaultLook("agent-1"));
    const rest = pixels(el);
    for (const emotion of EMOTIONS) {
      handle.express(emotion, 1);
      expect(pixels(el), emotion).not.toBe(rest);
      handle.express(emotion, 0);
      expect(pixels(el), `${emotion} cleared`).toBe(rest);
    }
    handle.dispose();
  });
});

describe("dither under reduce motion", () => {
  it("is a still frame: no animation frame, a new pose drawn at once, setLevel ignored", () => {
    reduced();
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    const el = box();
    const handle = style.mount(el, style.defaultLook("agent-2"));
    const idle = pixels(el);
    handle.setState("thinking");
    const thinking = pixels(el);
    expect(thinking).not.toBe(idle);
    handle.setState("talking");
    const quiet = pixels(el);
    handle.setLevel(1);
    handle.resize();
    expect(pixels(el)).toBe(quiet);
    expect(raf).not.toHaveBeenCalled();
    handle.dispose();
  });
});

describe("dither disposal and fallbacks", () => {
  it("dispose loses the GL context, cancels its frame and takes the canvas out", () => {
    const cancel = vi.spyOn(globalThis, "cancelAnimationFrame");
    const el = box();
    const handle = style.mount(el, style.defaultLook("agent-3"));
    const canvas = el.querySelector("canvas")!;
    const gl = canvas.getContext("webgl")!;
    expect(gl.isContextLost()).toBe(false);
    handle.dispose();
    expect(gl.isContextLost()).toBe(true);
    expect(cancel).toHaveBeenCalled();
    expect(el.querySelector("canvas")).toBeNull();
    handle.dispose();
  });

  it("draws the polvo octopus for the same seed where there is no WebGL", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const bare = createDitherStyle(ditherMesh());
    const el = box();
    const handle = bare.mount(el, bare.defaultLook("Scout"));
    expect(el.querySelector("svg")).not.toBeNull();
    expect(el.querySelector("canvas")).toBeNull();
    handle.dispose();
    expect(el.innerHTML).toBe("");
    expect(bare.avatar(bare.defaultLook("Scout"), 32).kind).toBe("svg");
  });

  it("keeps an avatar per look and size, and runs no animation loop for it", () => {
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    const look = style.defaultLook("Writer");
    const a = style.avatar(look, 40);
    expect(a.kind).toBe("image");
    expect(style.avatar(look, 40)).toBe(a);
    expect(style.avatar(look, 64)).not.toBe(a);
    expect(raf).not.toHaveBeenCalled();
  });
});

describe("loading the dither style", () => {
  const meshResponse = () =>
    new Response(JSON.stringify(ditherMesh()), { headers: { "content-type": "application/json" } });

  it("fetches the mesh and builds the style", async () => {
    const fetch = vi.fn((_url: string | URL) => Promise.resolve(meshResponse()));
    vi.stubGlobal("fetch", fetch);
    const loaded = await loadDitherStyle("https://example.test/mesh.json");
    expect(loaded.id).toBe(DITHER_STYLE_ID);
    expect(fetch).toHaveBeenCalledWith("https://example.test/mesh.json");
  });

  it("rejects a failed fetch and a file that is not a mesh", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("gone", { status: 404 }))),
    );
    await expect(loadDitherStyle("https://example.test/a.json")).rejects.toThrow("HTTP 404");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    await expect(loadDitherStyle("https://example.test/b.json")).rejects.toThrow("not a mesh");
  });

  it("is in the registry, loaded on first use through the dynamic import", async () => {
    expect(listStyles()).toContainEqual({ id: DITHER_STYLE_ID, name: "Portrait" });
    expect(loadedStyle(DITHER_STYLE_ID)).toBeUndefined();
    const fetch = vi.fn((_url: string | URL) => Promise.resolve(meshResponse()));
    vi.stubGlobal("fetch", fetch);
    const loaded = await getStyle(DITHER_STYLE_ID);
    expect(loaded.id).toBe(DITHER_STYLE_ID);
    expect(loadedStyle(DITHER_STYLE_ID)).toBe(loaded);
    // the mesh's own file, next to the module: never inlined
    expect(String(fetch.mock.calls[0]?.[0])).toMatch(/assets\/dither-mesh\.json$/);
  });
});
