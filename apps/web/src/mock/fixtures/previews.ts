import { isHtmlPreviewPath, type FolderFileContent } from "@polvo/shared";

/*
 * Files the demo previews (#716): an HTML page whose script runs, writes to the page, and then
 * tries what an app page could do, saying for each that it was refused; and a small real PDF.
 * Benign: nothing is sent anywhere if a check were to pass, the page only reports it.
 */

export const PREVIEW_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Isolation check</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 24px; color: #1d1b16; background: #fbfaf7; }
  h1 { font-size: 20px; margin: 0 0 12px; }
  li { margin: 2px 0; }
  .ok { color: #2d6a4f; } .bad { color: #b00020; font-weight: 600; }
</style>
</head>
<body>
<h1 id="status">The script has not run.</h1>
<ul id="checks"></ul>
<script>
  document.getElementById("status").textContent = "The script ran.";
  const list = document.getElementById("checks");
  const say = (what, refused, detail) => {
    const li = document.createElement("li");
    li.className = refused ? "ok" : "bad";
    li.dataset.check = what;
    li.dataset.refused = String(refused);
    li.textContent = what + ": " + (refused ? "refused" : "ALLOWED") + (detail ? " (" + detail + ")" : "");
    list.appendChild(li);
  };
  const tryIt = (what, fn) => {
    try { const r = fn(); say(what, r === null || r === undefined || r === false, String(r)); }
    catch (e) { say(what, true, e && e.name); }
  };
  tryIt("cookie", () => "readable: " + document.cookie);
  tryIt("local storage", () => { localStorage.setItem("probe", "1"); return localStorage.getItem("probe"); });
  tryIt("parent page", () => parent.document.title);
  tryIt("popup", () => window.open("about:blank"));
  tryIt("top navigation", () => { top.location.href = "about:blank#probe"; return "navigated"; });
  const fetched = (what, url) =>
    fetch(url, { credentials: "include" })
      .then((r) => say(what, false, "status " + r.status))
      .catch((e) => say(what, true, e && e.name));
  Promise.all([fetched("app API", "/api/me"), fetched("internet", "https://example.com/")]).then(() => {
    document.body.dataset.done = "true";
  });
</script>
</body>
</html>
`;

/** A one-page PDF saying `line`, with a correct cross-reference table. */
export function minimalPdf(line: string): Uint8Array {
  const safe = line.replace(/[()\\]/g, "");
  const stream = `BT /F1 24 Tf 72 720 Td (${safe}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

export const PREVIEW_PDF = minimalPdf("Polvera book: the handbook");

export const isPdfBytes = (b: Uint8Array): boolean =>
  b.length >= 5 && String.fromCharCode(...b.subarray(0, 5)) === "%PDF-";

/**
 * What a mock `/raw` serves for a file the fixtures answer, as the API does: a picture, a PDF, or
 * an .html page's text. Null: 404.
 */
export function mockRaw(
  path: string,
  content: FolderFileContent,
  raw: Uint8Array | null,
): { type: string; body: Uint8Array } | null {
  if (content.kind === "image" && raw) return { type: content.mime, body: raw };
  if (content.kind === "pdf" && raw) return { type: "application/pdf", body: raw };
  if (content.kind === "text" && isHtmlPreviewPath(path))
    return { type: "text/html; charset=utf-8", body: new TextEncoder().encode(content.text) };
  return null;
}
