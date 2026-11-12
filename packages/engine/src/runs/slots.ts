// Run slots (design 8.1): a numbered place for each run that holds a harness process. The number
// gives the run its own ports (`POLVO_PORT_BASE`) and, through env providers, its own test
// database. Slots are numbered for the whole process, not per space.
//
// Two classes share them. `first` (the owner's messages, channel messages, a report waking a
// lead) takes any free slot. `background` (children) never takes the last one: with `max >= 2`
// background runs hold at most `max - 1` slots, so one is always kept for the owner and the lead.

export type QueueClass = "first" | "background";

export const PORT_BASE = 20_000;
export const PORTS_PER_SLOT = 100;
export const portBaseOf = (slot: number): number => PORT_BASE + slot * PORTS_PER_SLOT;

export interface Slots {
  /** The lowest free slot, or null when this class may not start now. */
  take(cls: QueueClass): number | null;
  free(slot: number): void;
  readonly max: number;
  /** Slots in use. */
  running(): number;
}

export function createSlots(max: number): Slots {
  if (!Number.isInteger(max) || max < 1) throw new Error(`run slots: max must be >= 1, got ${max}`);
  /** Slot number -> the class that holds it. */
  const held = new Map<number, QueueClass>();
  let background = 0;
  const backgroundLimit = max >= 2 ? max - 1 : 1;

  return {
    max,
    take(cls) {
      if (held.size >= max) return null;
      if (cls === "background" && background >= backgroundLimit) return null;
      let slot = 0;
      while (held.has(slot)) slot += 1;
      held.set(slot, cls);
      if (cls === "background") background += 1;
      return slot;
    },
    free(slot) {
      const cls = held.get(slot);
      if (cls === undefined) return;
      held.delete(slot);
      if (cls === "background") background -= 1;
    },
    running: () => held.size,
  };
}
