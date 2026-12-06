// The loop guard's proof (R-05). A head is polvo's own only when BOTH hold:
// - the bot's account wrote it (the commit's author or committer id is the token user's id), and
// - its `Auto-Run:` trailer carries a mark only this install can make. Commits made before the
//   trailer was renamed (#234) carry `Polvo-Run:`; both names are read, and the mark does not
//   cover the name, so those commits still count.
// The mark is an HMAC-SHA256 of the repo, the fix run's ledger id and the reviewed head (the fix
// commit's only parent), keyed per space from the install's mark key. The host derives that key
// from `CREDENTIALS_MASTER_KEY` with HKDF and hands it over as `POLVO_GITHUB_MARK_KEY`; the plugin
// never sees the master key. So:
// - a trailer line from anyone else never skips (wrong author, or no valid mark);
// - a commit whose author email maps to the bot's account (GitHub trusts the email) still needs
//   the mark, so a forged author does not skip either;
// - when the token belongs to the owner's own account, the owner's own commits carry no mark and
//   are reviewed.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import type { GhCommit } from "./api.js";

/** `HostContext.env` key: 64 hex characters, derived by the host from `CREDENTIALS_MASTER_KEY`. */
export const MARK_KEY_ENV = "POLVO_GITHUB_MARK_KEY";
/** HKDF `info` for the per-space key (salt: the space id). */
const SPACE_INFO = "polvo/github/run-mark/space/v1";
/** The trailer, under its current name or the old one. */
const MARK_RE = /^(?:Auto|Polvo)-Run: ([0-9a-f-]{36}) ([0-9a-f]{64})\s*$/m;

/**
 * The trailer on a commit the plugin makes (a fix, a base merge): the run's ledger id and this
 * install's mark. Always the current name; `MARK_RE` reads the old one too.
 */
export const runTrailer = (ledgerId: string, mark: string | null = null) => `Auto-Run: ${ledgerId}${mark ? ` ${mark}` : ""}`;

/** The space's mark key, or null when the install has none (no credentials master key). */
export type MarkKey = (spaceId: string) => Buffer | null;

export const noMarkKey: MarkKey = () => null;

/** Per-space keys from the install's mark key (hex). A missing or malformed key gives none. */
export function markKeyOf(installHex: string | null | undefined): MarkKey {
  const hex = installHex?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return noMarkKey;
  const ikm = Buffer.from(hex, "hex");
  const cache = new Map<string, Buffer>();
  return (spaceId) => {
    let key = cache.get(spaceId);
    if (!key) {
      key = Buffer.from(hkdfSync("sha256", ikm, Buffer.from(spaceId, "utf8"), SPACE_INFO, 32));
      cache.set(spaceId, key);
    }
    return key;
  };
}

export interface MarkInput {
  repo: string;
  /** The fix run's ledger id. */
  ledgerId: string;
  /** The reviewed head the fix commit sits on. */
  parentSha: string;
}

export function runMark(key: Buffer, o: MarkInput): string {
  return createHmac("sha256", key)
    .update(`${o.repo.toLowerCase()}\n${o.ledgerId}\n${o.parentSha.toLowerCase()}`)
    .digest("hex");
}

/** True when the commit's trailer carries this space's valid mark for this repo and its parent. */
export function hasValidMark(key: Buffer | null, repo: string, commit: GhCommit): boolean {
  if (!key) return false;
  const m = MARK_RE.exec(commit.commit.message);
  const parents = commit.parents ?? [];
  if (!m || parents.length !== 1) return false;
  const want = Buffer.from(runMark(key, { repo, ledgerId: m[1]!, parentSha: parents[0]!.sha }), "hex");
  const got = Buffer.from(m[2]!, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The fix run's ledger id a commit's trailer names, or null. Says nothing about the mark's validity. */
export function markedLedgerId(commit: GhCommit): string | null {
  return MARK_RE.exec(commit.commit.message)?.[1] ?? null;
}

/** The bot's own commit: written by the bot's account AND marked by this install. */
export function isOwnCommit(o: { key: Buffer | null; bot: number | null; repo: string; commit: GhCommit }): boolean {
  const { commit, bot } = o;
  if (bot === null) return false;
  const byBot = commit.author?.id === bot || commit.committer?.id === bot;
  return byBot && hasValidMark(o.key, o.repo, commit);
}
