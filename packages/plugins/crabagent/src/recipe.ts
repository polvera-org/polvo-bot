// How the workspace container installs the pinned `crab` (#296, #766): a recipe in the shape of
// the engine's `HarnessRecipe`, like `antigravityRecipe`. A plugin never imports the engine, so the
// shape is declared here (structurally the same) and the engine's `InstallFailure` comes in as
// `o.failure`; `apps/api` passes `(kind, message) => new InstallFailure(kind, message)`.
//
// The archive's SHA-256 is checked against the pin, then the one binary taken out of it against
// its own, and only then is it put in place as `crab`, 0755. The installer then runs
// `crab --version` as its check user, network refused, before switching `current`.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { execCapture } from "@polvo/kernel/harness";

import type { CrabagentPin } from "./pin.js";

export const CRABAGENT_DOWNLOADS = "https://github.com/polvera-org/sandcrab/releases/download";

type Arch = "arm64" | "x64";

/** The engine's `RecipeStep`, as far as this recipe uses it. */
export interface CrabagentRecipeStep {
  arch: Arch;
  work: string;
  phase(p: "download" | "verify" | "unpack" | "switch"): void;
  download(url: string, file: string, maxBytes: number): Promise<{ sha256: string; bytes: number }>;
}

/** The engine's `HarnessRecipe`, as this recipe fills it. */
export interface CrabagentRecipe {
  id: string;
  plugin: string;
  name: string;
  version: string;
  bin: string;
  sizeMb: number;
  fetch(dir: string, step: CrabagentRecipeStep): Promise<void>;
  versionMatches(stdout: string): boolean;
}

/** The engine's `InstallFailure` for a check that failed: what the owner reads. */
export type InstallFailureOf = (kind: "integrity", message: string) => Error;

const MB = 1024 * 1024;
const NOTHING_CHANGED = "Nothing was changed.";
/** The binary in the archive and in the install folder (Sandcrab 0.5.0 renamed it from `crabagent`). */
const BIN = "crab";
/** Rust's target triple per platform: the archive's name and its one folder. */
const TRIPLE: Record<Arch, string> = {
  x64: "x86_64-unknown-linux-musl",
  arm64: "aarch64-unknown-linux-musl",
};

const folderOf = (pin: CrabagentPin, arch: Arch): string =>
  `crab-${pin.version}-${TRIPLE[arch]}`;

/** `<base>/v<version>/crab-<version>-<x86_64|aarch64>-unknown-linux-musl.tar.gz`. */
export function crabagentUrl(pin: CrabagentPin, arch: Arch, base = CRABAGENT_DOWNLOADS): string {
  return `${base.replace(/\/+$/, "")}/v${pin.version}/${folderOf(pin, arch)}.tar.gz`;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** crabagent, verified against the SHA-256 values pinned for its release and platform. */
export function crabagentRecipe(
  pin: CrabagentPin,
  o: { failure: InstallFailureOf; base?: string },
): CrabagentRecipe {
  const v = pin.version;
  const mismatch = () =>
    o.failure(
      "integrity",
      `The crabagent download does not match the checksum pinned for ${v}. ${NOTHING_CHANGED} Try again.`,
    );
  return {
    id: "crabagent",
    plugin: "crabagent",
    name: "crabagent",
    version: v,
    bin: BIN,
    // A ~12 MB static binary, plus its ~5 MB archive while it is unpacked.
    sizeMb: 40,
    // clap names the program by how it was started: run as `crab`, `--version` prints
    // `crab 0.5.1` (the v0.5.1 macOS build, run on 2026-12-17).
    versionMatches: (out) => out.trim() === `${BIN} ${v}`,
    async fetch(dir, step) {
      const tgz = path.join(step.work, `${BIN}.tar.gz`);
      step.phase("download");
      const got = await step.download(crabagentUrl(pin, step.arch, o.base), tgz, 50 * MB);
      step.phase("verify");
      if (got.sha256 !== pin.sha256[step.arch]) throw mismatch();
      step.phase("unpack");
      const out = path.join(step.work, "unpacked");
      await mkdir(out, { mode: 0o700 });
      const entry = `${folderOf(pin, step.arch)}/${BIN}`;
      const r = await execCapture(
        "tar",
        ["--no-same-owner", "--no-same-permissions", "-xzf", tgz, "-C", out, entry],
        { env: { PATH: "/usr/bin:/bin" }, timeoutMs: 300_000 },
      );
      if (!r.ok)
        throw Object.assign(new Error(`tar: ${r.error ?? ""} ${r.stderr}`.trim()), {
          code: /No space/i.test(r.stderr) ? "ENOSPC" : undefined,
        });
      const unpacked = path.join(out, entry);
      step.phase("verify");
      if ((await sha256File(unpacked)) !== pin.binarySha256[step.arch]) throw mismatch();
      const bin = path.join(dir, BIN);
      await rename(unpacked, bin);
      // Runnable only once it is checked.
      await chmod(bin, 0o755);
    },
  };
}
