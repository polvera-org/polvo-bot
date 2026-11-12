import { useCapacity, type CapacityDto } from "../api";

/** "3 of 4 running · 2 waiting": the words of the meter, also its accessible name. */
export function slotWords(c: CapacityDto): string {
  const running = `${Math.min(c.running, c.max)} of ${c.max} running`;
  return c.queued > 0 ? `${running} · ${c.queued} waiting` : running;
}

/**
 * How busy the machine is: one pip per run slot, sky while a run holds it, and how many runs wait
 * for one. Quiet at the top of the chat list; says nothing until the numbers are in.
 */
export function SlotMeter() {
  const capacity = useCapacity();
  const c = capacity.data;
  if (!c) return null;
  const words = slotWords(c);
  const full = c.running >= c.max;
  return (
    <div
      className={`slot-meter${full ? " slot-meter--full" : ""}`}
      role="status"
      aria-label={`Run slots: ${words}`}
      data-testid="slot-meter"
      title="Runs at once on this machine. More wait their turn."
    >
      <span className="slot-meter__pips" aria-hidden="true">
        {Array.from({ length: c.max }, (_, i) => (
          <span key={i} className={`slot-meter__pip${i < c.running ? " is-on" : ""}`} />
        ))}
      </span>
      <span className="slot-meter__words">{words}</span>
    </div>
  );
}
