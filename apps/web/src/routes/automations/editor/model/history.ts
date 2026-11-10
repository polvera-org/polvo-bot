import { useCallback, useRef, useState } from "react";

/**
 * Undo and redo over whole states. Changes that come quickly in a row under the same `key`
 * (typing in one field) count as one step, so Undo takes back a sentence, not a letter.
 */
export function useHistory<T>(initial: T) {
  const [state, setState] = useState<{ past: T[]; present: T; future: T[] }>({
    past: [],
    present: initial,
    future: [],
  });
  const last = useRef<{ key: string; at: number } | null>(null);

  const set = useCallback((next: T | ((cur: T) => T), key?: string) => {
    setState((s) => {
      const value = typeof next === "function" ? (next as (cur: T) => T)(s.present) : next;
      if (Object.is(value, s.present)) return s;
      const now = Date.now();
      const merge =
        key !== undefined &&
        last.current?.key === key &&
        now - last.current.at < 1200 &&
        s.past.length > 0;
      last.current = key === undefined ? null : { key, at: now };
      return {
        past: merge ? s.past : [...s.past, s.present].slice(-100),
        present: value,
        future: [],
      };
    });
  }, []);

  const undo = useCallback(() => {
    last.current = null;
    setState((s) =>
      s.past.length === 0
        ? s
        : {
            past: s.past.slice(0, -1),
            present: s.past[s.past.length - 1]!,
            future: [s.present, ...s.future],
          },
    );
  }, []);

  const redo = useCallback(() => {
    last.current = null;
    setState((s) =>
      s.future.length === 0
        ? s
        : { past: [...s.past, s.present], present: s.future[0]!, future: s.future.slice(1) },
    );
  }, []);

  /** Starts over from `value` with no history (after loading or saving). */
  const reset = useCallback((value: T) => {
    last.current = null;
    setState({ past: [], present: value, future: [] });
  }, []);

  return {
    value: state.present,
    set,
    undo,
    redo,
    reset,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}
