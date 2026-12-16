// One header policy for a file the app serves as itself (a folder's `/raw`, `/disk/raw`, the space
// files' `/raw`). The files share the app's origin and the owner's cookie reaches them, so the
// policy, not the page that embeds them, keeps their content away from the app:
//
// - `image`: nothing loads, `sandbox`, never framed (an `<img>` needs neither).
// - `html`: `sandbox allow-scripts` without `allow-same-origin`, so the page runs with an opaque
//   origin in the app's frame AND when its URL is opened in a tab: no cookie, no storage, no
//   parent, no form, no popup, no top navigation. No network at all (`connect-src 'none'`, no
//   remote script, style, image or font): a page that needs a CDN renders without it. Only the
//   app may frame it.
// - `pdf`: the browser's own viewer, framed only by the app. Never `sandbox`: viewers refuse to
//   draw in a sandboxed document. The PDF's own scripts run in the viewer, not in the app.
// - `download`: bytes as an attachment, never shown inline.
//
// These go on the reply after the app-wide headers (`security-headers.ts`) and replace their
// `content-security-policy` and `x-frame-options` for this one response.
import type { FastifyReply } from "fastify";

export type PreviewKind = "image" | "html" | "pdf" | "download";

export const PREVIEW_CSP: Readonly<Record<PreviewKind, string>> = {
  image: "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
  html:
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; " +
    "style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; " +
    "connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
  pdf: "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
  download: "default-src 'none'; sandbox; frame-ancestors 'none'",
};

const FRAME_OPTIONS: Readonly<Record<PreviewKind, string>> = {
  image: "DENY",
  html: "SAMEORIGIN",
  pdf: "SAMEORIGIN",
  download: "DENY",
};

/**
 * Content type, CSP, frame options, nosniff, revalidation and the disposition of one served file:
 * `attachment` for `download`; `inline` with the name for a `pdf`, so the viewer's title and its
 * own download button use the file's name, not the route's last segment. `mime` is the type the
 * server decided (`image` only: its sniffed raster type); `html`, `pdf` and `download` always send
 * their own.
 */
export function previewHeaders(reply: FastifyReply, kind: PreviewKind, o: { mime: string; name?: string }): void {
  const type =
    kind === "image"
      ? o.mime
      : kind === "html"
        ? "text/html; charset=utf-8"
        : kind === "pdf"
          ? "application/pdf"
          : "application/octet-stream";
  reply
    .header("content-type", type)
    .header("content-security-policy", PREVIEW_CSP[kind])
    .header("x-frame-options", FRAME_OPTIONS[kind])
    .header("x-content-type-options", "nosniff")
    .header("cache-control", "private, no-cache");
  if (kind === "download")
    reply.header("content-disposition", `attachment; filename*=UTF-8''${encodeRfc5987(o.name ?? "file")}`);
  else if (kind === "pdf" && o.name)
    reply.header("content-disposition", `inline; filename*=UTF-8''${encodeRfc5987(o.name)}`);
}

/** RFC 5987 value: percent-encoded UTF-8, with the few characters `encodeURIComponent` leaves that the header may not carry. */
function encodeRfc5987(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}
