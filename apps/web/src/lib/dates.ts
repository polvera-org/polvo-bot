const DAY = 24 * 60 * 60 * 1000;

export function formatDate(d: Date | string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, opts).format(typeof d === "string" ? new Date(d) : d);
}

/** "Today", "Yesterday", a weekday within the week, else "Oct 25" (year only when it differs). */
export function relativeDay(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return formatDate(d, { weekday: "long" });
  return formatDate(d, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** "Oct 25, 14:05": for run times, deploys, last-used stamps. */
export function formatStamp(iso: string | null | undefined): string {
  if (!iso) return "never";
  return formatDate(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Chat-list time: "14:05" today, "Yesterday", "Tue" this week, else "Oct 25". Always short. */
export function chatTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / DAY);
  if (days <= 0) return formatDate(d, { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  if (days < 7) return formatDate(d, { weekday: "short" });
  return formatDate(d, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "2-digit" } : {}),
  });
}

/**
 * The short age on a nested chat row: "Now", "5m", "2h", "1d", then the date ("Oct 25") from a
 * week on. Units and words come from `Intl`, so they follow the locale.
 */
export function chatAgo(iso: string, now: Date = new Date()): string {
  const s = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  const unit = (n: number, u: "minute" | "hour" | "day") =>
    new Intl.NumberFormat(undefined, { style: "unit", unit: u, unitDisplay: "narrow" }).format(n);
  if (s < 60) {
    const w = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(0, "second");
    return w.charAt(0).toLocaleUpperCase() + w.slice(1);
  }
  const m = Math.floor(s / 60);
  if (m < 60) return unit(m, "minute");
  const h = Math.floor(m / 60);
  if (h < 24) return unit(h, "hour");
  const d = Math.floor(h / 24);
  return d < 7 ? unit(d, "day") : chatTime(iso, now);
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago". */
export function ago(at: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
