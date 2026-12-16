import { describe, expect, it } from "vitest";

import { isHtmlPreviewPath } from "../src/file-preview.js";

describe("isHtmlPreviewPath", () => {
  it("is true for .html and .htm, any case, at any depth", () => {
    for (const p of ["index.html", "a/b/page.htm", "REPORT.HTML", "x/Y.HtM"]) expect(isHtmlPreviewPath(p)).toBe(true);
  });

  it("is false for anything else, SVG and a bare or dot name included", () => {
    for (const p of ["a.svg", "a.xhtml", "html", ".html", "dir.html/readme.md", "a.html.txt", "a.md", ""])
      expect(isHtmlPreviewPath(p)).toBe(false);
  });
});
