import { NavLink } from "react-router";

import { useCapacity, type CapacityDto } from "../api";

/** "3 of 4 running · 2 waiting": the office's header line. */
export function slotWords(c: CapacityDto): string {
  const running = `${Math.min(c.running, c.max)} of ${c.max} running`;
  return c.queued > 0 ? `${running} · ${c.queued} waiting` : running;
}

/** "3 out of 6 running · 2 waiting": the sidebar's line, after "Overview". */
export function meterWords(c: CapacityDto): string {
  const running = `${Math.min(c.running, c.max)} out of ${c.max} running`;
  return c.queued > 0 ? `${running} · ${c.queued} waiting` : running;
}

/**
 * How busy the machine is, in words only, at the top of the chat list:
 * "OVERVIEW · 3 OUT OF 6 RUNNING · 2 WAITING". Overview is a link to the office (`/office`),
 * where the team is drawn live. Says nothing until the numbers are in.
 */
export function SlotMeter() {
  const c = useCapacity().data;
  if (!c) return null;
  const words = meterWords(c);
  return (
    <p
      className={`slot-meter${c.running >= c.max ? " slot-meter--full" : ""}`}
      data-testid="slot-meter"
      title="Runs at once on this machine. More wait their turn."
    >
      <NavLink className="polvo-link slot-meter__link" to="/office">
        Overview
      </NavLink>
      <span aria-hidden="true"> · </span>
      <span className="slot-meter__words" role="status" aria-label={`Run slots: ${words}`}>
        {words}
      </span>
    </p>
  );
}
