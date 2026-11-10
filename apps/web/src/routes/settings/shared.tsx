import { ConfirmDialog } from "@polvo/ui";
import { useBlocker } from "react-router";

/** The server stores limits per week and speaks per month (x 52/12). */
export const WEEKS_PER_MONTH = 52 / 12;

/**
 * Dollars for people: no cents once an amount is round or large, two decimals otherwise. The
 * format follows the owner's locale; the currency is the one the server counts in (USD).
 */
export function money(usd: number, locale?: string): string {
  const whole = Math.abs(usd) >= 100 || Math.abs(usd - Math.round(usd)) < 0.005;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(usd);
}

/** "March": which month the spend belongs to (the interface is English first). */
export function monthName(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en", { month: "long" }).format(now);
}

/** Leaving with unsaved work asks first. `dirty` turns the guard on. */
export function LeaveGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  return (
    <ConfirmDialog
      open={blocker.state === "blocked"}
      onClose={() => blocker.reset?.()}
      onConfirm={() => blocker.proceed?.()}
      title="Leave without saving?"
      description="What you changed on this page will be lost."
      confirmLabel="Leave"
      cancelLabel="Keep editing"
      tone="danger"
    />
  );
}
