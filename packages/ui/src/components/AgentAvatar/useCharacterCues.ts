import type { CharacterState, Emotion, PolvoExpression } from "@polvo/character";
import { useCallback, useEffect, useRef, useState } from "react";

import { usePolvoMotion } from "@polvo/character";

/** An octopus-engine expression as a character style's state and feeling. */
export function expressionFeeling(expression: PolvoExpression = "idle"): {
  state: CharacterState;
  emotion: Emotion | null;
} {
  switch (expression) {
    case "thinking":
    case "listening":
    case "talking":
      return { state: expression, emotion: null };
    case "happy":
    case "hello":
    case "done":
    case "needs":
    case "failed":
    case "sleeping":
    case "working":
      return { state: "idle", emotion: expression };
    default:
      return { state: "idle", emotion: null };
  }
}

/** One spoken word's time for a silent say: a calm reading pace. */
export const SAY_WORD_MS = 280;

export interface SayOptions {
  /** End on a wave (the hello feeling): a feeling closes the mouth, so it follows the words. */
  wave?: boolean;
  /** Called as each word is mouthed, with its index. */
  onWord?: (index: number) => void;
  /** Called when the last word is done (at once with motion off). */
  onEnd?: () => void;
}

export interface CharacterCues {
  /** Spread over `AgentCharacter`: the state, feeling and voice level the cues call for now. */
  props: { state: CharacterState; emotion: Emotion | null; level: number };
  /** Mouth `text` silently, a word at a time. */
  say: (text: string, options?: SayOptions) => void;
  /** A moment of joy (the octopus's hop): `happy` for a while. */
  hop: () => void;
  /** A feeling for `seconds`. */
  emote: (emotion: Emotion, seconds: number) => void;
}

/**
 * The octopus character's cues (say, hop, emote) for any character style: what a page that once
 * drove `PolvoCharacter` by its handle drives `AgentCharacter` with. `expression` is the resting
 * face between cues. With motion off a say ends at once and nothing moves; the face stays.
 */
export function useCharacterCues(expression: PolvoExpression = "idle"): CharacterCues {
  const motion = usePolvoMotion();
  const [speaking, setSpeaking] = useState(false);
  const [level, setLevel] = useState(0);
  const [cue, setCue] = useState<Emotion | null>(null);
  const timers = useRef<number[]>([]);
  const feelingTimer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      window.clearTimeout(feelingTimer.current);
    },
    [],
  );

  const emote = useCallback((emotion: Emotion, seconds: number) => {
    window.clearTimeout(feelingTimer.current);
    setCue(emotion);
    feelingTimer.current = window.setTimeout(() => setCue(null), seconds * 1000);
  }, []);

  const say = useCallback(
    (text: string, o: SayOptions = {}) => {
      timers.current.forEach((t) => window.clearTimeout(t));
      timers.current = [];
      const words = text.split(/\s+/).filter(Boolean);
      if (!motion || words.length === 0) {
        o.onEnd?.();
        return;
      }
      setSpeaking(true);
      words.forEach((word, i) => {
        timers.current.push(
          window.setTimeout(() => {
            o.onWord?.(i);
            setLevel(0.35 + Math.min(0.5, word.length / 14));
          }, i * SAY_WORD_MS),
          window.setTimeout(() => setLevel(0.08), i * SAY_WORD_MS + SAY_WORD_MS * 0.6),
        );
      });
      timers.current.push(
        window.setTimeout(() => {
          setSpeaking(false);
          setLevel(0);
          if (o.wave) emote("hello", 1.6);
          o.onEnd?.();
        }, words.length * SAY_WORD_MS),
      );
    },
    [motion, emote],
  );

  const hop = useCallback(() => emote("happy", 1.4), [emote]);

  const resting = expressionFeeling(expression);
  return {
    props: {
      state: speaking ? "talking" : resting.state,
      /* a feeling closes the mouth: while it speaks only a hop shows over the words */
      emotion: speaking ? (cue === "happy" ? cue : null) : (cue ?? resting.emotion),
      level: speaking ? level : 0,
    },
    say,
    hop,
    emote,
  };
}
