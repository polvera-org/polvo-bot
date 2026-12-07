/*
 * The anonymous visit count: when a page opens, one beacon to the forms server's `/v/hit` with
 * the page, the timezone (the server estimates a country from it), the linking site's domain,
 * the campaign tags and the landing button that brought the visitor. No cookies, no storage, no
 * IDs, no retries; any failure is ignored. The server keeps daily totals only
 * (docs/legal/privacy.md, "The landing page"). A development build or a local server sends
 * nothing.
 */
import { legalPageOf } from "./legal/pages";
import { CTA_PARAM, isWaitlistPath } from "./waitlist/capture";
import { FORMS_API } from "./waitlist/client";

export const VISIT_PATH = "/v/hit";

export interface Visit {
  path: string;
  tz: string;
  ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  button: string;
}

/** What sendVisit reads from the browser, so a test can hand it a fake. */
export interface VisitWindow {
  location: Pick<URL, "href">;
  document: { referrer: string };
  navigator: { sendBeacon?: (url: string, data: string) => boolean };
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]);
const cut = (value: string | null | undefined) => (value ?? "").trim().slice(0, 200);

/** The page, never the path as typed: every path the site does not name opens the landing. */
function pageOf(pathname: string): string {
  const legal = legalPageOf(pathname);
  if (legal) return `/${legal}`;
  return isWaitlistPath(pathname) ? "/waitlist" : "/";
}

/** The linking site's domain only; empty for this site, no referrer, or one that is not a URL. */
function referrerDomain(referrer: string, own: string): string {
  try {
    const host = new URL(referrer).hostname;
    return host === own ? "" : cut(host);
  } catch {
    return "";
  }
}

export function visitPayload(url: URL, referrer: string, timeZone: string | undefined): Visit {
  const read = (key: string) => cut(url.searchParams.get(key));
  return {
    path: pageOf(url.pathname),
    tz: cut(timeZone),
    ref: referrerDomain(referrer, url.hostname),
    utm_source: read("utm_source"),
    utm_medium: read("utm_medium"),
    utm_campaign: read("utm_campaign"),
    button: read(CTA_PARAM),
  };
}

export function shouldSend(hostname: string, dev: boolean): boolean {
  return !dev && !LOCAL.has(hostname);
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** One beacon, a string body (sent as text/plain: no CORS preflight). Never throws. */
export function sendVisit(
  win: VisitWindow = window,
  o: { dev: boolean; api: string; timeZone: string | undefined } = {
    dev: import.meta.env.DEV,
    api: FORMS_API,
    timeZone: browserTimeZone(),
  },
): void {
  try {
    const url = new URL(win.location.href);
    if (!shouldSend(url.hostname, o.dev) || typeof win.navigator.sendBeacon !== "function") return;
    const body = JSON.stringify(visitPayload(url, win.document.referrer, o.timeZone));
    win.navigator.sendBeacon(`${o.api}${VISIT_PATH}`, body);
  } catch {
    // a blocked or failed count is not the visitor's problem
  }
}
