// A picture an agent read, by its file's name: the one list the API serves and the chat draws.
import { describe, expect, it } from "vitest";

import { MAX_RUN_IMAGE_BYTES, RUN_IMAGE_TYPES, runImageType } from "../src/index.js";

describe("runImageType", () => {
  it("names the type of a picture the browser draws, whatever the case of its extension", () => {
    expect(runImageType("shots/home.png")).toBe("image/png");
    expect(runImageType("/srv/checkout/Home.PNG")).toBe("image/png");
    expect(runImageType("a.jpg")).toBe("image/jpeg");
    expect(runImageType("a.jpeg")).toBe("image/jpeg");
    expect(runImageType("a.gif")).toBe("image/gif");
    expect(runImageType("a.webp")).toBe("image/webp");
    expect(runImageType("a.avif")).toBe("image/avif");
    expect(runImageType("logo.svg")).toBe("image/svg+xml");
    expect(runImageType("C:\\work\\shot.png")).toBe("image/png");
  });

  it("is null for anything else: text, no extension, a hidden file, a folder, a type browsers do not draw", () => {
    for (const p of ["src/a.ts", "README", ".png", "shots/.png", "shots.png/", "photo.heic", "scan.tiff", "", "png"])
      expect(runImageType(p), p).toBeNull();
  });

  it("serves only image types, and caps the size", () => {
    expect(Object.values(RUN_IMAGE_TYPES).every((t) => t.startsWith("image/"))).toBe(true);
    expect(MAX_RUN_IMAGE_BYTES).toBe(20 * 1024 * 1024);
  });
});
