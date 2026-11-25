// Pull request proposals: the text a proposal carries, cleaned and versioned, and the sentence the
// lead chat hears when one moves onto the next base down. Pure functions.
import { createHash } from "node:crypto";

import type { Proposal } from "@polvo/db";

import type { SecretRedactor } from "../redact/index.js";
import { defuse, stripControl } from "../sessions/writeup.js";
import { PROPOSAL_BODY_MAX, PROPOSAL_TITLE_MAX } from "./types.js";
import type { ProposalSeen } from "./types.js";

/**
 * The version of a proposal's text: title, body and draft, hashed. Any edit changes it, so an
 * approval of one text is `changed` for another.
 */
export function proposalTextVersion(p: { title: string; body: string; draft: boolean }): string {
  return createHash("sha256")
    .update(JSON.stringify([p.title, p.body, p.draft]))
    .digest("hex")
    .slice(0, 16);
}

/** The row is still what the owner saw. */
export const sameAsSeen = (row: Proposal, seen: ProposalSeen): boolean =>
  row.tipSha === seen.tipSha && proposalTextVersion(row) === seen.textVersion;

/**
 * Model or owner text made safe before it is stored (design 5): control and invisible characters
 * removed first, so a secret split by a zero-width character is whole when the redactor reads it;
 * secrets redacted; mentions, closing keywords, credit trailers, HTML and links made inert
 * (`defuse`); then capped. Every cleaning pass redacts again, after `defuse` and after a cut, so
 * nothing they join back together leaves unredacted, and a code span a cut breaks cannot turn a
 * mention back on.
 */
function capped(text: string, max: number, clean: (s: string) => string): string {
  let out = clean(text);
  let room = max;
  while (out.length > max && room > 1) {
    room -= Math.max(1, out.length - max);
    out = clean(`${out.slice(0, Math.max(0, room - 1))}…`);
  }
  return out.length > max ? out.slice(0, max) : out;
}

export function cleanTitle(raw: string, redactor: Pick<SecretRedactor, "redact">): string {
  return capped(redactor.redact(stripControl(raw)), PROPOSAL_TITLE_MAX, (s) =>
    redactor.redact(defuse(stripControl(s), { plain: true }).replace(/\s+/g, " ").trim()),
  );
}

export function cleanBody(raw: string, redactor: Pick<SecretRedactor, "redact">): string {
  return capped(redactor.redact(stripControl(raw, true)), PROPOSAL_BODY_MAX, (s) =>
    redactor.redact(defuse(stripControl(s, true))),
  );
}

/** What the lead chat hears when a proposal moved onto the next base down. */
export function retargetSentence(
  row: Proposal,
  lower: Proposal,
  fromBase: string,
  needsSync: boolean,
  known = true,
): string {
  const lowerName = lower.prNumber ? `#${lower.prNumber}` : `"${lower.title}"`;
  const head =
    row.state === "open" && row.prNumber
      ? `Pull request #${row.prNumber} ("${row.title}") now goes into ${row.baseBranch} instead of ${fromBase}: ${lowerName} under it merged.`
      : `The proposal "${row.title}" now goes into ${row.baseBranch} instead of ${fromBase}: ${lowerName} under it merged.`;
  if (!needsSync) return head;
  if (!known)
    return `${head} Polvo could not read how ${lowerName} merged: if it was squashed or rebased, this branch still holds its commits. Check, sync that chat if needed, then approve it again.`;
  return `${head} ${lowerName} was squashed or rebased, so this branch still holds its commits. Fetch and sync that chat, then approve the update.`;
}
