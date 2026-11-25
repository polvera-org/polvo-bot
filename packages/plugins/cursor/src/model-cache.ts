// The live model list, kept in memory. `models()` runs on every run start and picker load, and
// listing spawns the CLI and asks Cursor's backend, so a list is kept for an hour; a failed listing
// (the curated fallback) is retried sooner. Concurrent callers share one listing. A stale list is
// answered at once while a new one is fetched, and a caller with no list at all waits only a few
// seconds (the API bounds `harness.models` at 10s) before getting the curated list.
import type { HarnessModel } from "@polvo/kernel";

import { CURSOR_MODELS } from "./models.js";

export const MODEL_LIST_TTL_MS = 60 * 60 * 1000;
export const MODEL_LIST_RETRY_MS = 5 * 60 * 1000;
/** Under the API's 10s deadline for `harness.models`. */
export const MODEL_LIST_WAIT_MS = 8_000;

export interface ModelCache {
  /** The list: fresh, else stale while a new one is fetched, else curated after a wait. Never rejects. */
  get(): Promise<HarnessModel[]>;
  /**
   * Whether the account offers `id`: true or false from a live list, null when only the curated
   * list is known (the CLI could not list), so nothing is refused on a guess.
   */
  known(id: string): Promise<boolean | null>;
  /** Mark the list stale: the next `get` lists again (health checked). */
  invalidate(): void;
}

/**
 * `load` answers the merged live list, or null when the CLI could not list. Copies go out, so a
 * caller cannot change what the next caller sees.
 */
export function createModelCache(o: {
  load: () => Promise<HarnessModel[] | null>;
  ttlMs?: number;
  retryMs?: number;
  waitMs?: number;
  now?: () => number;
}): ModelCache {
  const now = o.now ?? Date.now;
  let entry: { models: HarnessModel[]; until: number; live: boolean } | null = null;
  let inFlight: Promise<HarnessModel[]> | null = null;
  let generation = 0;
  const copy = (ms: HarnessModel[]) => ms.map((m) => ({ ...m }));

  async function list(gen: number): Promise<HarnessModel[]> {
    const live = await Promise.resolve()
      .then(o.load)
      .catch(() => null); // ignore: no live list means the curated one, tried again after retryMs
    const ok = live !== null && live.length > 0;
    const models = live && ok ? live : CURSOR_MODELS;
    // A listing started before an invalidate does not overwrite what comes after it.
    if (gen === generation)
      entry = {
        models: copy(models),
        live: ok,
        until: now() + (ok ? (o.ttlMs ?? MODEL_LIST_TTL_MS) : (o.retryMs ?? MODEL_LIST_RETRY_MS)),
      };
    return models;
  }

  function start(): Promise<HarnessModel[]> {
    if (!inFlight) {
      const p: Promise<HarnessModel[]> = list(generation).finally(() => {
        if (inFlight === p) inFlight = null;
      });
      inFlight = p;
    }
    return inFlight;
  }

  async function get(): Promise<HarnessModel[]> {
    if (entry && now() < entry.until) return copy(entry.models);
    const pending = start();
    if (entry) return copy(entry.models);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<HarnessModel[]>((resolve) => {
      timer = setTimeout(() => resolve(CURSOR_MODELS), o.waitMs ?? MODEL_LIST_WAIT_MS);
    });
    try {
      return copy(await Promise.race([pending, waited]));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get,
    async known(id) {
      await get();
      if (!entry?.live) return null;
      return entry.models.some((m) => m.id === id);
    },
    invalidate() {
      generation++;
      inFlight = null;
      if (entry) entry.until = 0;
    },
  };
}
