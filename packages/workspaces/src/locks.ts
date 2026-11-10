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

/**
 * Per-checkout lock. A run (one harness process per checkout) takes it for the whole run. Session
 * actions take it briefly and throw `busy` if a run holds it or waits for it.
 */
export class CheckoutLocks {
  private readonly mutex = new KeyedMutex();
  private readonly runs = new Map<string, number>();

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
    return () => {
      if (done) return;
      done = true;
      this.dropRun(key);
      release();
    };
  }

  isRunning(key: string): boolean {
    return (this.runs.get(key) ?? 0) > 0;
  }

  /** For session actions: refuse while a run holds or waits for the checkout, else serialize. */
  async action<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.isRunning(key)) throw new WorkspaceError("busy", "a run is active in this session");
    const release = await this.mutex.acquire(key);
    try {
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
