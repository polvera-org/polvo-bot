import {
  silhouetteSpecOfLook,
  silhouetteStyle,
  styleIdFor,
  usePolvoMotion,
  type CharacterState,
  type Emotion,
  type Look,
  type PolvoSpec,
} from "@polvo/character";
import { forwardRef, useMemo, type CSSProperties, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { AgentCharacter } from "./AgentCharacter.js";
import { useCharacterStyle, useStyleLook } from "./useCharacterStyle.js";
import {
  agentAvatarDetail,
  agentAvatarExpression,
  agentAvatarSeed,
  type AgentAvatarDetail,
  type AgentAvatarMood,
  type AgentAvatarState,
  type PolvoPresetId,
} from "./traits.js";

export type { AgentAvatarMood, AgentAvatarState } from "./traits.js";

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

export interface AgentAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /**
   * Drives the whole look. Pass the agent's `avatarSeed` (the API fills it with the agent's slug
   * when none was chosen). It is normalised, so "Mila" and "mila" are one agent; empty or `polvo`
   * is Polvo itself, the lagoon octopus.
   */
  seed: string;
  /** Accessible name. Without it the avatar is decorative (`aria-hidden`). */
  name?: string;
  /** Named size, or a pixel size (square). */
  size?: AgentAvatarSize | number;
  /**
   * Live (`AgentCharacter`): it blinks, bobs and shows its state moving. Off unless passed, since
   * each live character runs its own animation loop: pass it where one character is the focus
   * (an editor or profile hero), and in a list only while that agent is busy (not idle or
   * sleeping). Always off under "reduce motion"; the face of the state stays.
   */
  animated?: boolean;
  /**
   * Live and attentive: like `animated`, and the eyes follow the pointer (`AgentCharacter`
   * `alive`; off under "reduce motion", on touch and below 48px). All live characters share one
   * pointer listener, so a grid of them is cheap.
   */
  alive?: boolean;
  /**
   * What the agent is doing: `idle`, `thinking`, `working`, `needs-you`, `done`, `failed`,
   * `sleeping` or `talking`. Each is a face; above 28px `needs-you`, `done` and `failed` also get a
   * badge (lime, a check, flame). `working` gets a turning ring in the working colour at every
   * size (a whole, still ring under "reduce motion").
   */
  state?: AgentAvatarState;
  /** Resting-face override while `idle` (the other states take precedence). */
  mood?: AgentAvatarMood;
  /** Kept for callers of the octopus engine's tiers; written as `data-detail` only. */
  detail?: AgentAvatarDetail;
  /**
   * Override what the seed draws: `"polvo"` for Polvo itself, or a bundled team preset id
   * (`scout`, `quill`, ...). Parts of an octopus spec are no longer drawn.
   */
  look?: PolvoPresetId | Partial<PolvoSpec>;
  /**
   * The agent's character style (`agent.characterStyle`). Null, absent, `polvo`, `dither` or one
   * this build does not have: the default, `silhouette`. Another registered style draws its own
   * still picture (and the silhouette while it loads, or if it cannot).
   */
  characterStyle?: string | null;
  /** That style's stored look. Ignored for `silhouette`: the seed is the one source of the look. */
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

/** Up to this size no badge: the face carries the state. */
const BADGE_FROM = 29;

type Badge = "needs" | "done" | "failed";

/** An avatar state as the style contract's state and feeling. */
export function agentAvatarFeeling(
  state: AgentAvatarState = "idle",
  mood?: AgentAvatarMood,
): { state: CharacterState; emotion: Emotion | null } {
  switch (state) {
    case "thinking":
    case "talking":
      return { state, emotion: null };
    case "working":
    case "done":
    case "sleeping":
      return { state: "idle", emotion: state };
    case "needs-you":
    case "waiting":
      return { state: "idle", emotion: "needs" };
    case "failed":
    case "error":
      return { state: "idle", emotion: "failed" };
    default:
      if (mood === "happy" || mood === "playful") return { state: "idle", emotion: "happy" };
      if (mood === "sleepy") return { state: "idle", emotion: "sleeping" };
      if (mood === "surprised") return { state: "listening", emotion: null };
      return { state: "idle", emotion: null };
  }
}

const BADGE_OF: Partial<Record<AgentAvatarState, Badge>> = {
  "needs-you": "needs",
  waiting: "needs",
  done: "done",
  failed: "failed",
  error: "failed",
};

/** The state's badge, drawn over the top right of the picture with the kit's character tokens. */
function StateBadge({ badge }: { badge: Badge }) {
  return (
    <svg className="polvo-agent-avatar__badge" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-badge={badge}>
      {badge === "needs" ? (
        <>
          <circle cx="12" cy="12" r="10" style={{ fill: "var(--polvo-char-lime)", stroke: "var(--polvo-char-lime-rim)" }} strokeWidth="2" />
          <path d="M12 7v6M12 17v0.01" style={{ stroke: "var(--polvo-char-ink)" }} strokeWidth="3" strokeLinecap="round" />
        </>
      ) : badge === "failed" ? (
        <>
          <circle cx="12" cy="12" r="10" style={{ fill: "var(--polvo-char-flame)" }} />
          <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" style={{ stroke: "var(--polvo-char-ink)" }} strokeWidth="2.6" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="10" style={{ fill: "var(--polvo-char-bg)", stroke: "var(--polvo-char-fg)" }} strokeWidth="2" />
          <path d="M7.5 12.5l3 3 6-6.5" style={{ fill: "none", stroke: "var(--polvo-char-fg)" }} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}

/**
 * The working ring, behind the drawing: a turning arc in the working colour, so a busy agent reads
 * at a glance next to an idle one. A whole, still ring when motion is off.
 */
function WorkingRing({ turning }: { turning: boolean }) {
  return (
    <span className="polvo-agent-avatar__working" aria-hidden="true" data-motion={turning ? "turning" : "still"} />
  );
}

/**
 * An agent, drawn in its character style: by default a familiar flat silhouette in one muted
 * colour with the ink face every agent shares (`@polvo/character`'s `silhouette`). Same seed →
 * same agent, on every render and every screen.
 */
export const AgentAvatar = forwardRef<HTMLSpanElement, AgentAvatarProps>(function AgentAvatar(
  {
    seed,
    name,
    size = "md",
    animated,
    alive,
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
  const drawSeed = agentAvatarSeed(seed, look);
  const feeling = agentAvatarFeeling(state, mood);
  const motion = usePolvoMotion();
  const moving = (animated === true || alive === true) && motion;

  const styleId = styleIdFor(characterStyle);
  const loaded = useCharacterStyle(styleId);
  const drawWith = loaded ?? silhouetteStyle;
  /* the seed is the one source of a silhouette: a stored look counts only for another style */
  const own = drawWith.id === silhouetteStyle.id ? null : characterLook;
  const drawLook = useStyleLook(drawWith, own, drawSeed) as Look;
  const spec = useMemo(
    () => (drawWith.id === silhouetteStyle.id ? silhouetteSpecOfLook(drawLook) : null),
    [drawWith, drawLook],
  );
  const picture = useMemo(
    () => (moving ? null : drawWith.avatar(drawLook, px, feeling)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `feeling` is derived from these
    [moving, drawWith, drawLook, px, feeling.state, feeling.emotion],
  );
  const badge = px >= BADGE_FROM ? BADGE_OF[state] : undefined;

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
      data-color={spec?.color}
      data-shape={spec?.shape}
      data-detail={tier}
      data-state={state}
      data-expression={expression}
      data-mood={mood}
      data-style={drawWith.id}
    >
      {moving ? (
        <AgentCharacter
          className="polvo-agent-avatar__picture"
          seed={drawSeed}
          characterStyle={drawWith.id}
          characterLook={own}
          size={px}
          alive={alive}
          state={feeling.state}
          emotion={feeling.emotion}
        />
      ) : picture?.kind === "image" ? (
        <img
          className="polvo-agent-avatar__picture"
          src={picture.url}
          width={px}
          height={px}
          alt=""
          draggable={false}
        />
      ) : picture ? (
        // The style builds this markup from numbers and token names only.
        <span
          className="polvo-agent-avatar__picture"
          dangerouslySetInnerHTML={{ __html: picture.markup }}
        />
      ) : null}
      {state === "working" ? <WorkingRing turning={motion} /> : null}
      {badge ? <StateBadge badge={badge} /> : null}
    </span>
  );
});
