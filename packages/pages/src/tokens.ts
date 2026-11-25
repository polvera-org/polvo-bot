/**
 * The two kinds of token in a page URL (architecture 13.3).
 *
 * - **Preview token**, `/_p/<token>/`: random per deployment, stored only as its sha256, expires
 *   (`previewTtlMs`, default 7 days) and is replaced when a new one is issued. Its first 32 hex
 *   characters are the space id, so the server knows which schema to look in; the rest is 24
 *   random bytes.
 * - **Live token**, `/_v/<exp>.<sig>/<space>/<page>/`: an HMAC over the space id, page id and
 *   expiry (12 hours), minted after the owner's session cookie was checked on the entry URL.
 *   A sandboxed page's own requests carry no cookie, so assets load under this prefix instead.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sha256Hex } from "@polvo/base/node";

export const PREVIEW_TOKEN_RE = /^[0-9a-f]{32}[0-9a-f]{48}$/;
export const LIVE_TOKEN_RE = /^[0-9]{1,12}\.[A-Za-z0-9_-]{43}$/;
export const LIVE_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_PREVIEW_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const hashToken = (token: string): string => sha256Hex(token);

export function newPreviewToken(spaceId: string): string {
  return `${spaceId.replaceAll("-", "")}${randomBytes(24).toString("hex")}`;
}

/** The space id a preview token names, or null when the token is malformed. */
export function previewTokenSpace(token: string): string | null {
  if (!PREVIEW_TOKEN_RE.test(token)) return null;
  const h = token.slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function sign(secret: Buffer, spaceId: string, pageId: string, exp: number): string {
  return createHmac("sha256", secret).update(`polvo-page-live|${spaceId}|${pageId}|${exp}`).digest("base64url");
}

export function mintLiveToken(secret: Buffer, spaceId: string, pageId: string, now = Date.now()): string {
  const exp = Math.floor((now + LIVE_TOKEN_TTL_MS) / 1000);
  return `${exp}.${sign(secret, spaceId, pageId, exp)}`;
}

export function verifyLiveToken(secret: Buffer, token: string, spaceId: string, pageId: string, now = Date.now()): boolean {
  if (!LIVE_TOKEN_RE.test(token)) return false;
  const [expText, sig] = token.split(".") as [string, string];
  const exp = Number(expText);
  if (!Number.isSafeInteger(exp) || exp * 1000 <= now) return false;
  const want = Buffer.from(sign(secret, spaceId, pageId, exp));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
