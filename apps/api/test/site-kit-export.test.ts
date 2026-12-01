// The page toolchain under POLVO_ISOLATION=sandcrab (issue #84): the image's self-contained
// site-kit copied to the harness root, which every sandbox mounts read-only, with a `polvo-site`
// wrapper beside it. Over temporary folders; the real export is made by deploy/workspace/Dockerfile.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { exportSiteKit, siteKitForSandcrab } from "../src/compose/site-kit-export.js";

// Every file the export reads, in order; the `failAt`-th (1-based, 0 for none) sends a chunk, then
// fails with `error`. Through node:fs, so a read error partway through the copy pool can be made
// even as root, where a chmod 000 source still reads.
const reads = vi.hoisted(() => ({
  failAt: 0,
  paths: [] as string[],
  error: Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }),
}));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const { Readable } = await import("node:stream");
  type ReadStream = ReturnType<typeof real.createReadStream>;
  return {
    ...real,
    createReadStream: (...args: Parameters<typeof real.createReadStream>): ReadStream => {
      reads.paths.push(String(args[0]));
      if (reads.paths.length !== reads.failAt) return real.createReadStream(...args);
      let sent = false;
      const failing = new Readable({
        read() {
          if (sent) this.destroy(reads.error);
          else {
            sent = true;
            this.push(Buffer.from("partial"));
          }
        },
      });
      return failing as unknown as ReadStream;
    },
  };
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  reads.failAt = 0;
  reads.paths.splice(0);
});
const temp = (prefix: string) => {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const mode = (p: string) => lstatSync(p).mode & 0o777;

/** An image's export as the Dockerfile leaves it: `build-id` and `kit/`, shut to the group only. */
function imageExport(id = "0123456789abcdef"): string {
  const source = temp("polvo-kit-src-");
  const kit = path.join(source, "kit");
  mkdirSync(path.join(kit, "bin"), { recursive: true });
  mkdirSync(path.join(kit, "dist"), { recursive: true });
  mkdirSync(path.join(kit, "node_modules", ".pnpm", "vite@7", "node_modules", "vite"), { recursive: true });
  writeFileSync(path.join(kit, "package.json"), `{ "type": "module" }\n`);
  writeFileSync(path.join(kit, "bin", "polvo-site.mjs"), `import { usage } from "../dist/cli.js";\nconsole.log(usage, process.argv.slice(2).join(" "));\n`);
  writeFileSync(path.join(kit, "dist", "cli.js"), `export const usage = "polvo-site: usage";\n`);
  writeFileSync(path.join(kit, "node_modules", ".pnpm", "vite@7", "node_modules", "vite", "index.js"), "export {};\n");
  // pnpm's layout: a relative link inside the tree.
  symlinkSync(path.join(".pnpm", "vite@7", "node_modules", "vite"), path.join(kit, "node_modules", "vite"));
  writeFileSync(path.join(source, "build-id"), `${id}\n`);
  // As a tight umask could leave it: nothing for others.
  chmodSync(path.join(kit, "dist", "cli.js"), 0o660);
  chmodSync(path.join(kit, "dist"), 0o770);
  return source;
}

describe("exportSiteKit", () => {
  it("copies the kit under <harness root>/polvo-site/<build id>/ with a polvo-site wrapper that runs it", async () => {
    const source = imageExport();
    const harnessRoot = temp("polvo-harness-");
    const out = await exportSiteKit({ source, harnessRoot });

    const dir = path.join(harnessRoot, "polvo-site", "0123456789abcdef");
    expect(out).toEqual({ dir, bin: path.join(dir, "bin"), buildId: "0123456789abcdef", copied: true, leftovers: [] });
    expect(readdirSync(path.join(harnessRoot, "polvo-site"))).toEqual(["0123456789abcdef"]);
    expect(readFileSync(path.join(dir, "bin", "polvo-site"), "utf8")).toBe(
      `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, "kit", "bin", "polvo-site.mjs")}" "$@"\n`,
    );
    expect(execFileSync(path.join(dir, "bin", "polvo-site"), ["--help"], { encoding: "utf8" }).trim()).toBe("polvo-site: usage --help");
    // The pnpm link is copied as the same relative link, so it resolves inside the copy.
    expect(readlinkSync(path.join(dir, "kit", "node_modules", "vite"))).toBe(path.join(".pnpm", "vite@7", "node_modules", "vite"));
    expect(existsSync(path.join(dir, "kit", "node_modules", "vite", "index.js"))).toBe(true);
  });

  it("leaves every file readable by a user outside polvo's group and writable by polvo only", async () => {
    const harnessRoot = temp("polvo-harness-");
    const { dir } = await exportSiteKit({ source: imageExport(), harnessRoot });
    expect(mode(path.join(harnessRoot, "polvo-site"))).toBe(0o755);
    for (const p of [dir, path.join(dir, "bin"), path.join(dir, "kit"), path.join(dir, "kit", "dist")]) expect(mode(p)).toBe(0o755);
    expect(mode(path.join(dir, "kit", "dist", "cli.js"))).toBe(0o644);
    expect(mode(path.join(dir, "bin", "polvo-site"))).toBe(0o755);
  });

  it("keeps a build already there, and removes older builds and unfinished copies", async () => {
    const harnessRoot = temp("polvo-harness-");
    const source = imageExport();
    const first = await exportSiteKit({ source, harnessRoot });
    writeFileSync(path.join(first.dir, "kit", "marker"), "kept");
    mkdirSync(path.join(harnessRoot, "polvo-site", "fedcba9876543210", "kit"), { recursive: true });
    mkdirSync(path.join(harnessRoot, "polvo-site", ".tmp-0123456789abcdef-x"), { recursive: true });

    const again = await exportSiteKit({ source, harnessRoot });
    expect(again).toEqual({ ...first, copied: false });
    expect(readFileSync(path.join(first.dir, "kit", "marker"), "utf8")).toBe("kept");
    expect(readdirSync(path.join(harnessRoot, "polvo-site"))).toEqual(["0123456789abcdef"]);
  });

  it("an older entry it cannot remove is left and reported; the export still gives the current build", async () => {
    const harnessRoot = temp("polvo-harness-");
    const source = imageExport();
    const parent = path.join(harnessRoot, "polvo-site");
    mkdirSync(path.join(parent, "fedcba9876543210", "kit"), { recursive: true });
    mkdirSync(path.join(parent, ".tmp-0123456789abcdef-x"), { recursive: true });
    const stuck = path.join(parent, "fedcba9876543210");
    const remove = (p: string): Promise<void> => {
      if (p === stuck) return Promise.reject(Object.assign(new Error(`EACCES: permission denied, rmdir '${p}'`), { code: "EACCES" }));
      rmSync(p, { recursive: true, force: true });
      return Promise.resolve();
    };

    const out = await exportSiteKit({ source, harnessRoot, remove });
    const dir = path.join(parent, "0123456789abcdef");
    expect(out).toEqual({
      dir,
      bin: path.join(dir, "bin"),
      buildId: "0123456789abcdef",
      copied: true,
      leftovers: [{ name: "fedcba9876543210", reason: `EACCES: permission denied, rmdir '${stuck}'` }],
    });
    expect(readdirSync(parent).sort()).toEqual(["0123456789abcdef", "fedcba9876543210"]);
    expect(execFileSync(path.join(dir, "bin", "polvo-site"), ["--help"], { encoding: "utf8" }).trim()).toBe("polvo-site: usage --help");
  });

  it("rewrites a kept build's wrapper when it names another node", async () => {
    const harnessRoot = temp("polvo-harness-");
    const source = imageExport();
    const { dir } = await exportSiteKit({ source, harnessRoot, node: "/old/node" });
    expect(readFileSync(path.join(dir, "bin", "polvo-site"), "utf8")).toContain(`exec "/old/node"`);
    await exportSiteKit({ source, harnessRoot, node: "/usr/local/bin/node" });
    expect(readFileSync(path.join(dir, "bin", "polvo-site"), "utf8")).toContain(`exec "/usr/local/bin/node"`);
    expect(mode(path.join(dir, "bin", "polvo-site"))).toBe(0o755);
    expect(readdirSync(path.join(dir, "bin"))).toEqual(["polvo-site"]);
  });

  it("copies every file by content with its run bit, past the copy pool and the stream buffer", async () => {
    const source = imageExport();
    const kit = path.join(source, "kit");
    const big = randomBytes(3 * 1024 * 1024 + 7);
    writeFileSync(path.join(kit, "dist", "big.wasm"), big);
    mkdirSync(path.join(kit, "node_modules", ".bin"));
    writeFileSync(path.join(kit, "node_modules", ".bin", "vite"), "#!/bin/sh\necho vite\n");
    chmodSync(path.join(kit, "node_modules", ".bin", "vite"), 0o750);
    const many = path.join(kit, "node_modules", ".pnpm", "many");
    mkdirSync(many);
    for (let i = 0; i < 50; i++) writeFileSync(path.join(many, `f${i}.js`), `export default ${i};\n`);
    const { dir } = await exportSiteKit({ source, harnessRoot: temp("polvo-harness-") });

    const copy = path.join(dir, "kit");
    expect(readFileSync(path.join(copy, "dist", "big.wasm")).equals(big)).toBe(true);
    for (let i = 0; i < 50; i++) expect(readFileSync(path.join(copy, "node_modules", ".pnpm", "many", `f${i}.js`), "utf8")).toBe(`export default ${i};\n`);
    expect(mode(path.join(copy, "node_modules", ".bin", "vite"))).toBe(0o755);
    expect(execFileSync(path.join(copy, "node_modules", ".bin", "vite"), { encoding: "utf8" })).toBe("vite\n");
    expect(mode(path.join(copy, "dist", "big.wasm"))).toBe(0o644);
    expect(mode(path.join(copy, "package.json"))).toBe(0o644);
  });

  it("a read that fails partway through the copy pool stops every copy and leaves nothing half-made", async () => {
    const source = imageExport();
    const many = path.join(source, "kit", "node_modules", ".pnpm", "many");
    mkdirSync(many);
    for (let i = 0; i < 50; i++) writeFileSync(path.join(many, `f${i}.js`), `export default ${i};\n`);
    // imageExport's 4 files and these 50; the read that fails is taken after the first 16 started.
    const files = 54;
    reads.failAt = 20;
    const harnessRoot = temp("polvo-harness-");

    await expect(exportSiteKit({ source, harnessRoot })).rejects.toBe(reads.error);
    // Neither the temporary folder nor the build folder is left.
    expect(readdirSync(path.join(harnessRoot, "polvo-site"))).toEqual([]);
    // The workers stopped taking files at the failure: the rest were never opened.
    expect(reads.paths.length).toBeGreaterThanOrEqual(20);
    expect(reads.paths.length).toBeLessThan(files);
  });

  it("makes each link again with its own target, without following it", async () => {
    const source = imageExport();
    const kit = path.join(source, "kit");
    symlinkSync(path.join("..", "dist", "cli.js"), path.join(kit, "bin", "cli.js"));
    // A link inside the kit to nothing: copied as it is, not resolved.
    symlinkSync("not-built-yet.js", path.join(kit, "dist", "pending.js"));
    const { dir } = await exportSiteKit({ source, harnessRoot: temp("polvo-harness-") });

    const copy = path.join(dir, "kit");
    expect(lstatSync(path.join(copy, "bin", "cli.js")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(copy, "bin", "cli.js"))).toBe(path.join("..", "dist", "cli.js"));
    expect(lstatSync(path.join(copy, "node_modules", "vite")).isSymbolicLink()).toBe(true);
    expect(lstatSync(path.join(copy, "dist", "pending.js")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(copy, "dist", "pending.js"))).toBe("not-built-yet.js");
    // It resolves inside the copy: a change to the source does not show through it.
    writeFileSync(path.join(kit, "dist", "cli.js"), "changed\n");
    expect(readFileSync(path.join(copy, "bin", "cli.js"), "utf8")).toBe(`export const usage = "polvo-site: usage";\n`);
  });

  it("refuses a kit with something that is not a folder, a file or a link, and leaves nothing half-made", async () => {
    const source = imageExport();
    const fifo = path.join(source, "kit", "node_modules", ".pnpm", "pipe");
    execFileSync("mkfifo", [fifo]);
    const harnessRoot = temp("polvo-harness-");
    await expect(exportSiteKit({ source, harnessRoot })).rejects.toThrow(
      `${fifo} is not a folder, a file or a symbolic link; the kit cannot be copied`,
    );
    expect(readdirSync(path.join(harnessRoot, "polvo-site"))).toEqual([]);
  });

  it("refuses a kit with a link that leaves it, and leaves nothing half-made", async () => {
    for (const target of ["/opt/polvo/current/node_modules/react", path.join("..", "..", "elsewhere")]) {
      const source = imageExport();
      symlinkSync(target, path.join(source, "kit", "node_modules", "react"));
      const harnessRoot = temp("polvo-harness-");
      await expect(exportSiteKit({ source, harnessRoot })).rejects.toThrow(
        /node_modules\/react links to .* outside the exported kit/,
      );
      expect(readdirSync(path.join(harnessRoot, "polvo-site"))).toEqual([]);
    }
  });

  it("refuses the link back to the package's source that `pnpm deploy` leaves deep in .pnpm", async () => {
    const source = imageExport();
    const scope = path.join(source, "kit", "node_modules", ".pnpm", "node_modules", "@polvo");
    mkdirSync(scope, { recursive: true });
    symlinkSync(path.join("..", "..", "..", "..", "..", "..", "current", "packages", "site-kit"), path.join(scope, "site-kit"));
    const harnessRoot = temp("polvo-harness-");
    await expect(exportSiteKit({ source, harnessRoot })).rejects.toThrow(
      /node_modules\/\.pnpm\/node_modules\/@polvo\/site-kit links to .* outside the exported kit/,
    );
    expect(readdirSync(path.join(harnessRoot, "polvo-site"))).toEqual([]);
  });

  it("says what is missing when the image has no export, and touches nothing", async () => {
    const harnessRoot = temp("polvo-harness-");
    const nowhere = path.join(temp("polvo-kit-src-"), "missing");
    await expect(exportSiteKit({ source: nowhere, harnessRoot })).rejects.toThrow(
      `${path.join(nowhere, "build-id")} is missing: this image has no page toolchain to export`,
    );
    expect(readdirSync(harnessRoot)).toEqual([]);
  });

  it("refuses a build id that is not a plain hex name", async () => {
    const source = imageExport();
    writeFileSync(path.join(source, "build-id"), "../escape\n");
    await expect(exportSiteKit({ source, harnessRoot: temp("polvo-harness-") })).rejects.toThrow(/build-id holds "..\/escape"/);
  });
});

describe("siteKitForSandcrab", () => {
  it("keeps the wrapper on the build path when an older entry cannot be removed, and warns with it", async () => {
    const harnessRoot = temp("polvo-harness-");
    const parent = path.join(harnessRoot, "polvo-site");
    mkdirSync(path.join(parent, "fedcba9876543210"), { recursive: true });
    const log = { info: vi.fn(), warn: vi.fn() };
    const remove = () => Promise.reject(new Error("EIO: i/o error"));

    const r = await siteKitForSandcrab({ source: imageExport(), harnessRoot, remove, log });
    expect(r).toEqual({ siteKitBin: path.join(parent, "0123456789abcdef", "bin"), problem: null });
    expect(log.warn).toHaveBeenCalledWith(
      { parent, leftovers: [{ name: "fedcba9876543210", reason: "EIO: i/o error" }] },
      expect.stringContaining("could not be removed"),
    );
  });

  it("warns about nothing when the cleanup is clean", async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const r = await siteKitForSandcrab({ source: imageExport(), harnessRoot: temp("polvo-harness-"), log });
    expect(r.problem).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });
});
