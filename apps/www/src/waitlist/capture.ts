/*
 * What the waitlist stores without asking: where the visitor came from (the `utm_*` tags, `ref`,
 * the referring page), which button on the landing brought them (`from`, set by the landing's
 * links) and their browser's language. Read once, when the page opens.
 */
import { FORM } from "./form";

/** The query key the landing's links use to say which section they sit in. */
export const CTA_PARAM = "from";

/** The link to the waitlist from one place on the landing. */
export function waitlistHref(section: string): string {
  return `/waitlist?${CTA_PARAM}=${encodeURIComponent(section)}`;
}

/** The page is served at /waitlist (and /waitlist/, /waitlist.html where a host adds them). */
export function isWaitlistPath(pathname: string): boolean {
  return /^\/waitlist(\/|\.html)?$/.test(pathname);
}

export function captureHidden(
  search: string,
  referrer: string,
  locale: string | undefined,
): Record<string, string | null> {
  const params = new URLSearchParams(search);
  const read = (key: string) => {
    const value = params.get(key)?.trim();
    return value ? value.slice(0, 200) : null;
  };
  const hidden: Record<string, string | null> = {};
  for (const key of FORM.hidden) {
    if (key === "last_step") continue;
    if (key === "referrer") hidden[key] = referrer ? referrer.slice(0, 500) : null;
    else if (key === "cta_section") hidden[key] = read(CTA_PARAM);
    else if (key === "locale") hidden[key] = locale || null;
    else hidden[key] = read(key);
  }
  return hidden;
}
