import { NavLink } from "react-router";

import { useCapacity, type CapacityDto } from "../api";
import { useIsPhone } from "../lib/viewport";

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
 * "OVERVIEW · 3 OUT OF 6 RUNNING · 2 WAITING". On a phone, Overview is a link to the office
 * (`/office`), where the team is drawn live; wider screens reach it from the strip of places, so
 * here it is a plain word. Says nothing until the numbers are in.
 */
export function SlotMeter() {
  const c = useCapacity().data;
  const phone = useIsPhone();
  if (!c) return null;
  const words = meterWords(c);
  return (
    <p
      className={`slot-meter${c.running >= c.max ? " slot-meter--full" : ""}`}
      data-testid="slot-meter"
      title="Runs at once on this machine. More wait their turn."
    >
      {phone ? (
        <NavLink className="polvo-link slot-meter__link" to="/office">
          Overview
        </NavLink>
      ) : (
        <span>Overview</span>
      )}
      <span aria-hidden="true"> · </span>
      <span className="slot-meter__words" role="status" aria-label={`Run slots: ${words}`}>
        {words}
      </span>
    </p>
  );
}
