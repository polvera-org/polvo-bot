// What every stage works with.
import { errorMessage } from "@polvo/base";
import type { Logger, SpaceRef } from "@polvo/kernel";

import type { Clients } from "../clients/types.js";
import type { ResearchConfig } from "../config.js";
import type { Meter } from "../spend.js";
import type { Store } from "../store/db.js";

export type Counts = Record<string, number>;

export interface StageEnv {
  space: SpaceRef;
  config: ResearchConfig;
  clients: Clients;
  meter: Meter;
  store: Store;
  signal: AbortSignal;
  now: () => Date;
  log: Logger;
  /** The tool call's idempotency key, passed on to providers that take one. */
  idempotencyKey: string;
}

/** Typical cost of one paid call, whole micro-USD. Used for budget checks; the billed cost is recorded. */
export const ESTIMATE = {
  /** Perplexity Sonar search through OpenRouter. */
  sonar: 30_000,
  /** One DeepAPI scrape. */
  deepapi: 20_000,
  /** One enrichment batch of ten items. */
  enrichBatch: 3_000,
  /** One "same story?" check. */
  sameStory: 300,
  /** One dossier. */
  dossier: 20_000,
} as const;

/** Upper bound sent to providers that accept one (DeepAPI `maxCostMicrousd`). */
export const DEEPAPI_MAX_MICROUSD = 100_000;

/** The error's message, at most 500 characters: what a stored result or a model is told. */
export const shortError = (err: unknown): string => errorMessage(err).slice(0, 500);

export const add = (counts: Counts, key: string, n = 1) => {
  counts[key] = (counts[key] ?? 0) + n;
};

/** A signal that fires on the parent or after `ms`. */
export const box = (signal: AbortSignal, ms: number): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)]);

/** Local calendar day (`YYYY-MM-DD`) and hour of `at` in a time zone. */
export function localTime(
  at: Date,
  timeZone: string,
): { day: string; hour: number; minute: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** The instant local midnight began on `at`'s local day (offset taken at `at`). */
export function localDayStart(at: Date, timeZone: string): Date {
  const { day, hour, minute } = localTime(at, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const localAsUtc = Date.parse(`${day}T${pad(hour)}:${pad(minute)}:00Z`);
  const offset = localAsUtc - (at.getTime() - (at.getTime() % 60_000));
  return new Date(Date.parse(`${day}T00:00:00Z`) - offset);
}
