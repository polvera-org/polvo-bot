/**
 * The live call's way out, outside React. The shell's call provider (`layout/LiveCall.tsx`)
 * registers how to end the call this tab is on; what must end it before acting calls
 * `endLiveCall`: switching space (the hang-up still goes with the call's space), signing out (the
 * hang-up still has the session). Without a call it does nothing.
 */
let ender: (() => Promise<void>) | null = null;

/** Registers the way to end the live call; returns the way to take it back. */
export function setLiveCallEnder(fn: () => Promise<void>): () => void {
  ender = fn;
  return () => {
    if (ender === fn) ender = null;
  };
}

/** Hangs the live call up, if there is one. Settles once Polvo was told (or could not be). */
export const endLiveCall = (): Promise<void> => (ender ? ender() : Promise.resolve());
