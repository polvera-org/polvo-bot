import { Button, Polvera, type PolveraCue } from "@polvo/ui";
import { useEffect, useState } from "react";

import { prefersReducedMotion } from "../theme";

export interface PolveraHostProps {
  /** The theme on screen. The character is a canvas, so it cannot read CSS tokens itself. */
  theme: "light" | "dark";
  caption: string;
}

const GREET_AFTER_MS = 700;

/**
 * polvera, hosting the page: the kit's `Polvera` (the brand's own engine) with a caption and a
 * play/pause control. Until the engine has loaded, and wherever there is no 2D canvas, the still
 * mark stands in. With `prefers-reduced-motion` the character is drawn once and stays still until
 * the visitor presses play.
 */
export function PolveraHost({ theme, caption }: PolveraHostProps) {
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [cue, setCue] = useState<PolveraCue | null>(null);

  // A wave hello, shortly after it appears (only when it is moving).
  useEffect(() => {
    if (!ready || !playing) return;
    const greeting = window.setTimeout(
      () => setCue({ key: "hello", reaction: "wave" }),
      GREET_AFTER_MS,
    );
    return () => window.clearTimeout(greeting);
    // once: the first time it is ready and moving
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  return (
    <figure className="www-figure www-host">
      <Polvera
        className="www-host__stage"
        theme={theme}
        motion={playing}
        cue={cue}
        onReady={() => setReady(true)}
      />
      <figcaption className="www-host__meta">
        <span className="polvo-site-label">{caption}</span>
        {ready ? (
          <Button variant="ghost" size="sm" onClick={() => setPlaying((p) => !p)}>
            {playing ? "Pause motion" : "Play motion"}
          </Button>
        ) : null}
      </figcaption>
    </figure>
  );
}
