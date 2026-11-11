// The schedule hub: one tick serves every armed schedule of every space (architecture 9.5).
// It owns no timer and no clock of its own; the runtime calls `tick()` every 30 s and tests
// call it by hand with an injected clock.
//
// For each armed schedule the hub keeps a cursor, the last slot it dealt with. A tick walks the
// slots after the cursor up to now. A slot younger than the grace window fires. An older one was
// missed while the app was down: it is reported as `skip: "missed"` and never run (AUTO-6).
// Firing is keyed by the slot's ISO time, and the receiver stores it with a unique index on
// (automation, key), so a slot starts at most one run however many hubs or restarts report it.
import type { Disposable, Logger, SpaceRef } from "@polvo/kernel";

import { errorText } from "../errors.js";
import { slotsBetween } from "../schedule/slots.js";

/** What a trigger reports. `skip` and `quiet` are this package's additions to the kernel's `fire`. */
export interface FireEvent {
  key: string;
  payload: unknown;
  /** Record the firing as skipped instead of starting a run. */
  skip?: "missed";
  /** Do not post a note about a skipped firing in the routine's thread. */
  quiet?: boolean;
  /**
   * `allow`: this firing starts a run even while other runs of the automation are active, so a
   * run that waits for days does not use up other firings' keys (contract G9). The key still
   * makes the firing exactly-once. Default `skip`: recorded as `skipped/overlap`.
   */
  overlap?: "skip" | "allow";
}
export type FireFn = (e: FireEvent) => Promise<void>;

export interface ScheduleArm {
  space: SpaceRef;
  automationId: string;
  /** The schedule, in `parseAt` grammar. */
  at: string;
  fire: FireFn;
}

export interface ScheduleHub {
  /** Arms a schedule. The disposer disarms it. */
  add(arm: ScheduleArm): Promise<Disposable>;
  /** One pass over every armed schedule. Never throws. */
  tick(): Promise<void>;
  /** How many schedules are armed (for health and tests). */
  size(): number;
}

export interface ScheduleHubOptions {
  now: () => Date;
  log: Logger;
  /** A slot missed by less than this still fires. Default 30 minutes (AUTO-6). */
  graceMs?: number;
  /** At most this many missed slots are recorded per schedule and tick; older ones are dropped. */
  maxMissed?: number;
  /**
   * Where to start after a restart: the later of the schedule's last recorded slot and the moment
   * the owner last changed the automation. Null or absent: now, so nothing earlier fires.
   */
  cursor?: (space: SpaceRef, automationId: string) => Promise<Date | null>;
}

export const DEFAULT_GRACE_MS = 30 * 60_000;
export const DEFAULT_MAX_MISSED = 5;

interface Entry extends ScheduleArm {
  cursor: Date;
  busy: boolean;
}

export function createScheduleHub(o: ScheduleHubOptions): ScheduleHub {
  const graceMs = o.graceMs ?? DEFAULT_GRACE_MS;
  const maxMissed = o.maxMissed ?? DEFAULT_MAX_MISSED;
  const entries = new Set<Entry>();
  let ticking: Promise<void> | null = null;

  async function serve(entry: Entry, now: Date): Promise<void> {
    if (entry.busy) return;
    entry.busy = true;
    try {
      const slots = slotsBetween(
        entry.at,
        new Date(entry.cursor.getTime() + 1),
        now,
        entry.space.timezone,
      );
      const missed = slots.filter((s) => now.getTime() - s.getTime() > graceMs);
      const due = slots.filter((s) => now.getTime() - s.getTime() <= graceMs);
      const dropped = Math.max(0, missed.length - maxMissed);
      if (dropped > 0)
        o.log.warn(
          { automationId: entry.automationId, dropped },
          "schedule: more missed slots than are recorded; the oldest are dropped",
        );
      const recorded = missed.slice(dropped);
      for (const [i, slot] of recorded.entries()) {
        if (!entries.has(entry)) return;
        await entry.fire({
          key: slot.toISOString(),
          payload: { scheduledFor: slot.toISOString(), firedAt: now.toISOString() },
          skip: "missed",
          // One note in the thread for a whole outage, about the latest slot.
          quiet: i < recorded.length - 1,
        });
        entry.cursor = slot;
      }
      for (const slot of due) {
        if (!entries.has(entry)) return;
        await entry.fire({
          key: slot.toISOString(),
          payload: { scheduledFor: slot.toISOString(), firedAt: now.toISOString() },
        });
        entry.cursor = slot;
      }
    } catch (err) {
      // The cursor stays where it was, so the next tick tries the same slot again. Reporting a
      // slot twice is safe: the key makes it fire once.
      o.log.error(
        { automationId: entry.automationId, error: errorText(err) },
        "schedule: a slot could not be fired; it is retried on the next tick",
      );
    } finally {
      entry.busy = false;
    }
  }

  return {
    size: () => entries.size,
    async add(arm) {
      const now = o.now();
      let cursor = now;
      try {
        const stored = await o.cursor?.(arm.space, arm.automationId);
        if (stored && stored.getTime() < now.getTime()) cursor = stored;
      } catch (err) {
        o.log.warn(
          { automationId: arm.automationId, error: errorText(err) },
          "schedule: could not read the last slot; starting from now",
        );
      }
      const entry: Entry = { ...arm, cursor, busy: false };
      entries.add(entry);
      // Catch up at once: a slot that came due while the app was down should not wait a tick.
      await serve(entry, now);
      return { dispose: () => void entries.delete(entry) };
    },
    tick() {
      // Two overlapping ticks would be harmless (the key dedups) but wasteful.
      if (ticking) return ticking;
      const run = (async () => {
        const now = o.now();
        for (const entry of [...entries]) await serve(entry, now);
      })();
      ticking = run;
      // Cleared from outside the function: with nothing to serve it finishes before `ticking`
      // is even assigned, and clearing it inside would leave a finished tick in place for ever.
      const clear = (): void => {
        if (ticking === run) ticking = null;
      };
      void run.then(clear, clear);
      return run;
    },
  };
}
