// The slow-model guard (voice calls plan §6, "What the timeout really does"). ElevenLabs waits
// `cascade_timeout_seconds` (15) for the reply's first words; only text stops that clock, not the
// stream's opening events. When it runs out, ElevenLabs drops the request and sends it again, and
// after three tries it ends the call. So if the model has said nothing a while after the request,
// the talker says one fixed line itself and ends the turn, well inside that limit. Once text has
// started it keeps coming from the model: no filler is ever sent. `SLOW_MODEL_MS` stays well under
// `CASCADE_TIMEOUT_SECONDS` (a test holds it there).

/** How long the model may stay silent before the talker answers for it. */
export const SLOW_MODEL_MS = 8_000;
/** What the talker says then. */
export const SLOW_MODEL_LINE = "Give me a moment, something is slow on my side.";

export interface SlowGuard {
  /** The model said its first word: the guard stands down. */
  spoke(): void;
  /** The turn ended: the guard stands down. */
  stop(): void;
  /** Whether it fired. */
  readonly fired: boolean;
}

/** Calls `onSlow` once, `ms` from now, unless `spoke` or `stop` comes first. */
export function startSlowGuard(onSlow: () => void, ms = SLOW_MODEL_MS): SlowGuard {
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    onSlow();
  }, ms);
  const stop = () => clearTimeout(timer);
  return {
    spoke: stop,
    stop,
    get fired() {
      return fired;
    },
  };
}
