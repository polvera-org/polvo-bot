import { Button } from "@polvo/ui";
import { useEffect, useRef, useState } from "react";

import { prefersReducedMotion } from "../theme";
import type { Polvera, PolveraTheme } from "../vendor/polvera.js";
import { PolveraMark } from "./PolveraMark";

export interface PolveraHostProps {
  /** The theme on screen. The character is a canvas, so it cannot read CSS tokens itself. */
  theme: "light" | "dark";
  caption: string;
}

const LABEL = "polvera, a teacher octopus in a wizard hat and round glasses";
/** Simulated seconds before the still frame is drawn, so the pose has settled. */
const SETTLE_SECONDS = 1.5;
const GREET_AFTER_MS = 700;

/**
 * On paper the body is cream with cobalt line. On the near-black dark page it is the engine's
 * `cobalt` theme: a cobalt body (the "blue layer" on a dark page) traced in cream line, with a
 * cream hat and cream glasses. The canvas is transparent, so there is no box behind it; the
 * cream line is what carries the silhouette. `paper` was the other candidate and loses there:
 * its hat and outline are cobalt, which nearly vanish on near-black, and a large cream body
 * glares. `solid` knocks the face out to the page, so the features would go black.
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

/**
 * polvera, hosting the page. The animated rig is the brand's own engine, vendored in
 * `../vendor`. It loads after first paint; until then, and wherever there is no 2D canvas or
 * the import fails, the still mark stands in. With `prefers-reduced-motion` the character is
 * drawn once and stays still until the visitor presses play.
 */
export function PolveraHost({ theme, caption }: PolveraHostProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Polvera | null>(null);
  const themeRef = useRef(theme);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasCanvas2d(canvas)) return;
    const reduced = prefersReducedMotion();
    let cancelled = false;
    let greeting: number | undefined;

    void import("../vendor/polvera.js")
      .then(({ createPolvera }) => {
        if (cancelled) return;
        const engine = createPolvera({
          canvas,
          theme: engineTheme(themeRef.current),
          seed: 7,
          pointer: false,
          reducedMotion: reduced,
        });
        engineRef.current = engine;
        if (reduced) {
          for (let t = 0; t < SETTLE_SECONDS; t += 1 / 60) engine.step(1 / 60);
          engine.render();
        } else {
          engine.start();
          engine.render();
          greeting = window.setTimeout(() => {
            engine.lookAt(0, -250, { hold: 2 });
            engine.emote("wave");
            engine.express("smile", { hold: 3 });
          }, GREET_AFTER_MS);
        }
        setPlaying(!reduced);
        setReady(true);
      })
      .catch(() => {
        // the still mark stays
      });

    return () => {
      cancelled = true;
      window.clearTimeout(greeting);
      engineRef.current?.stop();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    themeRef.current = theme;
    const engine = engineRef.current;
    if (!engine) return;
    engine.setTheme(engineTheme(theme));
    engine.render();
  }, [theme]);

  // While running, the engine watches its own size. While paused, nothing does: redraw here.
  useEffect(() => {
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    if (!ready || playing || !canvas || !engine || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => engine.render());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [ready, playing]);

  const toggle = () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (playing) engine.stop();
    else engine.start();
    setPlaying(!playing);
  };

  return (
    <figure className="www-figure www-host">
      <div className="www-host__stage" role="img" aria-label={LABEL}>
        <canvas
          ref={canvasRef}
          className="www-host__canvas"
          data-ready={ready ? "true" : undefined}
          aria-hidden="true"
        />
        {ready ? null : (
          <span className="www-host__mark">
            <PolveraMark />
          </span>
        )}
      </div>
      <figcaption className="www-host__meta">
        <span className="polvo-site-label">{caption}</span>
        {ready ? (
          <Button variant="ghost" size="sm" onClick={toggle}>
            {playing ? "Pause motion" : "Play motion"}
          </Button>
        ) : null}
      </figcaption>
    </figure>
  );
}
