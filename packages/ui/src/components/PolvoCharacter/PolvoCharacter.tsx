import {
  forwardRef,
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
   * Accessible name. Default "<name>, <state>", so the state is not carried by the drawing alone.
   * Pass "" when the text next to it already says who and what.
   */
  label?: string;
}

export interface PolvoCharacterHandle {
  /** Speak a line: the mouth follows the vowels. With motion off, every word is reported at once. */
  say(text: string, options?: PolvoSayOptions): void;
  readonly element: SVGSVGElement | null;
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

    useImperativeHandle(
      ref,
      () => ({
        say: (text, options) => liveRef.current?.say(text, options),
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
