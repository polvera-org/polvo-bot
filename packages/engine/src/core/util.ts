// Small async helpers shared by the engine's areas.

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  readonly settled: boolean;
}

export function deferred<T>(): Deferred<T> {
  let settled = false;
  let done!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    done = resolve;
  });
  return {
    promise,
    resolve(value) {
      if (settled) return;
      settled = true;
      done(value);
    },
    get settled() {
      return settled;
    },
  };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Resolves with the promise's value, or with `fallback` after `ms` or when `signal` aborts. The
 * promise keeps running; only the wait ends.
 */
export function raceTimeout<T, F>(
  promise: Promise<T>,
  ms: number,
  fallback: F,
  signal?: AbortSignal,
): Promise<T | F> {
  if (signal?.aborted) return Promise.resolve(fallback);
  return new Promise<T | F>((resolve, reject) => {
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => finish(() => resolve(fallback));
    const timer = setTimeout(() => finish(() => resolve(fallback)), Math.max(0, ms));
    signal?.addEventListener("abort", onAbort);
    promise.then(
      (v) => finish(() => resolve(v)),
      (e: unknown) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))),
    );
  });
}

/** The first non-empty line, cut to `max` characters. */
export function firstLine(text: string | null | undefined, max = 140): string {
  const line =
    (text ?? "")
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Cuts text to `max` characters with an ellipsis. */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** Tracks background work so shutdown and tests can wait for it. */
export class Tasks {
  private readonly open = new Set<Promise<unknown>>();

  /** Runs `fn` in the background. A rejection goes to `onError` and never escapes. */
  spawn(fn: () => Promise<unknown>, onError: (err: unknown) => void): void {
    const task = (async () => {
      try {
        await fn();
      } catch (err) {
        onError(err);
      }
    })();
    this.open.add(task);
    void task.finally(() => this.open.delete(task));
  }

  get size(): number {
    return this.open.size;
  }

  /** Resolves when nothing is in flight, including work spawned meanwhile. */
  async idle(): Promise<void> {
    while (this.open.size > 0) await Promise.allSettled([...this.open]);
  }
}
