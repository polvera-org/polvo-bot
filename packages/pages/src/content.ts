/**
 * File type rules for a deploy (PAGE-2), ported from ref-a `validate.ts` and `scan.ts`: an
 * extension allowlist, magic-number sniffing for binary types, refusal of executables, strict
 * UTF-8 for text, valid JSON, and a secret scan. The serving side maps the same extensions to
 * content types, so a file is served as what it was checked to be.
 */
import type { DeployIssue } from "./errors.js";

/** Extension → content type, for every type a deploy may contain. */
export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  mp4: "video/mp4",
  webm: "video/webm",
};

const startsWith = (b: Buffer, sig: readonly number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString("latin1");
const isoBox = (b: Buffer) => ascii(b, 4, 8) === "ftyp";

const SNIFF: Readonly<Record<string, (b: Buffer) => boolean>> = {
  png: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  jpeg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  gif: (b) => ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a",
  webp: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
  avif: (b) => isoBox(b) && /avi[fs]/.test(ascii(b, 8, Math.min(b.length, 64))),
  ico: (b) => startsWith(b, [0x00, 0x00, 0x01, 0x00]),
  woff: (b) => ascii(b, 0, 4) === "wOFF",
  woff2: (b) => ascii(b, 0, 4) === "wOF2",
  mp4: (b) => isoBox(b),
  webm: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]),
};

/** Native executables and scripts with an interpreter line. */
export function isExecutable(b: Buffer): boolean {
  return (
    startsWith(b, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWith(b, [0x4d, 0x5a]) || // PE
    startsWith(b, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWith(b, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWith(b, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWith(b, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWith(b, [0xca, 0xfe, 0xba, 0xbe]) || // Mach-O
    startsWith(b, [0x23, 0x21]) // "#!"
  );
}

export function extensionOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? null : name.slice(dot + 1).toLowerCase();
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export type ContentCheck = { ok: true; ext: string; text: string | null } | { ok: false; issue: DeployIssue };

/** Type, executable, sniff, UTF-8 and JSON checks for one file. */
export function checkContent(file: string, data: Buffer): ContentCheck {
  const ext = extensionOf(file);
  if (ext === null || !(ext in CONTENT_TYPES)) {
    return {
      ok: false,
      issue: { reason: "file_type", message: `"${file}" has a file type pages can't serve.`, file },
    };
  }
  if (isExecutable(data)) {
    return { ok: false, issue: { reason: "executable", message: `"${file}" is a program, not a page file.`, file } };
  }
  const sniff = SNIFF[ext];
  if (sniff) {
    return sniff(data)
      ? { ok: true, ext, text: null }
      : { ok: false, issue: { reason: "content_mismatch", message: `"${file}" is not really a .${ext} file.`, file } };
  }
  let text: string;
  try {
    text = utf8.decode(data);
  } catch {
    // ignore: not UTF-8 is the answer, reported as an issue
    return { ok: false, issue: { reason: "not_utf8", message: `"${file}" is not valid UTF-8 text.`, file } };
  }
  if (ext === "json" || ext === "webmanifest") {
    try {
      JSON.parse(text);
    } catch {
      // ignore: not JSON is the answer, reported as an issue
      return { ok: false, issue: { reason: "invalid_json", message: `"${file}" is not valid JSON.`, file } };
    }
  }
  return { ok: true, ext, text };
}

/**
 * Shapes of credentials that must never be published. Specific prefixes only, so minified
 * bundles do not trip it. The engine's redactor (known secret values) runs as well when the
 * `Redact` service is provided.
 */
const SECRET_PATTERNS: readonly { kind: string; re: RegExp }[] = [
  // PEM of any kind and PGP blocks, as the engine's redactor shape (`@polvo/engine` is not a dependency).
  { kind: "private key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: "Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: "OpenRouter key", re: /\bsk-or-v1-[A-Za-z0-9]{32,}/ },
  { kind: "OpenAI key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}/ },
  { kind: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{40,}/ },
  { kind: "Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { kind: "AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

/** Line of the first secret-shaped match, and its kind. Never returns the value. */
export function findSecret(text: string): { kind: string; line: number } | null {
  for (const { kind, re } of SECRET_PATTERNS) {
    const m = re.exec(text);
    if (m) return { kind, line: text.slice(0, m.index).split("\n").length };
  }
  return null;
}
