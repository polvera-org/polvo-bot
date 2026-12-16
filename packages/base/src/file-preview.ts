// What a file's name says about how Files previews it (pure, isomorphic). Shared by the engine,
// which serves a preview, and the web, which offers it.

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
