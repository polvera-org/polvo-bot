// One header policy for every file the app serves as itself: a picture loads nothing, an HTML page
// runs in a sandbox with an opaque origin (in a frame and opened on its own), a PDF opens in the
// browser's own viewer inside the app, anything else downloads. Set over the app-wide headers.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PREVIEW_CSP, previewHeaders, type PreviewKind } from "../src/http/preview-headers.js";
import { securityHeaders } from "../src/http/security-headers.js";

describe("previewHeaders", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    // The app-wide headers go on first, as in the real app; the preview's own must win.
    app.addHook("onRequest", securityHeaders({ publicUrl: "https://polvo.example.com" }));
    app.get<{ Params: { kind: PreviewKind } }>("/f/:kind", (req, reply) => {
      const kind = req.params.kind;
      const mime = kind === "image" ? "image/png" : kind === "pdf" ? "application/pdf" : "text/plain";
      previewHeaders(reply, kind, { mime, name: "Résumé \"final\"/v2.zip" });
      return reply.send("x");
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  const get = (kind: PreviewKind) => app.inject({ method: "GET", url: `/f/${kind}` });

  it("image: the sniffed type, nothing loads, never framed", async () => {
    const r = await get("image");
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["content-security-policy"]).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
    );
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["content-disposition"]).toBeUndefined();
  });

  it("html: never a disposition (a page is shown, not saved)", async () => {
    expect((await get("html")).headers["content-disposition"]).toBeUndefined();
  });

  it("html: a sandbox with scripts and no same-origin, no network, framed only by the app", async () => {
    const r = await get("html");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    const csp = String(r.headers["content-security-policy"]);
    expect(csp).toBe(
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; " +
        "style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; " +
        "connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    );
    // The sandbox directive grants scripts only: never the app's origin, forms, popups or the top.
    const sandbox = csp.split(";")[0]!.trim().split(/\s+/);
    expect(sandbox).toEqual(["sandbox", "allow-scripts"]);
    expect(csp).not.toMatch(/https?:|\*/);
    expect(r.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("pdf: the PDF type, framed only by the app, and never sandboxed (the viewer refuses a sandbox)", async () => {
    const r = await get("pdf");
    expect(r.headers["content-type"]).toBe("application/pdf");
    expect(r.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    expect(String(r.headers["content-security-policy"])).not.toContain("sandbox");
    expect(r.headers["x-frame-options"]).toBe("SAMEORIGIN");
    // Inline, named: the viewer's title and its download button use the file's name.
    expect(r.headers["content-disposition"]).toBe("inline; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22%2Fv2.zip");
  });

  it("download: an attachment of bytes, with the name encoded", async () => {
    const r = await get("download");
    expect(r.headers["content-type"]).toBe("application/octet-stream");
    expect(r.headers["content-security-policy"]).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(r.headers["content-disposition"]).toBe(
      "attachment; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22%2Fv2.zip",
    );
  });

  it("every kind: nosniff and revalidate", async () => {
    for (const kind of Object.keys(PREVIEW_CSP) as PreviewKind[]) {
      const r = await get(kind);
      expect(r.headers["x-content-type-options"], kind).toBe("nosniff");
      expect(r.headers["cache-control"], kind).toBe("private, no-cache");
    }
  });
});
