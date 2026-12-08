/*
 * `@polvo/character/testing`: the conformance suite every character style must pass. It is a list
 * of named checks, so it runs under any test runner:
 *
 *   for (const c of styleConformance(polvoStyle)) it(c.name, c.run);
 *
 * Run it in a DOM (jsdom is enough). While a check runs it replaces the page's animation frame and
 * timer functions with counted ones, steps frames itself (so every run draws the same thing), and
 * puts the real ones back after. Run it with no other live character on the page: frames another
 * character asks for would count as left behind.
 */
import {
  CHARACTER_STATES,
  EMOTIONS,
  type AvatarSource,
  type CharacterHandle,
  type CharacterStyle,
  type Look,
} from "../contract.js";

export interface StyleConformanceCase {
  name: string;
  run(): void;
}

class ConformanceFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConformanceFailure";
  }
}

function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ConformanceFailure(message);
}

const SEEDS = [
  "agent-1",
  "agent-2",
  "Planner",
  "Researcher",
  "Builder",
  "Writer",
  "Scout",
  "Finance Bot",
  "a",
  "b",
  "zz-top",
  "Ops",
];
const SIZES = [20, 32, 48, 128];
const BROKEN = /NaN|Infinity|undefined/;

const json = (value: unknown): string => JSON.stringify(value);

/* ------------------------------------------------------------------ */
/* The page's clock, counted and stepped by hand                       */
/* ------------------------------------------------------------------ */

type Glob = typeof globalThis & Record<string, unknown>;

interface Clock {
  /** Run `count` animation frames, `ms` apart. */
  frames(count: number, ms?: number): void;
  /** Frame requests, timeouts and intervals not yet run or cancelled. */
  pending(): string[];
  /** WebGL contexts made while installed that are not lost. */
  liveContexts(): number;
  restore(): void;
}

const GL = new Set(["webgl", "webgl2", "experimental-webgl"]);

function installClock(): Clock {
  const g = globalThis as Glob;
  const saved = new Map<string, unknown>();
  const swap = (name: string, value: unknown) => {
    saved.set(name, g[name]);
    g[name] = value;
  };
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<unknown, string>();
  let nextFrame = 1;
  let now = 1000;

  swap("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  swap("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });

  const wrapTimer = (
    kind: "setTimeout" | "setInterval",
    clear: "clearTimeout" | "clearInterval",
  ) => {
    const real = g[kind] as (cb: () => void, ms?: number) => unknown;
    const realClear = g[clear] as (id: unknown) => void;
    swap(kind, (cb: () => void, ms?: number) => {
      const id: unknown = real.call(
        globalThis,
        () => {
          if (kind === "setTimeout") timers.delete(id);
          cb();
        },
        ms,
      );
      timers.set(id, kind);
      return id;
    });
    swap(clear, (id: unknown) => {
      timers.delete(id);
      realClear.call(globalThis, id);
    });
  };
  wrapTimer("setTimeout", "clearTimeout");
  wrapTimer("setInterval", "clearInterval");

  /* GL contexts: counted, so dispose can be held to losing them */
  const contexts: { isContextLost(): boolean }[] = [];
  const canvas = typeof HTMLCanvasElement === "undefined" ? null : HTMLCanvasElement.prototype;
  const realGetContext = canvas
    ? (Reflect.get(canvas, "getContext") as (
        this: HTMLCanvasElement,
        id: string,
        o?: unknown,
      ) => unknown)
    : null;
  if (canvas && realGetContext) {
    Reflect.set(canvas, "getContext", function (this: HTMLCanvasElement, id: string, o?: unknown) {
      const ctx = realGetContext.call(this, id, o);
      if (ctx && GL.has(id)) contexts.push(ctx as { isContextLost(): boolean });
      return ctx;
    });
  }

  return {
    frames(count, ms = 16) {
      for (let i = 0; i < count; i++) {
        now += ms;
        const due = [...frames.entries()];
        frames.clear();
        for (const [, cb] of due) cb(now);
      }
    },
    pending() {
      return [...[...frames.keys()].map(() => "requestAnimationFrame"), ...[...timers.values()]];
    },
    liveContexts() {
      return contexts.filter((ctx) => !ctx.isContextLost()).length;
    },
    restore() {
      for (const [name, value] of saved) g[name] = value;
      if (canvas && realGetContext) Reflect.set(canvas, "getContext", realGetContext);
    },
  };
}

/** Run `fn` with a stepped clock and a fresh element on the page, then clean both up. */
function onPage(fn: (el: HTMLElement, clock: Clock) => void): void {
  const clock = installClock();
  const el = document.createElement("div");
  el.style.width = "160px";
  el.style.height = "160px";
  document.body.appendChild(el);
  try {
    fn(el, clock);
  } finally {
    el.remove();
    clock.restore();
  }
}

/** What is drawn in an element: its markup, and the pixels of any canvas in it. */
function drawn(el: HTMLElement): string {
  const pixels = [...el.querySelectorAll("canvas")].map((c) => {
    try {
      return c.toDataURL();
    } catch (err) {
      /* a DOM without canvas support (jsdom) has no pixels to compare */
      return `no pixels: ${String(err)}`;
    }
  });
  return el.innerHTML + pixels.join("|");
}

function checkPicture(source: AvatarSource, size: number, what: string): void {
  ensure(source.width === size && source.height === size, `${what}: is not ${size} px square`);
  if (source.kind === "svg") {
    ensure(/^<svg[\s>]/.test(source.markup), `${what}: the markup is not an <svg>`);
    ensure(!BROKEN.test(source.markup), `${what}: the markup has NaN, Infinity or undefined in it`);
    const doc = new DOMParser().parseFromString(source.markup, "image/svg+xml");
    ensure(!doc.querySelector("parsererror"), `${what}: the markup does not parse as SVG`);
    return;
  }
  ensure(
    source.kind === "image",
    `${what}: unknown kind ${json((source as { kind: unknown }).kind)}`,
  );
  ensure(
    /^(data:image\/|blob:|https?:)/.test(source.url),
    `${what}: ${source.url} is not an image URL`,
  );
}

/** Mount, play every state and feeling, and give it a voice: what any caller may do. */
function exercise(handle: CharacterHandle, clock: Clock): void {
  for (const state of CHARACTER_STATES) {
    handle.setState(state);
    clock.frames(4);
  }
  for (const emotion of EMOTIONS) {
    handle.express(emotion, 1);
    clock.frames(4);
  }
  handle.express("happy", 0);
  handle.setState("talking");
  for (const level of [0, 0.4, 1, 0.2, 0]) {
    handle.setLevel(level);
    clock.frames(3);
  }
  handle.attend?.([150, -20]);
  clock.frames(3);
  handle.attend?.(null);
  handle.resize();
  clock.frames(2);
}

/* ------------------------------------------------------------------ */
/* The suite                                                           */
/* ------------------------------------------------------------------ */

export function styleConformance(style: CharacterStyle): StyleConformanceCase[] {
  const label = `style ${style.id}`;
  const look = (seed: string): Look => style.defaultLook(seed);
  /** The markup after `act`, with a fresh mount of the same look each time. */
  const after = (act: (h: CharacterHandle, clock: Clock) => void): string => {
    let out = "";
    onPage((el, clock) => {
      const handle = style.mount(el, look("agent-1"));
      act(handle, clock);
      out = drawn(el);
      handle.dispose();
    });
    return out;
  };

  return [
    {
      name: `${label}: has an id and a name`,
      run() {
        ensure(
          /^[a-z][a-z0-9-]*$/.test(style.id),
          `id ${json(style.id)} is not lowercase letters, digits and dashes`,
        );
        ensure(typeof style.name === "string" && style.name.trim() !== "", "name is empty");
      },
    },
    {
      name: `${label}: defaultLook is JSON, names the style, and is the same for the same seed`,
      run() {
        for (const seed of [...SEEDS, ""]) {
          const a = look(seed);
          ensure(a.style === style.id, `${json(seed)}: look.style is ${json(a.style)}`);
          ensure(
            Number.isInteger(a.version) && a.version > 0,
            `${json(seed)}: version must be a positive integer`,
          );
          ensure(
            a.data !== null && typeof a.data === "object" && !Array.isArray(a.data),
            `${json(seed)}: data must be an object`,
          );
          ensure(
            json(JSON.parse(json(a))) === json(a),
            `${json(seed)}: the look does not survive JSON`,
          );
          ensure(json(look(seed)) === json(a), `${json(seed)}: a second call gave another look`);
        }
      },
    },
    {
      name: `${label}: defaultLook differs across seeds`,
      run() {
        const looks = new Set(SEEDS.map((seed) => json(look(seed))));
        ensure(looks.size === SEEDS.length, `${SEEDS.length} seeds gave only ${looks.size} looks`);
        const pictures = new Set(SEEDS.map((seed) => json(style.avatar(look(seed), 48))));
        ensure(pictures.size > 1, "every seed draws the same picture");
      },
    },
    {
      name: `${label}: avatar returns a picture at every size, also for a look with nothing in it`,
      run() {
        for (const size of SIZES) {
          checkPicture(style.avatar(look("agent-1"), size), size, `agent-1 at ${size}px`);
          const empty: Look = { style: style.id, version: 1, data: {} };
          checkPicture(style.avatar(empty, size), size, `an empty look at ${size}px`);
        }
      },
    },
    {
      name: `${label}: draws every state and every emotion`,
      run() {
        onPage((el, clock) => {
          const before = el.childNodes.length;
          const handle = style.mount(el, look("agent-1"));
          ensure(el.childNodes.length > before, "mount drew nothing into the element");
          for (const state of CHARACTER_STATES) {
            handle.setState(state);
            clock.frames(6);
            ensure(!BROKEN.test(drawn(el)), `state ${state}: NaN, Infinity or undefined drawn`);
          }
          for (const emotion of EMOTIONS) {
            for (const strength of [1, 0.5]) {
              handle.express(emotion, strength);
              clock.frames(6);
              ensure(
                !BROKEN.test(drawn(el)),
                `emotion ${emotion} ${strength}: NaN, Infinity or undefined drawn`,
              );
            }
            handle.express(emotion, 0);
          }
          handle.dispose();
        });
      },
    },
    {
      name: `${label}: setLevel takes 0 to 1 and clamps anything outside`,
      run() {
        const talk = (level: number) =>
          after((h, clock) => {
            h.setState("talking");
            h.setLevel(level);
            clock.frames(20);
          });
        ensure(talk(7) === talk(1), "setLevel(7) draws something else than setLevel(1)");
        ensure(talk(-3) === talk(0), "setLevel(-3) draws something else than setLevel(0)");
        ensure(talk(Number.NaN) === talk(0), "setLevel(NaN) draws something else than setLevel(0)");
        ensure(
          !BROKEN.test(talk(Number.POSITIVE_INFINITY)),
          "setLevel(Infinity) drew NaN or undefined",
        );
      },
    },
    {
      name: `${label}: attend, where the style has it, takes any point and null`,
      run() {
        onPage((el, clock) => {
          const handle = style.mount(el, look("agent-1"));
          if (!handle.attend) {
            handle.dispose();
            return;
          }
          for (const point of [
            [50, 50],
            [400, -300],
            [-1e6, 1e6],
            [Number.NaN, 3],
            [Number.POSITIVE_INFINITY, 0],
          ] as const) {
            handle.attend(point);
            clock.frames(5);
            ensure(!BROKEN.test(drawn(el)), `attend(${json(point)}): NaN, Infinity or undefined drawn`);
          }
          handle.attend(null);
          clock.frames(5);
          ensure(!BROKEN.test(drawn(el)), "attend(null): NaN, Infinity or undefined drawn");
          handle.dispose();
          handle.attend(null);
          ensure(clock.pending().length === 0, "attend after dispose scheduled work");
        });
      },
    },
    {
      name: `${label}: dispose leaves no timer, animation frame, GL context or drawing behind`,
      run() {
        onPage((el, clock) => {
          const before = el.innerHTML;
          const handle = style.mount(el, look("agent-1"));
          exercise(handle, clock);
          handle.dispose();
          const left = clock.pending();
          ensure(left.length === 0, `left scheduled: ${left.join(", ")}`);
          ensure(clock.liveContexts() === 0, `${clock.liveContexts()} GL context(s) not lost`);
          ensure(el.innerHTML === before, "the drawing is still in the element");
          handle.dispose();
          handle.setState("idle");
          handle.setLevel(1);
          ensure(clock.pending().length === 0, "a disposed character scheduled work again");
        });
      },
    },
  ];
}
