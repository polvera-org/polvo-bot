// The install recipe against a tarball made here in the release's own layout, through a stand-in
// for the engine's step (the engine's installer itself is tested in @polvo/engine). No network.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { execCapture } from "@polvo/kernel/harness";

import {
  CRABAGENT_CLI_PIN,
  CRABAGENT_DOWNLOADS,
  crabagentRecipe,
  crabagentUrl,
  type CrabagentPin,
} from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "polvo-crab-recipe-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const MB = 1024 * 1024;

class Failure extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
  }
}
const failure = (kind: "integrity", message: string) => new Failure(kind, message);

type Arch = "arm64" | "x64";
const TRIPLE: Record<Arch, string> = {
  x64: "x86_64-unknown-linux-musl",
  arm64: "aarch64-unknown-linux-musl",
};

/** A tarball laid out as Sandcrab's release: `crab-<v>-<triple>/{crab,sandcrab-agent -> crab,LICENSE}`. */
async function tarball(
  arch: Arch,
  folder = `crab-0.5.1-${TRIPLE[arch]}`,
): Promise<{ file: string; binary: string }> {
  const src = mkdtempSync(join(root, "src-"));
  mkdirSync(join(src, folder));
  const binary = `#!/bin/sh\necho crab 0.5.1 ${arch}\n`;
  writeFileSync(join(src, folder, "crab"), binary, { mode: 0o600 });
  symlinkSync("crab", join(src, folder, "sandcrab-agent"));
  writeFileSync(join(src, folder, "LICENSE"), "license\n");
  const file = join(src, "crab.tar.gz");
  const r = await execCapture("tar", ["-czf", file, "-C", src, folder], {
    env: { PATH: "/usr/bin:/bin" },
  });
  expect(r.ok).toBe(true);
  return { file, binary };
}

function step(tgz: string, arch: Arch, calls: { url: string; maxBytes: number }[]) {
  const work = mkdtempSync(join(root, "work-"));
  return {
    arch,
    work,
    phase: () => undefined,
    download: (url: string, file: string, maxBytes: number) => {
      calls.push({ url, maxBytes });
      copyFileSync(tgz, file);
      const bytes = readFileSync(file);
      return Promise.resolve({ sha256: sha(bytes), bytes: bytes.length });
    },
  };
}

/** The pin with this tarball's digests for `arch`, and digests nothing matches for the other. */
function pinFor(arch: Arch, file: string, binary: string): CrabagentPin {
  const other: Arch = arch === "x64" ? "arm64" : "x64";
  return {
    ...CRABAGENT_CLI_PIN,
    sha256: { [arch]: sha(readFileSync(file)), [other]: "0".repeat(64) } as CrabagentPin["sha256"],
    binarySha256: { [arch]: sha(binary), [other]: "0".repeat(64) } as CrabagentPin["binarySha256"],
  };
}

describe("crabagent pin", () => {
  it("is Sandcrab v0.5.1's static musl build, with a distinct digest per archive and per binary", () => {
    expect(CRABAGENT_CLI_PIN.version).toBe("0.5.1");
    const all = [
      CRABAGENT_CLI_PIN.sha256.x64,
      CRABAGENT_CLI_PIN.sha256.arm64,
      CRABAGENT_CLI_PIN.binarySha256.x64,
      CRABAGENT_CLI_PIN.binarySha256.arm64,
    ];
    for (const d of all) expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(all).size).toBe(4);
  });
});

describe("crabagentRecipe", () => {
  it("builds the release download URLs for x64 and arm64", () => {
    expect(CRABAGENT_DOWNLOADS).toBe("https://github.com/polvera-org/sandcrab/releases/download");
    expect(crabagentUrl(CRABAGENT_CLI_PIN, "x64")).toBe(
      "https://github.com/polvera-org/sandcrab/releases/download/v0.5.1/crab-0.5.1-x86_64-unknown-linux-musl.tar.gz",
    );
    expect(crabagentUrl(CRABAGENT_CLI_PIN, "arm64")).toBe(
      "https://github.com/polvera-org/sandcrab/releases/download/v0.5.1/crab-0.5.1-aarch64-unknown-linux-musl.tar.gz",
    );
    expect(crabagentUrl(CRABAGENT_CLI_PIN, "x64", "https://example.invalid/rel//")).toBe(
      "https://example.invalid/rel/v0.5.1/crab-0.5.1-x86_64-unknown-linux-musl.tar.gz",
    );
  });

  it("is the engine's recipe shape for plugin crabagent; the binary is `crab`, --version prints `crab <version>`", () => {
    const r = crabagentRecipe(CRABAGENT_CLI_PIN, { failure });
    expect(r).toMatchObject({
      id: "crabagent",
      plugin: "crabagent",
      name: "crabagent",
      version: "0.5.1",
      bin: "crab",
      sizeMb: 40,
    });
    expect(r.versionMatches("crab 0.5.1\n")).toBe(true);
    expect(r.versionMatches("crab 0.4.2\n")).toBe(false);
    expect(r.versionMatches("crabagent 0.5.1\n")).toBe(false);
    expect(r.versionMatches("sandcrab-agent 0.5.1\n")).toBe(false);
    expect(r.versionMatches("0.5.1\n")).toBe(false);
    expect(r.versionMatches("crab 0.5.1-dev\n")).toBe(false);
  });

  for (const arch of ["x64", "arm64"] as const) {
    it(`installs the checked ${arch} binary as crab, 0755, and nothing else (no sandcrab-agent link)`, async () => {
      const { file, binary } = await tarball(arch);
      const dir = mkdtempSync(join(root, "pkg-"));
      const calls: { url: string; maxBytes: number }[] = [];
      await crabagentRecipe(pinFor(arch, file, binary), {
        failure,
        base: "https://example.invalid/rel/",
      }).fetch(dir, step(file, arch, calls));
      expect(calls).toEqual([
        {
          url: `https://example.invalid/rel/v0.5.1/crab-0.5.1-${TRIPLE[arch]}.tar.gz`,
          maxBytes: 50 * MB,
        },
      ]);
      expect(readdirSync(dir)).toEqual(["crab"]);
      expect(readFileSync(join(dir, "crab"), "utf8")).toBe(binary);
      expect(statSync(join(dir, "crab")).mode & 0o777).toBe(0o755);
    });
  }

  it("refuses an archive that is not the pinned one, before unpacking it", async () => {
    const { file, binary } = await tarball("x64");
    const pin = pinFor("x64", file, binary);
    const wrongTar: CrabagentPin = { ...pin, sha256: { ...pin.sha256, x64: "1".repeat(64) } };
    const dir = mkdtempSync(join(root, "pkg-"));
    const s = step(file, "x64", []);
    await expect(crabagentRecipe(wrongTar, { failure }).fetch(dir, s)).rejects.toMatchObject({
      kind: "integrity",
      message: expect.stringContaining("does not match the checksum pinned for 0.5.1"),
    });
    expect(readdirSync(dir)).toEqual([]);
    expect(readdirSync(s.work)).toEqual(["crab.tar.gz"]);
  });

  it("refuses a binary that is not the pinned one, and does not put it in place", async () => {
    const { file, binary } = await tarball("x64");
    const pin = pinFor("x64", file, binary);
    const wrongBin: CrabagentPin = {
      ...pin,
      binarySha256: { ...pin.binarySha256, x64: "1".repeat(64) },
    };
    const dir = mkdtempSync(join(root, "pkg-"));
    await expect(
      crabagentRecipe(wrongBin, { failure }).fetch(dir, step(file, "x64", [])),
    ).rejects.toMatchObject({
      kind: "integrity",
      message: expect.stringContaining("does not match the checksum pinned for 0.5.1"),
    });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("uses the pinned arch's folder: a pinned archive without it fails and installs nothing", async () => {
    // The archive's digest is pinned, so only a wrong pin could get here; tar names what is missing.
    const { file, binary } = await tarball("x64", "crab-0.5.1-aarch64-unknown-linux-musl");
    const dir = mkdtempSync(join(root, "pkg-"));
    await expect(
      crabagentRecipe(pinFor("x64", file, binary), { failure }).fetch(dir, step(file, "x64", [])),
    ).rejects.toThrow(/tar: .*crab-0\.5\.1-x86_64-unknown-linux-musl\/crab/);
    expect(readdirSync(dir)).toEqual([]);
  });
});
