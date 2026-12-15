// `lookupStaticFile` on its own, with no guard in front: the app's guard refuses non-normal paths
// before a route runs, so these cases prove the module stops them by itself too (#621).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { contentTypeOf, lookupStaticFile, segmentsOf } from "../src/http/static-folder.js";
import type { StaticFileLookup } from "../src/http/static-folder.js";

const SECRET = "outside-the-folder-secret";

let base: string;
let site: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-static-lookup-")));
  site = path.join(base, "site");
  mkdirSync(path.join(site, "css"), { recursive: true });
  mkdirSync(path.join(site, "docs"));
  mkdirSync(path.join(site, "empty"));
  mkdirSync(path.join(base, "outside"));
  writeFileSync(path.join(base, "secret.txt"), SECRET);
  writeFileSync(path.join(base, "outside", "index.html"), SECRET);
  writeFileSync(path.join(site, "index.html"), "home");
  writeFileSync(path.join(site, "css", "site.css"), "css");
  writeFileSync(path.join(site, "docs", "index.html"), "docs");
  writeFileSync(path.join(site, ".env"), SECRET);
  symlinkSync(path.join(base, "secret.txt"), path.join(site, "out-link.txt"));
  symlinkSync("../secret.txt", path.join(site, "rel-link.txt"));
  symlinkSync(path.join(base, "outside"), path.join(site, "out-dir"));
  symlinkSync(path.join(base, "outside", "index.html"), path.join(site, "empty", "index.html"));
  symlinkSync("loop-b", path.join(site, "loop-a"));
  symlinkSync("loop-a", path.join(site, "loop-b"));
  symlinkSync(path.join(site, "css", "site.css"), path.join(site, "in-link.css"));
});
afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

/** What a lookup answers, closing a handle it opened. */
async function look(rest: string, root = site): Promise<{ kind: StaticFileLookup["kind"]; text?: string }> {
  const r = await lookupStaticFile(root, rest);
  if (r.kind !== "file") return { kind: r.kind };
  try {
    return { kind: "file", text: (await r.handle.readFile()).toString("utf8") };
  } finally {
    await r.handle.close();
  }
}

describe("lookupStaticFile", () => {
  it("finds files, folder index pages, and links that stay inside", async () => {
    expect(await look("")).toEqual({ kind: "file", text: "home" });
    expect(await look("index.html")).toEqual({ kind: "file", text: "home" });
    expect(await look("css/site.css")).toEqual({ kind: "file", text: "css" });
    expect(await look("docs/")).toEqual({ kind: "file", text: "docs" });
    expect(await look("in-link.css")).toEqual({ kind: "file", text: "css" });
    expect(await look("%69ndex.html")).toEqual({ kind: "file", text: "home" });
  });

  it("asks for the slash on a folder named without it", async () => {
    expect(await look("docs")).toEqual({ kind: "slash" });
  });

  it("refuses every way out of the folder, and hidden files", async () => {
    for (const rest of [
      "..",
      "../secret.txt",
      "css/../../secret.txt",
      "%2e%2e/secret.txt",
      "%2E%2E/secret.txt",
      "%2e%2e%2fsecret.txt",
      "css/..%2f..%2fsecret.txt",
      "..%5csecret.txt",
      "%5c..%5csecret.txt",
      "./index.html",
      "%2e/index.html",
      "/index.html",
      "css//site.css",
      "index.html%00.css",
      "index.html\0.css",
      "%00",
      "%",
      "%E0%A4%A",
      ".env",
      "%2eenv",
      "out-link.txt",
      "rel-link.txt",
      "out-dir/index.html",
      "out-dir/",
      "empty/",
      "loop-a",
      encodeURIComponent(path.join(base, "secret.txt")),
      "nope.html",
      "css/site.css/",
      "css/site.css/x",
    ])
      expect({ rest, ...(await look(rest)) }).toEqual({ rest, kind: "missing" });
  });

  it("serves nothing from a root that is relative, missing, or a link out of itself", async () => {
    expect(await look("index.html", "site")).toEqual({ kind: "missing" });
    expect(await look("index.html", path.join(base, "nope"))).toEqual({ kind: "missing" });
    expect(await look("index.html", path.join(site, "css", "site.css"))).toEqual({ kind: "missing" });
  });

  it("splits before decoding, so an encoded slash never becomes a step", () => {
    expect(segmentsOf("a/b/")).toEqual(["a", "b", ""]);
    expect(segmentsOf("a%20b")).toEqual(["a b"]);
    expect(segmentsOf("a%2fb")).toBeNull();
    expect(segmentsOf("%252e%252e")).toEqual(["%2e%2e"]);
  });

  it("names types by extension, case-insensitively, octet-stream otherwise", () => {
    expect(contentTypeOf("a/INDEX.HTML")).toBe("text/html; charset=utf-8");
    expect(contentTypeOf("x.svg")).toBe("image/svg+xml");
    expect(contentTypeOf("x.exe")).toBe("application/octet-stream");
    expect(contentTypeOf("Makefile")).toBe("application/octet-stream");
  });
});
