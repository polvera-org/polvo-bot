import type { SiteAction } from "./types.js";

/** Only http(s), mailto, tel, in-page and site-relative links survive; anything else is dropped. */
const SAFE_HREF = /^(https?:|mailto:|tel:|#|\/(?!\/)|\.{1,2}\/)/i;
const PLAIN_RELATIVE = /^[\w-][\w./-]*(\?\S*)?(#\S*)?$/;

export function safeHref(href: string): string | undefined {
  const h = href.trim();
  return SAFE_HREF.test(h) || PLAIN_RELATIVE.test(h) ? h : undefined;
}

/** `+55 (11) 91234-5678` → `tel:+5511912345678`. */
export function phoneHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

/** Digits only, country code included (`5511912345678`); optional prefilled message. */
export function whatsappHref(number: string, message?: string): string {
  const base = `https://wa.me/${number.replace(/\D/g, "")}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

export function emailHref(email: string): string {
  return `mailto:${email.trim()}`;
}

/** `@silvabakery`, `silvabakery` or a full instagram.com URL. */
export function instagramHref(handle: string): string {
  const h = handle.trim();
  if (/^https?:\/\//i.test(h)) return h;
  return `https://www.instagram.com/${h.replace(/^@/, "")}`;
}

/** Display form of an Instagram handle or URL: `@silvabakery`. */
export function instagramLabel(handle: string): string {
  const name = handle
    .trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/$/, "");
  return `@${name}`;
}

/** A plain maps search link for an address. A link only: nothing is embedded or fetched. */
export function mapsSearchHref(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

export function actionHref(action: SiteAction): string | undefined {
  if ("whatsapp" in action) return whatsappHref(action.whatsapp, action.message);
  if ("phone" in action) return phoneHref(action.phone);
  if ("email" in action) return emailHref(action.email);
  return safeHref(action.href);
}

/** External links get `rel` so the opener is never exposed. */
export function relFor(href: string): string | undefined {
  return /^https?:/i.test(href) ? "noopener noreferrer" : undefined;
}
