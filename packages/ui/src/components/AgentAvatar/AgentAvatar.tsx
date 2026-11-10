import { forwardRef, useId, type CSSProperties, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import {
  agentAvatarDetail,
  octopusGeometry,
  type AgentAvatarDetail,
  type ArmShape,
  type EyeShape,
  type FacePart,
} from "./geometry.js";
import {
  agentAvatarFace,
  agentAvatarTraits,
  type AgentAvatarMood,
  type AgentAvatarState,
} from "./traits.js";

export type { AgentAvatarMood, AgentAvatarState } from "./traits.js";

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

export interface AgentAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Drives every trait. Pass `avatarSeed ?? name`; empty falls back to a fixed seed. */
  seed: string;
  /** Accessible name. Without it the avatar is decorative (`aria-hidden`). */
  name?: string;
  /** Named size, or a pixel size (square). */
  size?: AgentAvatarSize | number;
  /** Idle life: an occasional blink and a slow arm sway. Off by default (dense lists). */
  animated?: boolean;
  /**
   * What the agent is doing; each state has its own face and pose. `working`: eyes narrowed on
   * the task, busy arms. `waiting` (for your approval): looking up with a hand raised. `error`:
   * crossed eyes, a frown and a lean. State motion runs even with `animated` off and always stops
   * under reduced motion; the face and pose stay.
   */
  state?: AgentAvatarState;
  /** Resting-face override while `idle` (the other states take precedence). */
  mood?: AgentAvatarMood;
  /** Level of detail. Default: picked from `size` (≤28px tiny, ≤52px small, else full). */
  detail?: AgentAvatarDetail;
}

const SIZE_PX: Record<AgentAvatarSize, number> = {
  xs: 20,
  sm: 24,
  md: 32,
  lg: 40,
  xl: 96,
  "2xl": 128,
};

/** Seconds; one blink cycle. The seeded phase offsets it so a list never blinks in unison. */
const BLINK_PERIOD = 6;

function Arm({ arm, index, back }: { arm: ArmShape; index: number; back?: boolean }) {
  const style = {
    transformOrigin: `${arm.root[0]}px ${arm.root[1]}px`,
    "--polvo-agent-avatar-arm-delay": `${-index * 0.55}s`,
  } as CSSProperties;
  return (
    <path
      className={cx(
        "polvo-agent-avatar__arm",
        back ? "polvo-agent-avatar__back" : "polvo-agent-avatar__body",
        index % 2 === 1 && "polvo-agent-avatar__arm--alt",
        arm.raised && "polvo-agent-avatar__arm--raised",
      )}
      style={style}
      d={arm.d}
    />
  );
}

function Part({ part, className }: { part: FacePart; className?: string }) {
  switch (part.kind) {
    case "ellipse":
      return (
        <ellipse
          className={cx("polvo-agent-avatar__face", className)}
          cx={part.cx}
          cy={part.cy}
          rx={part.rx}
          ry={part.ry}
        />
      );
    case "fill":
      return <path className={cx("polvo-agent-avatar__face", className)} d={part.d} />;
    case "stroke":
      return (
        <path
          className={cx("polvo-agent-avatar__line", className)}
          d={part.d}
          strokeWidth={part.width}
        />
      );
  }
}

function Eye({ eye }: { eye: EyeShape }) {
  return (
    <g
      className={cx(
        "polvo-agent-avatar__eye",
        // only open eyes blink
        eye.open ? "polvo-agent-avatar__eye--open" : "polvo-agent-avatar__eye--closed",
      )}
      style={{ transformOrigin: `${eye.cx}px ${eye.cy}px` }}
      data-eye={eye.shape}
    >
      {eye.parts.map((part, i) => (
        <Part key={i} part={part} />
      ))}
      {eye.glint && (
        <circle
          className="polvo-agent-avatar__glint"
          cx={eye.glint.cx}
          cy={eye.glint.cy}
          r={eye.glint.r}
        />
      )}
    </g>
  );
}

/**
 * Seeded, deterministic octopus for an agent: a plain relative of polvera (never the hat or the
 * glasses). Same seed → same octopus, on every render.
 */
export const AgentAvatar = forwardRef<HTMLSpanElement, AgentAvatarProps>(function AgentAvatar(
  {
    seed,
    name,
    size = "md",
    animated = false,
    state = "idle",
    mood,
    detail,
    className,
    style,
    ...rest
  },
  ref,
) {
  // useId output contains characters (":", "«") that are awkward inside url(#…)
  const clipId = `polvo-agent-avatar-${useId().replace(/[^\w-]/g, "")}`;
  const traits = agentAvatarTraits(seed);
  const px = typeof size === "number" ? size : SIZE_PX[size];
  const face = agentAvatarFace(traits, state, mood);
  const geo = octopusGeometry(traits, detail ?? agentAvatarDetail(px), face);
  const { x, y, size: vb } = geo.viewBox;
  const p = traits.palette;

  const vars = {
    "--polvo-agent-avatar-body": `var(--polvo-avatar-${p}-body)`,
    "--polvo-agent-avatar-back": `var(--polvo-avatar-${p}-back)`,
    "--polvo-agent-avatar-mark": `var(--polvo-avatar-${p}-mark)`,
    "--polvo-agent-avatar-face": `var(--polvo-avatar-${p}-face)`,
    "--polvo-agent-avatar-delay": `${(-traits.phase * BLINK_PERIOD).toFixed(2)}s`,
    ...(typeof size === "number" ? { width: size, height: size } : null),
  } as CSSProperties;

  return (
    <span
      {...rest}
      ref={ref}
      className={cx(
        "polvo-agent-avatar",
        typeof size === "string" && `polvo-agent-avatar--${size}`,
        animated && "polvo-agent-avatar--animated",
        state !== "idle" && `polvo-agent-avatar--${state}`,
        className,
      )}
      style={{ ...vars, ...style }}
      role={name ? "img" : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
      data-palette={p}
      data-detail={geo.detail}
      data-state={state}
      data-mood={mood}
    >
      <svg viewBox={`${x} ${y} ${vb} ${vb}`} aria-hidden="true" focusable="false">
        {geo.marking && (
          <defs>
            <clipPath id={clipId}>
              <path d={geo.mantle} />
            </clipPath>
          </defs>
        )}
        <g
          className="polvo-agent-avatar__pose"
          transform={geo.tilt ? `rotate(${geo.tilt} ${geo.pivot[0]} ${geo.pivot[1]})` : undefined}
        >
          <g className="polvo-agent-avatar__figure">
            {geo.backArms.map((arm, i) => (
              <Arm key={`b${i}`} arm={arm} index={i} back />
            ))}
            <path className="polvo-agent-avatar__body polvo-agent-avatar__mantle" d={geo.mantle} />
            {geo.marking && (
              <g className="polvo-agent-avatar__marking" clipPath={`url(#${clipId})`}>
                {geo.marking.kind === "circle" ? (
                  <circle
                    className="polvo-agent-avatar__mark"
                    cx={geo.marking.cx}
                    cy={geo.marking.cy}
                    r={geo.marking.r}
                  />
                ) : (
                  <path className="polvo-agent-avatar__mark" d={geo.marking.d} />
                )}
              </g>
            )}
            {geo.frontArms.map((arm, i) => (
              <Arm key={`f${i}`} arm={arm} index={i} />
            ))}
            <g className="polvo-agent-avatar__eyes">
              {geo.eyes.map((eye, i) => (
                <Eye key={i} eye={eye} />
              ))}
            </g>
            <Part part={geo.mouth.part} className="polvo-agent-avatar__mouth" />
          </g>
        </g>
      </svg>
    </span>
  );
});
