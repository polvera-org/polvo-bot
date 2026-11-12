// In-process locks (architecture 6.6). One async mutex per mirror and per memory repository; one lock
// per checkout that runs and session actions share, where actions refuse instead of queueing behind
// a run (CHAT-28).
import { WorkspaceError } from "./errors.js";

export type Release = () => void;

/** FIFO async mutex per key. */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async acquire(key: string): Promise<Release> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: Release;
    const mine = new Promise<void>((resolve) => {
      let done = false;
      release = () => {
        if (done) return;
        done = true;
        if (this.tails.get(key) === tail) this.tails.delete(key);
        resolve();
      };
    });
    const tail = prev.then(() => mine);
    this.tails.set(key, tail);
    await prev;
    return release;
  }

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire(key);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  isLocked(key: string): boolean {
    return this.tails.has(key);
  }
}

export interface LeaseOption {
  /** The function `acquireRun` returned to the run that is calling. */
  lease?: Release;
}

/**
 * Per-checkout lock. A run (one harness process per checkout) takes it for the whole run. Session
 * actions take it briefly and throw `busy` if a run holds it or waits for it.
 *
 * The function `acquireRun` returns is the run's **lease** (orchestration design 2.1, 7.1): an
 * action that passes it runs while the run holds the checkout. Leased actions are serialized per
 * key by a second mutex. Calling the lease clears the holder at once, then waits for the leased
 * actions in flight before the checkout is really released.
 */
export class CheckoutLocks {
  private readonly mutex = new KeyedMutex();
  private readonly leased = new KeyedMutex();
  private readonly runs = new Map<string, number>();
  private readonly holders = new Map<string, Release>();

  /** For the engine: hold the checkout for one harness process. Waits for actions in progress. */
  async acquireRun(key: string): Promise<Release> {
    this.runs.set(key, (this.runs.get(key) ?? 0) + 1);
    let release: Release;
    try {
      release = await this.mutex.acquire(key);
    } catch (e) {
      this.dropRun(key);
      throw e;
    }
    let done = false;
    const lease: Release = () => {
      if (done) return;
      done = true;
      // No new leased action starts from here on; the ones in flight (or queued, which re-check
      // the holder and throw `busy`) drain before the checkout is released.
      if (this.holders.get(key) === lease) this.holders.delete(key);
      const free = () => {
        this.dropRun(key);
        release();
      };
      // Nothing leased in flight: release at once, exactly as before leases existed.
      if (!this.leased.isLocked(key)) free();
      else void this.settle(key).finally(free);
    };
    this.holders.set(key, lease);
    return lease;
  }

  /**
   * The run is ending (orchestration review m1): no leased action may start from now on, though
   * the checkout stays held until the lease is called. A leased action already past its check
   * finishes; `settle` waits for it. A different holder (a later run) is left alone.
   */
  revoke(key: string, lease: Release): void {
    if (this.holders.get(key) === lease) this.holders.delete(key);
  }

  isRunning(key: string): boolean {
    return (this.runs.get(key) ?? 0) > 0;
  }

  /**
   * For session actions: refuse while a run holds or waits for the checkout, else serialize. With
   * `o.lease` (the holding run's lease) run during the run instead, one leased action at a time.
   */
  async action<T>(key: string, fn: () => Promise<T>, o: LeaseOption = {}): Promise<T> {
    if (o.lease) return this.leasedAction(key, fn, o.lease);
    if (this.isRunning(key)) throw new WorkspaceError("busy", "a run is active in this session");
    const release = await this.mutex.acquire(key);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** Resolves when no leased action runs or waits on `key`. */
  settle(key: string): Promise<void> {
    return this.leased.run(key, async () => {});
  }

  private async leasedAction<T>(key: string, fn: () => Promise<T>, lease: Release): Promise<T> {
    if (this.holders.get(key) !== lease)
      throw new WorkspaceError("busy", "the lease does not hold this checkout");
    const release = await this.leased.acquire(key);
    try {
      // The run may have ended while this call waited behind another leased action.
      if (this.holders.get(key) !== lease)
        throw new WorkspaceError("busy", "the run ended while the action waited");
      return await fn();
    } finally {
      release();
    }
  }

  private dropRun(key: string): void {
    const n = (this.runs.get(key) ?? 1) - 1;
    if (n <= 0) this.runs.delete(key);
    else this.runs.set(key, n);
  }
}
