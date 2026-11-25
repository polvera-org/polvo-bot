// The install recipe against a tarball made here, through a stand-in for the engine's step (the
// engine's installer itself is tested in @polvo/engine). No network.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { execCapture } from "@polvo/kernel/harness";

import { ANTIGRAVITY_CLI_PIN, antigravityRecipe, antigravityUrl, type AntigravityPin } from "../src/index.js";

const root = mkdtempSync(join(tmpdir(), "polvo-agy-recipe-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

class Failure extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
  }
}
const failure = (kind: "integrity", message: string) => new Failure(kind, message);

async function tarball(): Promise<{ file: string; binary: string }> {
  const src = join(root, "src");
  mkdirSync(src, { recursive: true });
  const binary = "#!/bin/sh\necho 1.5.17\n";
  writeFileSync(join(src, "antigravity"), binary);
  const file = join(root, "cli.tar.gz");
  const r = await execCapture("tar", ["-czf", file, "-C", src, "antigravity"], { env: { PATH: "/usr/bin:/bin" } });
  expect(r.ok).toBe(true);
  return { file, binary };
}

function step(tgz: string, urls: string[]) {
  const work = mkdtempSync(join(root, "work-"));
  return {
    arch: "x64" as const,
    work,
    phase: () => undefined,
    download: (url: string, file: string) => {
      urls.push(url);
      copyFileSync(tgz, file);
      const bytes = readFileSync(file);
      return Promise.resolve({ sha256: sha(bytes), bytes: bytes.length });
    },
  };
}

describe("antigravityRecipe", () => {
  it("builds the download URLs the manifest named for 1.5.17", () => {
    expect(antigravityUrl(ANTIGRAVITY_CLI_PIN, "x64")).toBe(
      "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.17-4823843970351104/linux-x64/cli_linux_x64.tar.gz",
    );
    expect(antigravityUrl(ANTIGRAVITY_CLI_PIN, "arm64")).toBe(
      "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.17-4823843970351104/linux-arm/cli_linux_arm64.tar.gz",
    );
  });

  it("is the engine's recipe shape for plugin antigravity, binary agy, version from --version", () => {
    const r = antigravityRecipe(ANTIGRAVITY_CLI_PIN, { failure });
    expect(r).toMatchObject({ id: "antigravity", plugin: "antigravity", bin: "agy", version: "1.5.17" });
    expect(r.versionMatches("1.5.17\n")).toBe(true);
    expect(r.versionMatches("1.5.18\n")).toBe(false);
  });

  it("installs the checked binary as agy, 0755", async () => {
    const { file, binary } = await tarball();
    const pin: AntigravityPin = {
      ...ANTIGRAVITY_CLI_PIN,
      sha256: { x64: sha(readFileSync(file)), arm64: "0".repeat(64) },
      binarySha256: { x64: sha(binary), arm64: "0".repeat(64) },
    };
    const dir = mkdtempSync(join(root, "pkg-"));
    const urls: string[] = [];
    await antigravityRecipe(pin, { failure, base: "https://example.invalid/agy/" }).fetch(dir, step(file, urls));
    expect(urls).toEqual([`https://example.invalid/agy/1.5.17-4823843970351104/linux-x64/cli_linux_x64.tar.gz`]);
    expect(readFileSync(join(dir, "agy"), "utf8")).toBe(binary);
    expect(statSync(join(dir, "agy")).mode & 0o777).toBe(0o755);
  });

  it("refuses a tarball that is not the pinned one, and a binary that is not", async () => {
    const { file, binary } = await tarball();
    const wrongTar: AntigravityPin = { ...ANTIGRAVITY_CLI_PIN, binarySha256: { x64: sha(binary), arm64: "" } };
    await expect(antigravityRecipe(wrongTar, { failure }).fetch(mkdtempSync(join(root, "pkg-")), step(file, []))).rejects.toMatchObject({
      kind: "integrity",
      message: expect.stringContaining("does not match the checksum pinned for 1.5.17"),
    });
    const wrongBin: AntigravityPin = { ...ANTIGRAVITY_CLI_PIN, sha256: { x64: sha(readFileSync(file)), arm64: "" } };
    const dir = mkdtempSync(join(root, "pkg-"));
    await expect(antigravityRecipe(wrongBin, { failure }).fetch(dir, step(file, []))).rejects.toMatchObject({ kind: "integrity" });
    expect(() => statSync(join(dir, "agy"))).toThrow();
  });
});
