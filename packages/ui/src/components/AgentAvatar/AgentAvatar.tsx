import { forwardRef, useId, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import {
  agentAvatarDetail,
  octopusGeometry,
  type AgentAvatarDetail,
  type ArmShape,
  type EyeShape,
  type MouthShape,
} from "./geometry.js";
import { agentAvatarTraits } from "./traits.js";

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
/** `working` runs a small busy loop (faster sway, a bob) for an agent that is running. */
export type AgentAvatarState = "idle" | "working";

export interface AgentAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Drives every trait. Pass `avatarSeed ?? name`; empty falls back to a fixed seed. */
  seed: string;
  /** Accessible name. Without it the avatar is decorative (`aria-hidden`). */
  name?: string;
  /** Named size, or a pixel size (square). */
  size?: AgentAvatarSize | number;
  /** Idle life: an occasional blink and a slow arm sway. Off by default (dense lists). */
  animated?: boolean;
  /** `working` animates even when `animated` is off. Motion always stops under reduced motion. */
  state?: AgentAvatarState;
  /** Level of detail. Default: picked from `size` (≤26px tiny, ≤52px small, else full). */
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
      )}
      style={style}
      d={arm.d}
    />
  );
}

function Eye({ eye }: { eye: EyeShape }) {
  const origin = { transformOrigin: `${eye.cx}px ${eye.cy}px` };
  switch (eye.kind) {
    case "ellipse":
      return (
        <g className="polvo-agent-avatar__eye" style={origin}>
          <ellipse
            className="polvo-agent-avatar__face"
            cx={eye.cx}
            cy={eye.cy}
            rx={eye.rx}
            ry={eye.ry}
          />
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
    case "fill":
      return (
        <g className="polvo-agent-avatar__eye" style={origin}>
          <path className="polvo-agent-avatar__face" d={eye.d} />
        </g>
      );
    case "stroke":
      // closed (happy) eyes don't blink
      return (
        <g className="polvo-agent-avatar__eye polvo-agent-avatar__eye--closed">
          <path className="polvo-agent-avatar__line" d={eye.d} strokeWidth={eye.width} />
        </g>
      );
  }
}

function Mouth({ mouth }: { mouth: MouthShape }): ReactNode {
  switch (mouth.kind) {
    case "stroke":
      return (
        <path
          className="polvo-agent-avatar__line polvo-agent-avatar__mouth"
          d={mouth.d}
          strokeWidth={mouth.width}
        />
      );
    case "fill":
      return <path className="polvo-agent-avatar__face polvo-agent-avatar__mouth" d={mouth.d} />;
    case "ellipse":
      return (
        <ellipse
          className="polvo-agent-avatar__face polvo-agent-avatar__mouth"
          cx={mouth.cx}
          cy={mouth.cy}
          rx={mouth.rx}
          ry={mouth.ry}
        />
      );
  }
}

/**
 * Seeded, deterministic octopus for an agent: a plain relative of polvera (never the hat or the
 * glasses). Same seed → same octopus, on every render.
 */
export const AgentAvatar = forwardRef<HTMLSpanElement, AgentAvatarProps>(function AgentAvatar(
  { seed, name, size = "md", animated = false, state = "idle", detail, className, style, ...rest },
  ref,
) {
  // useId output contains characters (":", "«") that are awkward inside url(#…)
  const clipId = `polvo-agent-avatar-${useId().replace(/[^\w-]/g, "")}`;
  const traits = agentAvatarTraits(seed);
  const px = typeof size === "number" ? size : SIZE_PX[size];
  const geo = octopusGeometry(traits, detail ?? agentAvatarDetail(px));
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
        state === "working" && "polvo-agent-avatar--working",
        className,
      )}
      style={{ ...vars, ...style }}
      role={name ? "img" : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
      data-palette={p}
      data-detail={geo.detail}
      data-state={state}
    >
      <svg viewBox={`${x} ${y} ${vb} ${vb}`} aria-hidden="true" focusable="false">
        {geo.marking && (
          <defs>
            <clipPath id={clipId}>
              <path d={geo.mantle} />
            </clipPath>
          </defs>
        )}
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
          {geo.mouth && <Mouth mouth={geo.mouth} />}
        </g>
      </svg>
    </span>
  );
});
