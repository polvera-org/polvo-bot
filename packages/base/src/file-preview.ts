// What a file is and how it may be shown (pure, isomorphic). Files previews by a file's name:
// the engine serves a preview and the web offers it. A chat file's type comes from its bytes and
// its name, decided by the server, never from what a sender declares (#717): the API decides with
// it, the web app reads its answers.

/**
 * `.html` or `.htm`, case-insensitive: Files offers a sandboxed preview of it beside its source.
 * A dot-name such as `.html` has no extension, and an SVG is never HTML: both stay text.
 */
export function isHtmlPreviewPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = name.slice(dot + 1);
  return ext === "html" || ext === "htm";
}

/** The most bytes one chat attachment may hold: an agent's delivered file. */
export const MAX_ATTACHMENT_BYTES = 50_000_000;

/** The longest shown name of an attachment, in characters (code points). */
export const ATTACHMENT_NAME_MAX = 200;

/** A NUL within this many first bytes makes a file binary. */
const TEXT_SNIFF_BYTES = 8 * 1024;

/** How an attachment is previewed: by `attachmentPreviewOf`. */
export type AttachmentPreview = "image" | "html" | "pdf" | "text" | "none";

const startsWith = (head: Uint8Array, magic: readonly number[], at = 0): boolean =>
  head.length >= at + magic.length && magic.every((b, i) => head[at + i] === b);

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const GIF87 = ascii("GIF87a");
const GIF89 = ascii("GIF89a");
const RIFF = ascii("RIFF");
const WEBP = ascii("WEBP");
const PDF = ascii("%PDF-");

const IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** `.html` or `.htm`, any case. */
const htmlName = (name: string) => /\.html?$/i.test(name);

const hasNul = (head: Uint8Array) => head.subarray(0, TEXT_SNIFF_BYTES).includes(0);

/**
 * A file's media type from its name and first bytes: a PNG, JPEG, GIF or WebP picture by its magic
 * bytes; `application/pdf` by `%PDF-`; `text/html` for a `.html` or `.htm` name without a NUL in
 * the first 8 KiB; `text/plain` for anything else without one (an SVG included: it is never shown
 * as a picture or a page); else `application/octet-stream`.
 */
export function detectMediaType(name: string, head: Uint8Array): string {
  if (startsWith(head, PNG)) return "image/png";
  if (startsWith(head, JPEG)) return "image/jpeg";
  if (startsWith(head, GIF87) || startsWith(head, GIF89)) return "image/gif";
  if (startsWith(head, RIFF) && startsWith(head, WEBP, 8)) return "image/webp";
  if (startsWith(head, PDF)) return "application/pdf";
  if (hasNul(head)) return "application/octet-stream";
  return htmlName(name) ? "text/html" : "text/plain";
}

/** How a type `detectMediaType` decided is shown; anything else is only downloaded. */
export function attachmentPreviewOf(mediaType: string): AttachmentPreview {
  if (IMAGE_TYPES.has(mediaType)) return "image";
  if (mediaType === "text/html") return "html";
  if (mediaType === "application/pdf") return "pdf";
  if (mediaType === "text/plain") return "text";
  return "none";
}

/**
 * A name safe to show and to send in a download's disposition: the base name only (after the last
 * `/` or `\`), without control or format characters (bidi overrides included) and without leading
 * dots, trimmed, at most ATTACHMENT_NAME_MAX characters; "file" when nothing is left.
 */
export function safeAttachmentName(raw: string): string {
  const base =
    String(raw ?? "")
      .split(/[/\\]/)
      .at(-1) ?? "";
  const clean = base
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .replace(/^\.+/, "")
    .trim();
  const cut = Array.from(clean).slice(0, ATTACHMENT_NAME_MAX).join("").trim();
  return cut || "file";
}
