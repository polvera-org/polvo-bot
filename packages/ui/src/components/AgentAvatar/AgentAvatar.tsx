import { PolvoParts, polvoStillFrame, usePolvoMotion, type PolvoSpec } from "@polvo/character";
import { forwardRef, useMemo, type CSSProperties, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { PolvoCharacter } from "../PolvoCharacter/PolvoCharacter.js";
import { useCharacterStyle, useStyleLook } from "./useCharacterStyle.js";
import {
  agentAvatarDetail,
  agentAvatarExpression,
  agentAvatarSpec,
  type AgentAvatarDetail,
  type AgentAvatarMood,
  type AgentAvatarState,
  type PolvoPresetId,
} from "./traits.js";

export type { AgentAvatarMood, AgentAvatarState } from "./traits.js";

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

export interface AgentAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Drives the whole look. Pass `avatarSeed ?? name`; empty is Polvo itself. */
  seed: string;
  /** Accessible name. Without it the avatar is decorative (`aria-hidden`). */
  name?: string;
  /** Named size, or a pixel size (square). */
  size?: AgentAvatarSize | number;
  /**
   * Breathing, blinking and the motion of a state. Default: on from 45px up, off below, so a
   * list of small avatars stays still. Always off under "reduce motion"; the face, the pose and
   * the glyph of the state stay.
   */
  animated?: boolean;
  /**
   * What the agent is doing: `idle`, `thinking`, `working`, `needs-you`, `done`, `failed`,
   * `sleeping` or `talking`. Each is a face, a pose and a glyph beside the head (no glyph at
   * 28px and under; only needs-you, done and failed keep one up to 44px).
   */
  state?: AgentAvatarState;
  /** Resting-face override while `idle` (the other states take precedence). */
  mood?: AgentAvatarMood;
  /** Level of detail. Default: picked from `size` (≤28px tiny, ≤44px small, ≤79px mid, else full). */
  detail?: AgentAvatarDetail;
  /** Override what the seed draws: a preset (`"polvo"` for the main agent) or parts of a spec. */
  look?: PolvoPresetId | Partial<PolvoSpec>;
  /**
   * The agent's character style (`agent.characterStyle`). Null, absent or `polvo`: the octopus,
   * as always. Another style draws its still picture (`avatar()`): no state, mood or motion. A
   * style that loads on first use shows the octopus until it has loaded, and if it cannot.
   */
  characterStyle?: string | null;
  /** That style's stored look (`agent.characterLook`); null or another style's: from the seed. */
  characterLook?: Record<string, unknown> | null;
}

const SIZE_PX: Record<AgentAvatarSize, number> = {
  xs: 20,
  sm: 24,
  md: 32,
  lg: 40,
  xl: 96,
  "2xl": 128,
};

/** Up to this size an avatar is a list item, and stays still unless asked to move. */
const STILL_UP_TO = 44;

/**
 * An agent, drawn by the Polvo character engine: Polvo's grammar with the agent's own crayon,
 * head and accessory. Same seed → same agent, on every render and every screen.
 */
export const AgentAvatar = forwardRef<HTMLSpanElement, AgentAvatarProps>(function AgentAvatar(
  {
    seed,
    name,
    size = "md",
    animated,
    state = "idle",
    mood,
    detail,
    look,
    characterStyle,
    characterLook,
    className,
    style,
    ...rest
  },
  ref,
) {
  const px = typeof size === "number" ? size : SIZE_PX[size];
  const tier = detail ?? agentAvatarDetail(px);
  const expression = agentAvatarExpression(state, mood);
  /* callers pass a fresh `look` object each render; only a real change of look counts */
  const lookKey = typeof look === "string" ? look : JSON.stringify(look ?? null);
  const spec = useMemo(
    () => agentAvatarSpec(seed, look),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `lookKey` stands for `look`
    [seed, lookKey],
  );
  const motion = usePolvoMotion();
  const moving = (animated ?? px > STILL_UP_TO) && motion;
  const still = useMemo(
    () => (moving ? null : polvoStillFrame(spec, tier, expression)),
    [moving, spec, tier, expression],
  );

  const styled = useCharacterStyle(characterStyle);
  const styledLook = useStyleLook(styled, characterLook, seed);
  const picture = useMemo(
    () => (styled && styledLook ? styled.avatar(styledLook, px) : null),
    [styled, styledLook, px],
  );

  const box: CSSProperties | undefined =
    typeof size === "number" ? { width: size, height: size } : undefined;

  return (
    <span
      {...rest}
      ref={ref}
      className={cx(
        "polvo-agent-avatar",
        typeof size === "string" && `polvo-agent-avatar--${size}`,
        moving && "polvo-agent-avatar--animated",
        state !== "idle" && `polvo-agent-avatar--${state}`,
        className,
      )}
      style={{ ...box, ...style }}
      role={name ? "img" : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
      data-color={spec.color}
      data-detail={tier}
      data-state={state}
      data-expression={expression}
      data-mood={mood}
      data-style={picture ? styled?.id : undefined}
    >
      {picture ? (
        picture.kind === "image" ? (
          <img
            className="polvo-agent-avatar__picture"
            src={picture.url}
            width={px}
            height={px}
            alt=""
            draggable={false}
          />
        ) : (
          // The style builds this markup from numbers and token names only.
          <span
            className="polvo-agent-avatar__picture"
            dangerouslySetInnerHTML={{ __html: picture.markup }}
          />
        )
      ) : still ? (
        <svg
          className="polvo-character"
          viewBox="0 0 100 100"
          aria-hidden="true"
          focusable="false"
          data-expression={expression}
          data-tier={tier}
        >
          <PolvoParts frame={still} />
        </svg>
      ) : (
        <PolvoCharacter
          spec={spec}
          size={px}
          detail={tier}
          expression={expression}
          label=""
          focusable="false"
        />
      )}
    </span>
  );
});
