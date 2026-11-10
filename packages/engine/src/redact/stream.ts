// Redaction of text that arrives in chunks (text deltas, a child's stdout). A secret split across
// two chunks must still be masked, so the stream holds back the tail of what it has seen until it
// is sure no secret can start there:
//
// - at least the longest known literal minus one character;
// - the last two whitespace-separated words, so a token shape and its label ("Bearer abc…")
//   travel together;
// - an unterminated PEM block, from its BEGIN line;
// - and never a cut inside, or just before the end of, anything the redactor would mask.
//
// What is held is bounded by `maxHold`; past it the text is released (a single unbroken run of
// that length is not a plausible secret boundary).
import type { SecretRedactor } from "./redactor.js";

export interface StreamRedactor {
  /** Adds a chunk; returns the redacted text that is now safe to release (possibly ""). */
  push(chunk: string): string;
  /** Releases everything held, redacted. The stream can be reused afterwards. */
  flush(): string;
  /** Characters currently held back. */
  held(): number;
}

export function createStreamRedactor(
  redactor: Pick<SecretRedactor, "redact" | "spans" | "maxLiteralLength">,
  opts: { maxHold?: number } = {},
): StreamRedactor {
  const maxHold = opts.maxHold ?? 8192;
  let buf = "";

  const holdFor = (text: string): number => {
    let h = Math.max(0, redactor.maxLiteralLength() - 1);
    // Two trailing words (and the whitespace after them).
    let i = text.length;
    const isWs = (c: string | undefined) => c !== undefined && /\s/.test(c);
    while (i > 0 && isWs(text[i - 1])) i--;
    for (let word = 0; word < 2 && i > 0; word++) {
      while (i > 0 && !isWs(text[i - 1])) i--;
      if (word === 0) while (i > 0 && isWs(text[i - 1])) i--;
    }
    h = Math.max(h, text.length - i);
    const pem = text.lastIndexOf("-----BEGIN ");
    if (pem !== -1 && text.indexOf("-----END ", pem) === -1) h = Math.max(h, text.length - pem);
    // A partial "-----BEGIN" at the very end.
    const dash = text.lastIndexOf("-----");
    if (dash !== -1 && dash >= text.length - 16) h = Math.max(h, text.length - dash);
    return Math.min(h, maxHold);
  };

  return {
    push(chunk) {
      buf += chunk;
      let cut = buf.length - holdFor(buf);
      if (cut <= 0) return "";
      // Never release part of a match: not its label while its secret is still held, not a cut
      // through it, not one that touches the end (it may grow).
      for (const m of redactor.spans(buf)) {
        if (m.start < cut && (m.to > cut || m.to === buf.length)) cut = Math.min(cut, m.start);
      }
      if (cut <= 0) {
        if (buf.length <= maxHold) return "";
        cut = buf.length - maxHold;
      }
      const out = redactor.redact(buf.slice(0, cut));
      buf = buf.slice(cut);
      return out;
    },
    flush() {
      const out = redactor.redact(buf);
      buf = "";
      return out;
    },
    held: () => buf.length,
  };
}
