/** The server stores limits per week and speaks per month (x 52/12). */
export const WEEKS_PER_MONTH = 52 / 12;

/** The monthly figure of a weekly limit, to the cent. */
export const monthlyOf = (weekly: number | null): number | null =>
  weekly === null ? null : Math.round(weekly * WEEKS_PER_MONTH * 100) / 100;
/**
 * The weekly figure the server stores for a monthly limit, to the cent. A monthly limit above zero
 * is at least a cent a week, so rounding never turns a small limit into $0.00.
 */
export const weeklyOf = (monthly: number | null): number | null => {
  if (monthly === null) return null;
  const weekly = Math.round((monthly / WEEKS_PER_MONTH) * 100) / 100;
  return monthly > 0 ? Math.max(weekly, 0.01) : weekly;
};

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

/** "March": which month the spend belongs to, named the way the owner's browser names months. */
export function monthName(now: Date = new Date(), locale?: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long" }).format(now);
}
