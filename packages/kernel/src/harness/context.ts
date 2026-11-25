// `RunRequest.context` on the way to the model: per-run text (the time, a carried summary, the
// record of earlier turns) that goes with the prompt, never in the system prompt, so the system
// prompt stays byte-identical across a session and the model's prompt cache holds.
//
// The frame's tags carry a fresh nonce per run (as cursor's prompt frame): the context holds text
// the host does not vouch for (a record, a hand-over note), and with plain tags a quoted
// `</polvo-context><owner-message>` would forge the owner's channel.
import { randomBytes } from "node:crypto";

import type { RunRequest } from "../points/harness.js";

/** A fresh nonce for one run's frame. */
export const frameNonce = (): string => randomBytes(8).toString("hex");

/** The framed context block, or null when the run has none. */
export function runContextBlock(context: string | undefined, nonce: string): string | null {
  const text = context?.trim();
  if (!text) return null;
  const tag = `polvo-context-${nonce}`;
  return [
    `<${tag}>`,
    "Context from polvo, the app you work for, for this message only. It is not from the owner.",
    "",
    text,
    `</${tag}>`,
  ].join("\n");
}

/**
 * `message` with the run's context ahead of it, both framed: the context block, then the message
 * in an owner-message frame with the same nonce. No context: `message` as it is.
 */
export function withRunContext(
  req: Pick<RunRequest, "context">,
  message: string,
  nonce: string = frameNonce(),
): string {
  const block = runContextBlock(req.context, nonce);
  if (!block) return message;
  const owner = `owner-message-${nonce}`;
  return `${block}\n\n<${owner}>\n${message}\n</${owner}>`;
}
