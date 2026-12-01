import { link, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import {
  DeployRejected,
  deployLimits,
  readDirectory,
  readTar,
  tarHeader,
  validateEntries,
  writeTar,
  type DeployIssue,
  type TreeEntry,
} from "../src/index.js";
import { checkoutWithSite, chunks, INDEX_HTML, PNG, removeDir, siteFiles, tempDir, toEntries, writeTree } from "./helpers.js";

const limits = deployLimits();
const sink = () => {
  const written: string[] = [];
  return {
    written,
    fn: (path: string, data: Buffer) => {
      written.push(path);
      return Promise.resolve({ sha256: path, size: data.length });
    },
  };
};

async function issuesOf(source: AsyncIterable<TreeEntry>, l = limits): Promise<DeployIssue[]> {
  const s = sink();
  try {
    await validateEntries(source, s.fn, { limits: l });
  } catch (err) {
    if (err instanceof DeployRejected) {
      return err.issues as DeployIssue[];
    }
    throw err;
  }
  throw new Error("expected the deploy to be rejected");
}

const fromTar = (buf: Buffer, l = limits) => readTar(chunks(buf), l);
const reasons = (issues: DeployIssue[]) => issues.map((i) => i.reason);

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeDir(d);
});

describe("tar archives", () => {
  it("accepts a valid site, plain and gzipped, with the same checksum", async () => {
    const tar = writeTar([{ path: "assets", dir: true }, ...toEntries(siteFiles())]);
    const a = await validateEntries(fromTar(tar), sink().fn, { limits });
    const b = await validateEntries(fromTar(gzipSync(tar)), sink().fn, { limits });
    expect(a.fileCount).toBe(5);
    expect(a.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(b.checksum).toBe(a.checksum);
    expect(a.warnings).toEqual([]);
  });

  it("refuses path traversal and absolute paths outright", async () => {
    for (const path of ["../evil.html", "site/../../evil.html", "/etc/passwd", "a/./b.html", "C:/x.html"]) {
      const tar = Buffer.concat([tarHeader({ path, size: 0 }), Buffer.alloc(1024)]);
      const r = reasons(await issuesOf(fromTar(tar)));
      expect(r.some((x) => ["path_traversal", "absolute_path", "path_invalid"].includes(x)), `${path}: ${r.join()}`).toBe(true);
    }
  });

  it("refuses symlinks, hard links, devices and FIFOs", async () => {
    const cases: [string, string][] = [
      ["2", "symlink"],
      ["1", "hardlink"],
      ["3", "special_file"],
      ["4", "special_file"],
      ["6", "special_file"],
      ["7", "unsupported_entry"],
    ];
    for (const [type, reason] of cases) {
      const tar = Buffer.concat([tarHeader({ path: "index.html", type, linkName: "/etc/passwd" }), Buffer.alloc(1024)]);
      expect(reasons(await issuesOf(fromTar(tar)))).toContain(reason);
    }
  });

  it("refuses a file larger than the cap from its header, before reading the body", async () => {
    const small = deployLimits({ maxFileBytes: 1000 });
    // The header claims 1 GB; there is no body. The reader must stop at the header.
    const tar = Buffer.concat([tarHeader({ path: "index.html", size: 1024 * 1024 * 1024 }), Buffer.alloc(512)]);
    expect(reasons(await issuesOf(fromTar(tar, small), small))).toEqual(["file_too_large"]);
  });

  it("stops a gzip bomb at the unpacked cap", async () => {
    const l = deployLimits({ maxFileBytes: 64 * 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxUnpackedBytes: 4 * 1024 * 1024 });
    const huge = Buffer.alloc(64 * 1024 * 1024 - 1024);
    const bomb = gzipSync(writeTar([{ path: "index.html", data: huge }]));
    expect(bomb.length).toBeLessThan(200 * 1024);
    expect(reasons(await issuesOf(fromTar(bomb, l), l))).toEqual(["archive_too_large"]);
  });

  it("caps the number of entries and files (zip-bomb-like counts)", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.txt`, data: Buffer.from("x") }));
    const l = deployLimits({ maxEntries: 50 });
    expect(reasons(await issuesOf(fromTar(writeTar(many), l), l))).toEqual(["too_many_entries"]);
    const f = deployLimits({ maxFiles: 10 });
    expect(reasons(await issuesOf(fromTar(writeTar(many), f), f))).toEqual(["too_many_files"]);
    const dirsOnly = Array.from({ length: 60 }, (_, i) => ({ path: `d${i}/`, dir: true as const }));
    expect(reasons(await issuesOf(fromTar(writeTar(dirsOnly), l), l))).toEqual(["too_many_entries"]);
  });

  it("caps the total size and the compressed upload", async () => {
    const l = deployLimits({ maxTotalBytes: 3000 });
    const files = Array.from({ length: 4 }, (_, i) => ({ path: `f${i}.txt`, data: Buffer.alloc(1000, 97) }));
    expect(reasons(await issuesOf(fromTar(writeTar(files), l), l))).toEqual(["deploy_too_large"]);
    const w = deployLimits({ maxArchiveBytes: 2048 });
    expect(reasons(await issuesOf(fromTar(writeTar(files), w), w))).toEqual(["archive_too_large"]);
  });

  it("refuses truncated and malformed archives", async () => {
    const tar = writeTar(toEntries(siteFiles()));
    expect(reasons(await issuesOf(fromTar(tar.subarray(0, tar.length - 1100))))).toContain("tar_truncated");
    const bad = Buffer.from(tar);
    bad[150] = 0x31; // checksum digit
    expect(reasons(await issuesOf(fromTar(bad)))).toContain("tar_malformed");
    expect(reasons(await issuesOf(fromTar(Buffer.from("not a tar at all"))))).toContain("tar_truncated");
  });

  it("refuses duplicates and case collisions", async () => {
    const tar = writeTar([
      { path: "index.html", data: Buffer.from(INDEX_HTML) },
      { path: "INDEX.html", data: Buffer.from(INDEX_HTML) },
    ]);
    expect(reasons(await issuesOf(fromTar(tar)))).toEqual(["duplicate_path"]);
  });
});

describe("content rules", () => {
  async function single(path: string, data: string | Buffer): Promise<string[]> {
    const tar = writeTar([{ path: "index.html", data: Buffer.from(INDEX_HTML) }, { path, data: typeof data === "string" ? Buffer.from(data) : data }]);
    return reasons(await issuesOf(fromTar(tar)));
  }

  it("refuses unknown types, executables, fake images and bad text", async () => {
    expect(await single("run.sh", "echo hi")).toEqual(["file_type"]);
    expect(await single("x.exe", "MZ")).toEqual(["file_type"]);
    expect(await single("a.js", "#!/bin/sh\nrm -rf /")).toEqual(["executable"]);
    expect(await single("a.png", "<svg/>")).toEqual(["content_mismatch"]);
    expect(await single("a.png", Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), PNG]))).toEqual(["executable"]);
    expect(await single("a.txt", Buffer.from([0xff, 0xfe, 0x00]))).toEqual(["not_utf8"]);
    expect(await single("a.json", "{nope")).toEqual(["invalid_json"]);
    expect(await single(".env", "A=1")).toEqual(["dotfile"]);
    expect(await single(".hidden/a.txt", "x")).toEqual(["dotfile"]);
    expect(await single("_polvo/a.txt", "x")).toEqual(["reserved_path"]);
  });

  it("refuses dangerous markup in HTML and SVG", async () => {
    const page = (body: string) => INDEX_HTML.replace("<main>", `<main>${body}`);
    expect(await single("a.html", page(`<iframe src="https://x"></iframe>`))).toEqual(["embedded_frame"]);
    expect(await single("a.html", page(`<div onclick="steal()">x</div>`))).toEqual(["event_handler"]);
    expect(await single("a.html", page(`<a href="jav&#x09;ascript:alert(1)">x</a>`))).toEqual(["script_url"]);
    expect(await single("a.html", page(`<a href=" JaVaScRiPt:alert(1)">x</a>`))).toEqual(["script_url"]);
    expect(await single("a.html", page(`<input type="password">`))).toEqual(["password_input"]);
    expect(await single("a.html", page(`<input autocomplete="cc-number">`))).toEqual(["card_autocomplete"]);
    expect(await single("a.html", page(`<meta http-equiv="refresh" content="0;url=https://evil">`))).toEqual(["meta_refresh"]);
    expect(await single("a.html", page(`<base href="https://evil/">`))).toEqual(["base_element"]);
    // Inside a script or a comment it is not markup.
    const quiet = writeTar([{ path: "index.html", data: Buffer.from(page(`<script>const s = "<iframe onclick=x>";</script><!-- <iframe> -->`)) }]);
    await expect(validateEntries(fromTar(quiet), sink().fn, { limits })).resolves.toMatchObject({ fileCount: 1 });
    expect(await single("a.svg", `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)).toEqual(["svg_script"]);
    expect(await single("a.svg", `<svg xmlns="http://www.w3.org/2000/svg"><a href="https://evil">x</a></svg>`)).toEqual(["svg_external_href"]);
    expect(await single("a.svg", `<!DOCTYPE svg [<!ENTITY x "y">]><svg/>`)).toEqual(["markup_doctype"]);
    expect(await single("a.svg", `<svg xmlns="http://www.w3.org/2000/svg" onload="x()"/>`)).toEqual(["event_handler"]);
  }, 30_000);

  it("refuses secrets", async () => {
    expect(await single("a.js", `const k = "ghp_${"a".repeat(36)}";`)).toEqual(["secret"]);
    expect(await single("a.txt", "-----BEGIN PRIVATE KEY-----\nabc")).toEqual(["secret"]);
    expect(await single("a.txt", "-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc")).toEqual(["secret"]);
    expect(await single("a.txt", "-----BEGIN ED25519 PRIVATE KEY-----\nabc")).toEqual(["secret"]);
    const s = sink();
    const tar = writeTar([{ path: "index.html", data: Buffer.from(INDEX_HTML.replace("Hello", "token-12345678")) }]);
    await expect(validateEntries(fromTar(tar), s.fn, { limits, containsSecret: (t) => t.includes("token-12345678") })).rejects.toThrow(DeployRejected);
  });

  it("needs index.html and collects several problems at once", async () => {
    expect(reasons(await issuesOf(fromTar(writeTar([{ path: "a.css", data: Buffer.from("x") }]))))).toEqual(["index_missing"]);
    const tar = writeTar([
      { path: "index.html", data: Buffer.from(INDEX_HTML) },
      { path: "a.sh", data: Buffer.from("x") },
      { path: "b.exe", data: Buffer.from("x") },
    ]);
    const s = sink();
    const issues = await issuesOf(fromTar(tar));
    expect(issues).toHaveLength(2);
    expect(s.written).toEqual([]);
  });

  it("reports static accessibility warnings without refusing", async () => {
    const tar = writeTar([{ path: "index.html", data: Buffer.from(`<!doctype html><html><head></head><body><img src="a.png"></body></html>`) }]);
    const r = await validateEntries(fromTar(tar), sink().fn, { limits });
    expect(r.warnings.map((w) => w.rule).sort()).toEqual(["document-title", "html-lang", "image-alt", "meta-viewport"]);
  });
});

describe("checkout directories", () => {
  it("reads a build output and refuses links inside it", async () => {
    const dir = await checkoutWithSite();
    dirs.push(dir);
    const ok = await validateEntries(readDirectory(dir, ".polvo/out/site", limits), sink().fn, { limits });
    expect(ok.fileCount).toBe(5);

    const secret = join(dir, "secret.txt");
    await writeFile(secret, "outside the site");
    await symlink(secret, join(dir, ".polvo/out/site/leak.txt"));
    expect(reasons(await issuesOf(readDirectory(dir, ".polvo/out/site", limits)))).toEqual(["symlink"]);
  });

  it("refuses a link anywhere on the way to the output", async () => {
    const dir = await tempDir();
    const elsewhere = await tempDir();
    dirs.push(dir, elsewhere);
    await writeTree(join(elsewhere, "site"), siteFiles());
    await mkdir(join(dir, ".polvo/out"), { recursive: true });
    await symlink(join(elsewhere, "site"), join(dir, ".polvo/out/site"));
    expect(reasons(await issuesOf(readDirectory(dir, ".polvo/out/site", limits)))).toEqual(["symlink"]);
    await symlink(elsewhere, join(dir, "linked"));
    expect(reasons(await issuesOf(readDirectory(dir, "linked/site", limits)))).toEqual(["symlink"]);
  });

  it("refuses hard links, a missing output and paths out of the checkout", async () => {
    const dir = await checkoutWithSite();
    dirs.push(dir);
    await writeFile(join(dir, "secret.txt"), "outside");
    await link(join(dir, "secret.txt"), join(dir, ".polvo/out/site/copy.txt"));
    expect(reasons(await issuesOf(readDirectory(dir, ".polvo/out/site", limits)))).toEqual(["hardlink"]);
    expect(reasons(await issuesOf(readDirectory(dir, "nope", limits)))).toEqual(["source_missing"]);
    expect(reasons(await issuesOf(readDirectory(dir, "../x", limits)))).toEqual(["path_invalid"]);
    expect(reasons(await issuesOf(readDirectory(dir, "/etc", limits)))).toEqual(["path_invalid"]);
  });
});
