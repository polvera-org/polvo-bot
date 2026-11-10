import { useEffect, useRef, useState, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { PolveraMark } from "./PolveraMark.js";
import type { Polvera as Engine, PolveraTheme } from "./vendor/polvera.js";

/** What polvera can do on cue. Each maps to the engine's emotes and expressions. */
export type PolveraReaction = "wave" | "nod" | "celebrate" | "think" | "shrug" | "rest";

export const POLVERA_REACTIONS: readonly PolveraReaction[] = [
  "wave",
  "nod",
  "celebrate",
  "think",
  "shrug",
  "rest",
];

/**
 * One thing for polvera to do now. A new `key` plays it again (same reaction twice in a row).
 * `say` moves the mouth over the text, silently, as if reading it out.
 */
export interface PolveraCue {
  key: string | number;
  reaction?: PolveraReaction;
  say?: string;
}

export interface PolveraProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "role"> {
  /** The theme on screen. Omitted: follows `data-theme` on `<html>`, then the OS. */
  theme?: "light" | "dark";
  /** Accessible name of the figure. */
  label?: string;
  /**
   * Animate. `false` draws one settled still frame (reactions still change the face). Default:
   * on, unless the reader asked for reduced motion.
   */
  motion?: boolean;
  cue?: PolveraCue | null;
  /** The engine loaded and drew its first frame (the still mark is gone). */
  onReady?: () => void;
}

export const POLVERA_LABEL = "polvera, a teacher octopus in a wizard hat and round glasses";

/** Simulated seconds before the first frame is drawn, so the pose has settled. */
const SETTLE_SECONDS = 1.5;
const TICK = 1 / 60;

/**
 * On paper the body is cream with cobalt line. On a dark page it is the engine's `cobalt` theme:
 * a cobalt body traced in cream line, cream hat and glasses. The canvas is transparent, so there
 * is no box behind it: the character is printed on the page.
 */
const engineTheme = (theme: "light" | "dark"): PolveraTheme =>
  theme === "dark" ? "cobalt" : "paper";

function hasCanvas2d(canvas: HTMLCanvasElement): boolean {
  try {
    return canvas.getContext("2d") !== null;
  } catch {
    return false;
  }
}

function matches(query: string): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false;
  } catch {
    return false;
  }
}

const reducedMotion = () => matches("(prefers-reduced-motion: reduce)");

/** The theme on screen: `data-theme` on `<html>` when set, else the OS. Live. */
function useDocumentTheme(enabled: boolean): "light" | "dark" {
  const read = (): "light" | "dark" => {
    if (typeof document === "undefined") return "light";
    const forced = document.documentElement.getAttribute("data-theme");
    if (forced === "light" || forced === "dark") return forced;
    return matches("(prefers-color-scheme: dark)") ? "dark" : "light";
  };
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const update = () => setTheme(read());
    update();
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    let media: MediaQueryList | null = null;
    try {
      media =
        typeof window.matchMedia === "function"
          ? window.matchMedia("(prefers-color-scheme: dark)")
          : null;
    } catch {
      media = null;
    }
    media?.addEventListener?.("change", update);
    return () => {
      observer?.disconnect();
      media?.removeEventListener?.("change", update);
    };
  }, [enabled]);
  return theme;
}

/** Plays a reaction. With motion off only the face changes, then one frame is drawn. */
function play(engine: Engine, cue: PolveraCue, moving: boolean) {
  const r = cue.reaction;
  if (moving) {
    if (r === "wave") {
      engine.lookAt(0, -250, { hold: 2 });
      engine.emote("wave");
      engine.express("smile", { hold: 3 });
    } else if (r === "nod") {
      engine.emote("tipHat");
      engine.express("smile", { hold: 2.5 });
    } else if (r === "celebrate") engine.emote("celebrate");
    else if (r === "think") engine.emote("think");
    else if (r === "shrug") engine.emote("shrug");
    else if (r === "rest") engine.emote("idle");
    if (cue.say) engine.say(cue.say, { wpm: 190 });
    return;
  }
  const face =
    r === "celebrate"
      ? "delighted"
      : r === "think"
        ? "thinking"
        : r === "shrug"
          ? "sheepish"
          : r
            ? "smile"
            : null;
  if (face) engine.express(face, { hold: 1e6 });
  for (let t = 0; t < 0.6; t += TICK) engine.step(TICK);
  engine.render();
}

/**
 * polvera, the teacher octopus in a wizard hat and round glasses: the brand's own character
 * engine on a transparent canvas, sized by CSS (give it a width). The engine loads after first
 * paint; until then, and wherever there is no 2D canvas, the still mark stands in. Only polvera
 * wears the hat and glasses: agents are `AgentAvatar`.
 */
export function Polvera({
  theme,
  label = POLVERA_LABEL,
  motion,
  cue,
  onReady,
  className,
  ...rest
}: PolveraProps) {
  const docTheme = useDocumentTheme(theme === undefined);
  const resolved = theme ?? docTheme;
  const moving = motion ?? !reducedMotion();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const themeRef = useRef(resolved);
  const onReadyRef = useRef(onReady);
  const cueRef = useRef(cue);
  const movingRef = useRef(moving);
  useEffect(() => {
    onReadyRef.current = onReady;
    cueRef.current = cue;
    movingRef.current = moving;
  });
  const [ready, setReady] = useState(false);

  // Load once. The engine is a plain ES module, split out of the main bundle.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasCanvas2d(canvas)) return;
    let cancelled = false;
    void import("./vendor/polvera.js")
      .then(({ createPolvera }) => {
        if (cancelled) return;
        const engine = createPolvera({
          canvas,
          theme: engineTheme(themeRef.current),
          seed: 7,
          pointer: false,
          reducedMotion: reducedMotion(),
        });
        for (let t = 0; t < SETTLE_SECONDS; t += TICK) engine.step(TICK);
        engine.render();
        engineRef.current = engine;
        setReady(true);
        onReadyRef.current?.();
      })
      .catch(() => {
        // the still mark stays
      });
    return () => {
      cancelled = true;
      engineRef.current?.stop();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    themeRef.current = resolved;
    const engine = engineRef.current;
    if (!engine) return;
    engine.setTheme(engineTheme(resolved));
    engine.render();
  }, [resolved, ready]);

  // Run or hold still. While running the engine watches its own size; while still, redraw here.
  useEffect(() => {
    const engine = engineRef.current;
    const canvas = canvasRef.current;
    if (!ready || !engine || !canvas) return;
    if (moving) {
      engine.start();
      return () => void engine.stop();
    }
    engine.render();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => engine.render());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [ready, moving]);

  const cueKey = cue?.key;
  useEffect(() => {
    const engine = engineRef.current;
    const c = cueRef.current;
    if (!ready || !engine || !c) return;
    play(engine, c, movingRef.current);
  }, [ready, cueKey]);

  return (
    <div {...rest} className={cx("polvo-polvera", className)} role="img" aria-label={label}>
      <canvas
        ref={canvasRef}
        className="polvo-polvera__canvas"
        data-ready={ready || undefined}
        aria-hidden="true"
      />
      {ready ? null : (
        <span className="polvo-polvera__mark">
          <PolveraMark />
        </span>
      )}
    </div>
  );
}
