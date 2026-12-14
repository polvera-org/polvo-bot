import { InfoIcon } from "@phosphor-icons/react/dist/csr/Info";
import { Icon, Tooltip } from "@polvo/ui";

import { useCapacity, type CapacityDto } from "../api";

/** "3 of 4 running · 2 waiting": the office's header line. */
export function slotWords(c: CapacityDto): string {
  const running = `${Math.min(c.running, c.max)} of ${c.max} running`;
  return c.queued > 0 ? `${running} · ${c.queued} waiting` : running;
}

/** The sidebar's line: "3 running". */
export function meterWords(c: CapacityDto): string {
  return `${Math.min(c.running, c.max)} running`;
}

/** What the info button says when every slot is taken. */
export function limitHint(max: number): string {
  return `This instance runs at most ${max} agent runs at a time. New runs wait for a free slot.`;
}

/**
 * How many runs are going, in words only, at the top of the chat list: "3 RUNNING". Says nothing
 * while none run (or until the numbers are in). At the limit the words turn to the warning colour
 * and an info button explains that new runs wait for a slot.
 */
export function SlotMeter() {
  const c = useCapacity().data;
  if (!c || c.running <= 0) return null;
  const full = c.running >= c.max;
  const words = meterWords(c);
  return (
    <p className={`slot-meter${full ? " slot-meter--full" : ""}`} data-testid="slot-meter">
      <span className="slot-meter__words" role="status" aria-label={`Run slots: ${words}`}>
        {words}
      </span>
      {full ? (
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
    </p>
  );
}
