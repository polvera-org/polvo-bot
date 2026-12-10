import {
  DEFAULT_STYLE_ID,
  followPointer,
  getStyle,
  loadedStyle,
  styleIdFor,
  usePolvoMotion,
  type CharacterHandle,
  type CharacterState,
  type CharacterStyle,
  type Emotion,
  type Look,
} from "@polvo/character";
import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";

import { cx } from "../../internal/cx.js";

export interface AgentCharacterProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /**
   * Drives the look when none is stored. Pass the seed the agent is drawn from on every screen:
   * its `avatarSeed`, which the API fills with its slug (the web app's `agentSeed`).
   */
  seed: string;
  /** Accessible name. Without it the character is decorative (`aria-hidden`). */
  name?: string;
  /** Pixel size (square). A page's CSS may override `width` and `height`; it redraws to fit. */
  size?: number;
  /** The agent's character style (`agent.characterStyle`). Null, absent, legacy or unknown: `silhouette`. */
  characterStyle?: string | null;
  /** That style's stored look (`agent.characterLook`). Ignored for `silhouette`: the seed decides. */
  characterLook?: Record<string, unknown> | null;
  /** What it is doing. */
  state?: CharacterState;
  /** A feeling shown over the state; null for none. */
  emotion?: Emotion | null;
  /** Voice loudness 0..1 while `talking`: opens the mouth. Feed it from audio, or a rhythm. */
  level?: number;
  /**
   * It notices the pointer: the eyes follow it and, in a style that has depth, come forward as it
   * nears. Off with motion off, on touch, and below 48 px. For a hero, not for lists.
   */
  alive?: boolean;
}

/**
 * The stored look when it is this style's, else the style's look for the seed. A silhouette is
 * always its seed's: the seed is the one source of how an agent looks.
 */
function lookOf(
  style: CharacterStyle,
  stored: Record<string, unknown> | null | undefined,
  seed: string,
): Look {
  if (
    style.id !== DEFAULT_STYLE_ID &&
    stored &&
    stored.style === style.id &&
    typeof stored.version === "number" &&
    typeof stored.data === "object" &&
    stored.data !== null
  )
    return stored as unknown as Look;
  return style.defaultLook(seed);
}

const ALIVE_FROM = 48;

/**
 * An agent drawn live by its character style (`@polvo/character`): `mount` into a square, the
 * state and feeling set as they change. For the one place a character is the centre of attention;
 * lists use `AgentAvatar`, which draws the still picture.
 */
export const AgentCharacter = forwardRef<HTMLSpanElement, AgentCharacterProps>(
  function AgentCharacter(
    {
      seed,
      name,
      size = 96,
      characterStyle,
      characterLook,
      state = "idle",
      emotion = null,
      level = 0,
      alive = false,
      className,
      style,
      ...rest
    },
    ref,
  ) {
    const box = useRef<HTMLSpanElement | null>(null);
    const [handle, setHandle] = useState<CharacterHandle | null>(null);
    const [drawnWith, setDrawnWith] = useState<string | null>(null);
    const motion = usePolvoMotion();
    const lookKey = characterLook ? JSON.stringify(characterLook) : "";
    const latest = useRef({ characterLook, state, emotion });
    useLayoutEffect(() => {
      latest.current = { characterLook, state, emotion };
    });

    /* a style already loaded (the default always is) mounts before paint, so nothing flickers */
    useLayoutEffect(() => {
      let mounted: CharacterHandle | null = null;
      let gone = false;
      const id = styleIdFor(characterStyle);
      const draw = (found: CharacterStyle) => {
        const el = box.current;
        if (gone || !el) return;
        const now = latest.current;
        mounted = found.mount(el, lookOf(found, now.characterLook, seed));
        mounted.setState(now.state);
        if (now.emotion) mounted.express(now.emotion, 1);
        setHandle(mounted);
        setDrawnWith(found.id);
      };
      const ready = loadedStyle(id);
      if (ready) draw(ready);
      else
        getStyle(id).then(draw, () => {
          /* the style could not load: nothing is drawn, the name still stands */
        });
      return () => {
        gone = true;
        mounted?.dispose();
        setHandle(null);
        setDrawnWith(null);
      };
    }, [characterStyle, lookKey, seed]);

    useEffect(() => {
      handle?.setState(state);
    }, [handle, state]);

    useEffect(() => {
      handle?.setLevel(level);
    }, [handle, level]);

    const shown = useRef<Emotion | null>(null);
    useEffect(() => {
      if (!handle) return;
      if (emotion) handle.express(emotion, 1);
      else if (shown.current) handle.express(shown.current, 0);
      shown.current = emotion;
    }, [handle, emotion]);

    /* CSS may size it too (a smaller hero on a phone): redraw for the size it really has */
    useEffect(() => {
      const el = box.current;
      if (!handle || !el) return;
      handle.resize();
      if (typeof ResizeObserver === "undefined") return;
      const watch = new ResizeObserver(() => handle.resize());
      watch.observe(el);
      return () => watch.disconnect();
    }, [handle, size]);

    useEffect(() => {
      const el = box.current;
      if (!alive || !motion || !handle?.attend || !el || size < ALIVE_FROM) return;
      const follow = followPointer(el, (point) => handle.attend?.(point));
      return () => {
        follow.dispose();
        handle.attend?.(null);
      };
    }, [alive, motion, handle, size]);

    return (
      <span
        {...rest}
        ref={(node) => {
          box.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        className={cx("polvo-agent-character", className)}
        style={{ ["--polvo-agent-character-size" as string]: `${size}px`, ...style }}
        role={name ? "img" : undefined}
        aria-label={name}
        aria-hidden={name ? undefined : true}
        data-style={drawnWith ?? undefined}
      />
    );
  },
);
