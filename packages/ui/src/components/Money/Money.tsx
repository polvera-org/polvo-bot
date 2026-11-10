import { forwardRef, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

/** `in` = received/receivable (green, "+"); `out` = paid/payable (ink, "−"). Money out is not red. */
export type MoneyDirection = "in" | "out";

export interface FormatMoneyOptions {
  /** BCP 47 locale. Default: the runtime's. */
  locale?: string;
  /** Prefix "+" (in) or "−" (out) to the absolute amount. */
  direction?: MoneyDirection;
}

const DECIMAL_RE = /^[+-]?\d+(\.\d+)?$/;
const MINUS = "−";

/**
 * Format a decimal string (as stored, e.g. "1250.50") or number as currency with Intl,
 * without float rounding for strings. Unknown currency codes fall back to "1250.50 XYZ".
 */
export function formatMoney(
  amount: string | number,
  currency: string,
  { locale, direction }: FormatMoneyOptions = {},
): string {
  const raw = typeof amount === "number" ? String(amount) : amount.trim();
  if (!DECIMAL_RE.test(raw)) return `${raw} ${currency}`;
  const negative = raw.startsWith("-");
  const abs = raw.replace(/^[+-]/, "") as `${number}`;
  let body: string;
  try {
    body = new Intl.NumberFormat(locale, { style: "currency", currency }).format(abs);
  } catch {
    body = `${abs} ${currency}`;
  }
  if (direction === "in") return `+${body}`;
  if (direction === "out") return `${MINUS}${body}`;
  return negative ? `${MINUS}${body}` : body;
}

export interface MoneyProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Decimal string ("1250.50") or number. */
  amount: string | number;
  /** ISO 4217 code ("EUR", "BRL"). */
  currency: string;
  /** Adds the sign and color. Omit for a neutral amount (totals, deal values). */
  direction?: MoneyDirection;
  locale?: string;
}

/** An amount with tabular figures, sign and in/out color. */
export const Money = forwardRef<HTMLSpanElement, MoneyProps>(function Money(
  { amount, currency, direction, locale, className, ...rest },
  ref,
) {
  return (
    <span
      {...rest}
      ref={ref}
      className={cx("polvo-money", "polvo-num", direction && `polvo-money--${direction}`, className)}
    >
      {formatMoney(amount, currency, { locale, direction })}
    </span>
  );
});
