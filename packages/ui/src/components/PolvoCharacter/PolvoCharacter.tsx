import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type SVGAttributes,
} from "react";

import { cx } from "../../internal/cx.js";
import {
  POLVO_EXPRESSIONS,
  normalizePolvoSpec,
  polvoStillFrame,
  polvoTierFor,
  type PolvoExpression,
  type PolvoSpec,
  type PolvoTier,
} from "./engine.js";
import { createPolvoIdle, type PolvoIdleAction } from "./idle.js";
import { usePolvoMotion } from "./motion.js";
import { collectPolvoNodes, paintPolvoParts, PolvoParts } from "./parts.js";
import { createPolvoLive, type PolvoLive, type PolvoSayOptions } from "./runtime.js";

export interface PolvoCharacterProps extends Omit<
  SVGAttributes<SVGSVGElement>,
  "children" | "viewBox" | "width" | "height"
> {
  /** Who to draw. Default: Polvo itself. Anything left out is Polvo's own value. */
  spec?: Partial<PolvoSpec>;
  /** Rendered size in pixels. It also picks the detail tier (fewer, thicker arms when small). */
  size?: number;
  /** Force a detail tier, whatever the size (a large drawing of the small avatar). */
  detail?: PolvoTier;
  /** The state it shows: face, pose and glyph change together. */
  expression?: PolvoExpression;
  /** false: never moves. Default true, and then only where motion is allowed. */
  animated?: boolean;
  /** Head and eyes only, never moving: for people who do not want a mascot. */
  quiet?: boolean;
  /** false hides the mouth. */
  mouth?: boolean;
  /** false hides the state glyph beside the head. */
  glyph?: boolean;
  /**
   * A life of its own, for the one place a character is the centre of attention (a hero): its
   * eyes follow the pointer, the nearer hand turns toward it when it is close, a tap makes it
   * hop, and now and then it looks around, waves or thinks by itself. Nothing of this happens
   * with motion off, off screen or in a hidden tab. Leave it off for avatars: state is not play.
   */
  alive?: boolean;
  /**
   * Accessible name. Default "<name>, <state>", so the state is not carried by the drawing alone.
   * Pass "" when the text next to it already says who and what.
   */
  label?: string;
}

export interface PolvoCharacterHandle {
  /** Speak a line: the mouth follows the vowels. With motion off, every word is reported at once. */
  say(text: string, options?: PolvoSayOptions): void;
  /** Show another expression for a moment, then return to the state it is in. */
  emote(expression: PolvoExpression, seconds: number): void;
  /** One small hop. */
  hop(): void;
  readonly element: SVGSVGElement | null;
}

/** How long a pointer may rest before the character stops staring at it (seconds). */
const STARE_SECONDS = 6;
/** How long after a pointer move or a tap before it does something by itself again (seconds). */
const QUIET_AFTER_POINTER = 1.5;

function perform(live: PolvoLive, action: PolvoIdleAction): void {
  if (action.kind === "look") live.glance(action.to, action.seconds);
  else if (action.kind === "hop") live.hop();
  else if (action.kind === "emote") live.emote(action.expression, action.seconds);
  else {
    live.blink();
    window.setTimeout(() => live.blink(), 280);
  }
}

/**
 * Polvo, or any agent drawn in the same grammar: one flat body, tentacles in the same colour, an
 * ink face, at most one accessory. `expression` is the agent's state; it blends from one to the
 * next. Under "reduce motion" (or `PolvoMotion motion={false}`) every state is one still pose.
 */
export const PolvoCharacter = forwardRef<PolvoCharacterHandle, PolvoCharacterProps>(
  function PolvoCharacter(
    {
      spec,
      size = 96,
      detail,
      expression = "idle",
      animated = true,
      quiet = false,
      mouth = true,
      glyph = true,
      alive = false,
      label,
      className,
      ...rest
    },
    ref,
  ) {
    /* callers pass a fresh object each render; only a real change of look counts */
    const specJson = JSON.stringify(normalizePolvoSpec(spec));
    const full = useMemo(() => JSON.parse(specJson) as PolvoSpec, [specJson]);
    const tier = detail ?? polvoTierFor(size);
    const motion = usePolvoMotion();
    const moving = animated && motion && !quiet;

    const svgRef = useRef<SVGSVGElement>(null);
    const liveRef = useRef<PolvoLive | null>(null);
    /* The first drawing is React's; every frame after it is painted straight onto the parts. */
    const [first] = useState(() =>
      polvoStillFrame(full, tier, expression, { quiet, mouth, glyph }),
    );

    const latest = useRef({ expression, moving });
    useLayoutEffect(() => {
      latest.current = { expression, moving };
    });

    useLayoutEffect(() => {
      const svg = svgRef.current;
      const nodes = svg ? collectPolvoNodes(svg) : null;
      if (!svg || !nodes) return;
      const live = createPolvoLive(svg, (frame) => paintPolvoParts(nodes, frame), {
        spec: full,
        tier,
        expression: latest.current.expression,
        opts: { quiet, mouth, glyph },
        animated: latest.current.moving,
      });
      liveRef.current = live;
      return () => {
        live.destroy();
        if (liveRef.current === live) liveRef.current = null;
      };
    }, [full, tier, quiet, mouth, glyph]);

    useLayoutEffect(() => {
      liveRef.current?.setExpression(expression);
    }, [expression]);
    useLayoutEffect(() => {
      liveRef.current?.setAnimated(moving);
    }, [moving]);

    /* a life of its own: attention to the pointer, a reaction to a tap, and idle play */
    useEffect(() => {
      const svg = svgRef.current;
      if (!alive || !moving || !svg) return;
      const idle = createPolvoIdle(Math.random);
      const seconds = () => performance.now() / 1000;
      let pointer: { x: number; y: number } | null = null;
      let pointerAt = -Infinity;
      let frame = 0;

      const follow = () => {
        frame = 0;
        const box = svg.getBoundingClientRect();
        if (!pointer || box.width === 0 || box.height === 0) return;
        liveRef.current?.attend([
          ((pointer.x - box.left) / box.width) * 100,
          ((pointer.y - box.top) / box.height) * 100,
        ]);
      };
      const queue = () => {
        if (!frame && pointer) frame = requestAnimationFrame(follow);
      };
      const onMove = (event: PointerEvent) => {
        /* a finger is not a cursor: there is nothing to follow between taps */
        if (event.pointerType === "touch") return;
        pointer = { x: event.clientX, y: event.clientY };
        pointerAt = seconds();
        queue();
      };
      const release = () => {
        pointer = null;
        liveRef.current?.attend(null);
      };
      const onTap = () => {
        const live = liveRef.current;
        if (!live) return;
        live.hop();
        live.emote("happy", 1.3);
        idle.defer(seconds(), 3);
      };

      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("scroll", queue, { passive: true });
      window.addEventListener("blur", release);
      document.documentElement.addEventListener("pointerleave", release);
      svg.addEventListener("pointerdown", onTap);
      const timer = window.setInterval(() => {
        const live = liveRef.current;
        if (!live?.active) return;
        const now = seconds();
        if (pointer && now - pointerAt > STARE_SECONDS) release();
        const action = idle.next(now, live.busy || now - pointerAt < QUIET_AFTER_POINTER);
        if (action) perform(live, action);
      }, 200);

      return () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("scroll", queue);
        window.removeEventListener("blur", release);
        document.documentElement.removeEventListener("pointerleave", release);
        svg.removeEventListener("pointerdown", onTap);
        window.clearInterval(timer);
        if (frame) cancelAnimationFrame(frame);
        liveRef.current?.attend(null);
      };
    }, [alive, moving]);

    useImperativeHandle(
      ref,
      () => ({
        say: (text, options) => liveRef.current?.say(text, options),
        emote: (next, seconds) => liveRef.current?.emote(next, seconds),
        hop: () => liveRef.current?.hop(),
        get element() {
          return svgRef.current;
        },
      }),
      [],
    );

    const name =
      label ??
      `${full.name}, ${(POLVO_EXPRESSIONS[expression] ?? POLVO_EXPRESSIONS.idle).label.toLowerCase()}`;
    return (
      <svg
        {...rest}
        ref={svgRef}
        className={cx("polvo-character", className)}
        viewBox="0 0 100 100"
        width={size}
        height={size}
        data-expression={expression}
        data-tier={tier}
        {...(name === "" ? { "aria-hidden": true } : { role: "img", "aria-label": name })}
      >
        <PolvoParts frame={first} />
      </svg>
    );
  },
);
