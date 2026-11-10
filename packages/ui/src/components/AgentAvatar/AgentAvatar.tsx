import { forwardRef, useId, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { agentAvatarTraits, type AgentAvatarTraits } from "./traits.js";

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

export interface AgentAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Drives every trait. Pass `avatarSeed ?? name`; empty falls back to a fixed seed. */
  seed: string;
  /** Accessible name. Without it the avatar is decorative (`aria-hidden`). */
  name?: string;
  size?: AgentAvatarSize;
}

/*
 * Geometry lives in a 100×100 viewBox clipped to a circle. Strokes scale with the box, so the
 * same markup reads at 20px and 96px. Colors are classes in AgentAvatar.css → theme tokens.
 */
const C = 50;
const STEP = 4;
const EYE_GAP = 15;

type Point = readonly [number, number];

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Smooth closed curve through `points` (Catmull-Rom → cubic Béziers). */
function closedCurve(points: readonly Point[]): string {
  const n = points.length;
  const p = (i: number): Point => points[((i % n) + n) % n] ?? [C, C];
  let d = `M${r1(p(0)[0])} ${r1(p(0)[1])}`;
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = p(i - 1);
    const [x1, y1] = p(i);
    const [x2, y2] = p(i + 1);
    const [x3, y3] = p(i + 2);
    const c1x = x1 + (x2 - x0) / 6;
    const c1y = y1 + (y2 - y0) / 6;
    const c2x = x2 - (x3 - x1) / 6;
    const c2y = y2 - (y3 - y1) / 6;
    d += `C${r1(c1x)} ${r1(c1y)} ${r1(c2x)} ${r1(c2y)} ${r1(x2)} ${r1(y2)}`;
  }
  return `${d}Z`;
}

/** A soft, slightly lopsided circle. */
function blob(
  cx: number,
  cy: number,
  r: number,
  wobble: readonly number[],
  amount: number,
): string {
  const count = 6;
  const points = Array.from({ length: count }, (_, i): Point => {
    const angle = (i / count) * Math.PI * 2 + (wobble[0] ?? 0) * 0.3;
    const radius = r * (1 + (wobble[i + 1] ?? 0) * amount);
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
  });
  return closedCurve(points);
}

/** Path for the accent shape of each background kind; `null` = plain background. */
function backgroundShape(traits: AgentAvatarTraits): string | null {
  const w = (i: number) => traits.wobble[i] ?? 0;
  switch (traits.background) {
    case "solid":
      return null;
    case "wave-side": {
      // right half, the border a lazy S
      const x = 54 + w(1) * 4;
      return `M${r1(x)} -2C${r1(x - 14 + w(2) * 4)} 30 ${r1(x + 14 + w(3) * 4)} 70 ${r1(x + w(4) * 4)} 102H102V-2Z`;
    }
    case "wave-low": {
      // lower part, the border a soft wave
      const y = 70 + w(1) * 4;
      return `M-2 ${r1(y)}C30 ${r1(y - 12 + w(2) * 5)} 70 ${r1(y + 12 + w(3) * 5)} 102 ${r1(y + w(4) * 4)}V102H-2Z`;
    }
    case "diagonal": {
      // upper-right corner cut by a bowed curve
      const bow = 18 + w(1) * 6;
      return `M18 -2C${r1(55 + bow)} ${r1(10 - w(2) * 6)} ${r1(90 + w(3) * 6)} ${r1(45 - bow)} 102 82V-2Z`;
    }
    case "corner":
      return blob(6 + w(5) * 4, 96 + w(6) * 4, 46, traits.wobble, 0.08);
    case "ring":
      // drawn as the frame; the face sits on the inner blob
      return null;
  }
}

function Eye({ cx, cy, kind }: { cx: number; cy: number; kind: "dot" | "wide" | "tall" | "shut" }) {
  switch (kind) {
    case "dot":
      return <circle className="polvo-agent-avatar__ink" cx={cx} cy={cy} r={5.5} />;
    case "wide":
      return (
        <>
          <ellipse className="polvo-agent-avatar__light" cx={cx} cy={cy} rx={9} ry={6.5} />
          <circle className="polvo-agent-avatar__ink" cx={cx} cy={cy + 0.5} r={4.3} />
        </>
      );
    case "tall":
      return (
        <>
          <ellipse className="polvo-agent-avatar__light" cx={cx} cy={cy + 1} rx={6.2} ry={9} />
          <circle className="polvo-agent-avatar__ink" cx={cx} cy={cy - 1.5} r={4.3} />
        </>
      );
    case "shut":
      return (
        <path
          className="polvo-agent-avatar__line"
          d={`M${cx - 7} ${cy - 1}Q${cx} ${cy + 6} ${cx + 7} ${cy - 1}`}
        />
      );
  }
}

function Eyes({
  traits,
  y,
  lx,
  rx,
}: {
  traits: AgentAvatarTraits;
  y: number;
  lx: number;
  rx: number;
}) {
  const shape = (side: "left" | "right") => {
    switch (traits.eyes) {
      case "dots":
        return "dot";
      case "wide":
        return "wide";
      case "tall":
        return "tall";
      case "blink":
        return "shut";
      case "wink":
        return traits.winkSide === side ? "shut" : "tall";
    }
  };
  return (
    <g className="polvo-agent-avatar__eyes">
      <Eye cx={lx} cy={y} kind={shape("left")} />
      <Eye cx={rx} cy={y} kind={shape("right")} />
    </g>
  );
}

function Brows({
  traits,
  y,
  lx,
  rx,
}: {
  traits: AgentAvatarTraits;
  y: number;
  lx: number;
  rx: number;
}) {
  if (traits.brows === "none") return null;
  // tall eyes reach higher, so their brows sit higher
  const by = y - (traits.eyes === "tall" || traits.eyes === "wink" ? 15 : 12);
  const d =
    traits.brows === "flat"
      ? `M${lx - 7} ${by}Q${lx} ${by - 2} ${lx + 7} ${by}M${rx - 7} ${by}Q${rx} ${by - 2} ${rx + 7} ${by}`
      : `M${lx - 7} ${by - 2}Q${lx} ${by - 1.5} ${lx + 6} ${by + 1.5}M${rx + 7} ${by - 2}Q${rx} ${by - 1.5} ${rx - 6} ${by + 1.5}`;
  return <path className="polvo-agent-avatar__line polvo-agent-avatar__brows" d={d} />;
}

function Cheeks({
  traits,
  eyeY,
  mouthY,
  lx,
  rx,
}: {
  traits: AgentAvatarTraits;
  eyeY: number;
  mouthY: number;
  lx: number;
  rx: number;
}) {
  if (traits.cheeks === "none") return null;
  if (traits.cheeks === "dots") {
    const y = (eyeY + mouthY) / 2 + 4;
    return (
      <g className="polvo-agent-avatar__cheeks">
        <circle cx={lx - 5} cy={y} r={5.5} />
        <circle cx={rx + 5} cy={y} r={5.5} />
      </g>
    );
  }
  const y = eyeY + 11;
  return (
    <g className="polvo-agent-avatar__cheeks">
      <ellipse cx={lx - 3} cy={y} rx={6.5} ry={3.2} />
      <ellipse cx={rx + 3} cy={y} rx={6.5} ry={3.2} />
    </g>
  );
}

function Mouth({ traits, x, y }: { traits: AgentAvatarTraits; x: number; y: number }): ReactNode {
  switch (traits.mouth) {
    case "smile":
      return (
        <path
          className="polvo-agent-avatar__line"
          d={`M${x - 10} ${y - 3}Q${x} ${y + 8} ${x + 10} ${y - 3}`}
        />
      );
    case "flat":
      return (
        <path
          className="polvo-agent-avatar__line"
          d={`M${x - 6} ${y}Q${x} ${y + 1.5} ${x + 6} ${y}`}
        />
      );
    case "smirk":
      return (
        <path
          className="polvo-agent-avatar__line"
          d={`M${x - 8} ${y + 1}Q${x + 2} ${y + 4} ${x + 9} ${y - 4}`}
        />
      );
    case "open":
      return (
        <g>
          <path
            className="polvo-agent-avatar__ink polvo-agent-avatar__fill-line"
            d={`M${x - 7} ${y - 3}Q${x} ${y - 5} ${x + 7} ${y - 3}Q${x + 7} ${y + 8} ${x} ${y + 8}Q${x - 7} ${y + 8} ${x - 7} ${y - 3}Z`}
          />
          <ellipse className="polvo-agent-avatar__tongue" cx={x} cy={y + 5} rx={3.6} ry={2} />
        </g>
      );
    case "grin":
      return (
        <path
          className="polvo-agent-avatar__light polvo-agent-avatar__fill-line"
          d={`M${x - 11} ${y - 3}Q${x} ${y - 1} ${x + 11} ${y - 3}Q${x + 10} ${y + 8} ${x} ${y + 8}Q${x - 10} ${y + 8} ${x - 11} ${y - 3}Z`}
        />
      );
  }
}

/** Seeded, deterministic portrait for an agent. Same seed → same face, on every render. */
export const AgentAvatar = forwardRef<HTMLSpanElement, AgentAvatarProps>(function AgentAvatar(
  { seed, name, size = "md", className, style, ...rest },
  ref,
) {
  // useId output contains characters (":", "«") that are awkward inside url(#…)
  const clipId = `polvo-agent-avatar-${useId().replace(/[^\w-]/g, "")}`;
  const traits = agentAvatarTraits(seed);
  const shape = backgroundShape(traits);

  const fx = C + traits.faceShift * STEP;
  const eyeY = 41 + traits.eyeShift * STEP;
  const mouthY = 64 + traits.mouthShift * STEP;
  const lx = fx - EYE_GAP;
  const rx = fx + EYE_GAP;

  const palette = {
    "--polvo-agent-avatar-bg": `var(--polvo-avatar-${traits.palette}-bg)`,
    "--polvo-agent-avatar-accent": `var(--polvo-avatar-${traits.palette}-accent)`,
  } as CSSProperties;

  return (
    <span
      {...rest}
      ref={ref}
      className={cx("polvo-agent-avatar", `polvo-agent-avatar--${size}`, className)}
      style={{ ...palette, ...style }}
      role={name ? "img" : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
      data-palette={traits.palette}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <defs>
          <clipPath id={clipId}>
            <circle cx={C} cy={C} r={C} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          {traits.background === "ring" ? (
            <>
              <rect className="polvo-agent-avatar__accent" width={100} height={100} />
              <path className="polvo-agent-avatar__bg" d={blob(C, C, 41, traits.wobble, 0.05)} />
            </>
          ) : (
            <>
              <rect className="polvo-agent-avatar__bg" width={100} height={100} />
              {shape && <path className="polvo-agent-avatar__accent" d={shape} />}
            </>
          )}
          <g className="polvo-agent-avatar__face">
            <Cheeks traits={traits} eyeY={eyeY} mouthY={mouthY} lx={lx} rx={rx} />
            <Brows traits={traits} y={eyeY} lx={lx} rx={rx} />
            <Eyes traits={traits} y={eyeY} lx={lx} rx={rx} />
            <Mouth traits={traits} x={fx} y={mouthY} />
          </g>
        </g>
      </svg>
    </span>
  );
});
