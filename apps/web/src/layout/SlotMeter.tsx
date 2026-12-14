import { HouseIcon } from "@phosphor-icons/react/dist/csr/House";
import { InfoIcon } from "@phosphor-icons/react/dist/csr/Info";
import { Icon, Tooltip } from "@polvo/ui";
import { NavLink } from "react-router";

import { useCapacity, type CapacityDto } from "../api";
import { useIsPhone } from "../lib/viewport";

/** "3 of 4 running · 2 waiting": the office's header line. */
export function slotWords(c: CapacityDto): string {
  const running = `${Math.min(c.running, c.max)} of ${c.max} running`;
  return c.queued > 0 ? `${running} · ${c.queued} waiting` : running;
}

/** The sidebar's line: "3 running · 2 waiting". Running is left out at 0 only if something waits. */
export function meterWords(c: CapacityDto): string {
  const running = `${Math.min(c.running, c.max)} running`;
  return c.queued > 0 ? `${running} · ${c.queued} waiting` : running;
}

/** What the info button says when every slot is taken. */
export function limitHint(max: number): string {
  return `This instance runs at most ${max} agent runs at a time. New runs wait for a free slot.`;
}

/**
 * How many runs are going, in words only, at the top of the chat list: "3 RUNNING · 2 WAITING".
 * Says nothing while none run or wait (or until the numbers are in). At the limit the words turn
 * to the warning colour and an info button explains that new runs wait for a slot. On a phone the
 * office, which the dock leaves out, is one house icon at the end of the line.
 */
export function SlotMeter() {
  const c = useCapacity().data;
  const phone = useIsPhone();
  const busy = !!c && (c.running > 0 || c.queued > 0);
  if (!busy && !phone) return null;
  const full = !!c && c.running >= c.max;
  const words = c ? meterWords(c) : "";
  return (
    <p className={`slot-meter${full ? " slot-meter--full" : ""}`} data-testid="slot-meter">
      {busy ? (
        <span className="slot-meter__words" role="status" aria-label={`Run slots: ${words}`}>
          {words}
        </span>
      ) : null}
      {c && busy && full ? (
        <Tooltip
          placement="bottom-start"
          content={limitHint(c.max)}
          trigger={(props) => (
            <button
              {...props}
              type="button"
              className="slot-meter__info"
              aria-label="About the run limit"
            >
              <Icon icon={InfoIcon} size={14} />
            </button>
          )}
        />
      ) : null}
      {phone ? (
        <NavLink className="slot-meter__office" to="/office" aria-label="Home">
          <Icon icon={HouseIcon} size={16} />
        </NavLink>
      ) : null}
    </p>
  );
}
