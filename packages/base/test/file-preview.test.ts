import { describe, expect, it } from "vitest";

import {
  MAX_ATTACHMENT_BYTES,
  attachmentPreviewOf,
  detectMediaType,
  isHtmlPreviewPath,
  safeAttachmentName,
} from "../src/index.js";

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (s: string) => new TextEncoder().encode(s);

describe("detectMediaType", () => {
  it("decides by the bytes, then the name, never by a declared type", () => {
    const cases: [string, Uint8Array, string][] = [
      ["a.bin", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0), "image/png"],
      ["photo", bytes(0xff, 0xd8, 0xff, 0xe0, 0), "image/jpeg"],
      ["x.txt", text("GIF89a\0"), "image/gif"],
      ["x", text("RIFF\0\0\0\0WEBPVP8 "), "image/webp"],
      // A PDF by its magic, whatever its name says.
      ["report.txt", text("%PDF-1.7\n%\xe2\xe3"), "application/pdf"],
      ["report.pdf", text("not a pdf"), "text/plain"],
      // HTML only by the name, and only when it is text.
      ["page.html", text("<!doctype html><p>hi"), "text/html"],
      ["PAGE.HTM", text("<p>hi"), "text/html"],
      ["page.html", text("<p>\0</p>"), "application/octet-stream"],
      ["page.txt", text("<!doctype html>"), "text/plain"],
      ["notes.md", text("# Notes\n"), "text/plain"],
      ["empty", bytes(), "text/plain"],
      ["archive.zip", bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00), "application/octet-stream"],
    ];
    for (const [name, head, want] of cases) expect(detectMediaType(name, head), name).toBe(want);
  });

  it("looks for a NUL only in the first 8 KiB", () => {
    const head = new Uint8Array(8 * 1024 + 10).fill(0x61);
    head[8 * 1024 + 2] = 0;
    expect(detectMediaType("long.log", head)).toBe("text/plain");
    head[8 * 1024 - 1] = 0;
    expect(detectMediaType("long.log", head)).toBe("application/octet-stream");
  });

  it("never calls an SVG an image or a page", () => {
    expect(detectMediaType("logo.svg", text("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe(
      "text/plain",
    );
  });
});

describe("attachmentPreviewOf", () => {
  it("maps each decided type to how it is shown", () => {
    expect(attachmentPreviewOf("image/png")).toBe("image");
    expect(attachmentPreviewOf("image/jpeg")).toBe("image");
    expect(attachmentPreviewOf("image/gif")).toBe("image");
    expect(attachmentPreviewOf("image/webp")).toBe("image");
    expect(attachmentPreviewOf("image/svg+xml")).toBe("none");
    expect(attachmentPreviewOf("text/html")).toBe("html");
    expect(attachmentPreviewOf("application/pdf")).toBe("pdf");
    expect(attachmentPreviewOf("text/plain")).toBe("text");
    expect(attachmentPreviewOf("application/octet-stream")).toBe("none");
    expect(attachmentPreviewOf("")).toBe("none");
  });
});

describe("safeAttachmentName", () => {
  it("keeps a plain base name", () => {
    expect(safeAttachmentName("report final.pdf")).toBe("report final.pdf");
    expect(safeAttachmentName("Relatório – março.xlsx")).toBe("Relatório – março.xlsx");
  });

  it("drops folders, control characters, separators and leading dots", () => {
    expect(safeAttachmentName("../../etc/passwd")).toBe("passwd");
    expect(safeAttachmentName("C:\\Users\\me\\notes.txt")).toBe("notes.txt");
    expect(safeAttachmentName("a\u0000b\u001fc\u007f.txt")).toBe("abc.txt");
    expect(safeAttachmentName("..hidden")).toBe("hidden");
    expect(safeAttachmentName("  spaced.txt  ")).toBe("spaced.txt");
    expect(safeAttachmentName("bad\u202Eexe.txt")).toBe("badexe.txt");
  });

  it("answers file when nothing is left, and cuts at 200 characters", () => {
    expect(safeAttachmentName("")).toBe("file");
    expect(safeAttachmentName("...")).toBe("file");
    expect(safeAttachmentName("dir/")).toBe("file");
    const long = `${"a".repeat(300)}.txt`;
    expect(safeAttachmentName(long)).toHaveLength(200);
    // A surrogate pair is never split.
    expect(Array.from(safeAttachmentName("😀".repeat(250)))).toHaveLength(200);
  });
});

it("caps an attachment at 50,000,000 bytes", () => {
  expect(MAX_ATTACHMENT_BYTES).toBe(50_000_000);
});

describe("isHtmlPreviewPath", () => {
  it("is true for .html and .htm, any case, at any depth", () => {
    for (const p of ["index.html", "a/b/page.htm", "REPORT.HTML", "x/Y.HtM"]) expect(isHtmlPreviewPath(p)).toBe(true);
  });

  it("is false for anything else, SVG and a bare or dot name included", () => {
    for (const p of ["a.svg", "a.xhtml", "html", ".html", "dir.html/readme.md", "a.html.txt", "a.md", ""])
      expect(isHtmlPreviewPath(p)).toBe(false);
  });
});
