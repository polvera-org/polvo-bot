import {
  getStyle,
  usePrefersReducedMotion,
  type CharacterHandle,
  type CharacterState,
  type CharacterStyle,
  type Look,
} from "@polvo/character";
import { useEffect, useRef, useState } from "react";

import type { CallAgent } from "../../api";

/** The agent's stored look when it belongs to this style, else the style's look for its seed. */
export function lookFor(style: CharacterStyle, agent: CallAgent): Look {
  const stored = agent.characterLook;
  if (
    stored &&
    stored.style === style.id &&
    typeof stored.version === "number" &&
    typeof stored.data === "object" &&
    stored.data !== null
  )
    return stored as unknown as Look;
  return style.defaultLook(agent.avatarSeed?.trim() || agent.name.trim() || "agent");
}

/**
 * The agent, large, drawn live by its character style (`@polvo/character`). `state` is set as it
 * changes; `level` (the agent's voice, 0 to 1) is read every animation frame for the mouth, except
 * under "reduce motion", where the style holds still poses anyway.
 */
export function CallCharacter({
  agent,
  state,
  level,
}: {
  agent: CallAgent;
  state: CharacterState;
  level: () => number;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<CharacterHandle | null>(null);
  const reduced = usePrefersReducedMotion();
  const levelNow = useRef(level);
  const agentNow = useRef(agent);
  useEffect(() => {
    levelNow.current = level;
    agentNow.current = agent;
  });

  const { id, characterStyle } = agent;
  useEffect(() => {
    let mounted: CharacterHandle | null = null;
    let gone = false;
    getStyle(characterStyle ?? undefined).then(
      (style) => {
        if (gone || !el.current) return;
        mounted = style.mount(el.current, lookFor(style, agentNow.current));
        setHandle(mounted);
      },
      (err: unknown) => console.warn("[call] the character could not be drawn:", err),
    );
    return () => {
      gone = true;
      mounted?.dispose();
      setHandle(null);
    };
  }, [id, characterStyle]);

  useEffect(() => {
    handle?.setState(state);
  }, [handle, state]);

  useEffect(() => {
    if (!handle) return;
    const onResize = () => handle.resize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [handle]);

  useEffect(() => {
    if (!handle || reduced) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      handle.setLevel(levelNow.current());
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      handle.setLevel(0);
    };
  }, [handle, reduced]);

  return (
    <div
      ref={el}
      className="call-character"
      role="img"
      aria-label={agent.name}
      data-testid="call-character"
      data-state={state}
    />
  );
}
