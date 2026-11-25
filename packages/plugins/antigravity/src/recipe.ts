// How the workspace container installs the pinned `agy` (design §6.2): a recipe in the shape of
// the engine's `HarnessRecipe`, like `cursorRecipe`. A plugin never imports the engine, so the
// shape is declared here (structurally the same) and the engine's `InstallFailure` comes in as
// `o.failure`; `apps/api` passes `(kind, message) => new InstallFailure(kind, message)`.
//
// The tarball's SHA-256 is checked against the pin, then the one binary inside against its own,
// and only then is it put in place as `agy`, 0755. The installer then opens the tree up (0755,
// owned by polvo): a run user can run it, never replace it, so agy's in-place updater cannot
// either, even if `AGY_CLI_DISABLE_AUTO_UPDATE` stopped working.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { execCapture } from "@polvo/kernel/harness";

import type { AntigravityPin } from "./pin.js";

export const ANTIGRAVITY_DOWNLOADS = "https://storage.googleapis.com/antigravity-public/antigravity-cli";

type Arch = "arm64" | "x64";

/** The engine's `RecipeStep`, as far as this recipe uses it. */
export interface AntigravityRecipeStep {
  arch: Arch;
  work: string;
  phase(p: "download" | "verify" | "unpack" | "switch"): void;
  download(url: string, file: string, maxBytes: number): Promise<{ sha256: string; bytes: number }>;
}

/** The engine's `HarnessRecipe`, as this recipe fills it. */
export interface AntigravityRecipe {
  id: string;
  plugin: string;
  name: string;
  version: string;
  bin: string;
  sizeMb: number;
  fetch(dir: string, step: AntigravityRecipeStep): Promise<void>;
  versionMatches(stdout: string): boolean;
}

/** The engine's `InstallFailure` for a check that failed: what the owner reads. */
export type InstallFailureOf = (kind: "integrity", message: string) => Error;

const MB = 1024 * 1024;
const NOTHING_CHANGED = "Nothing was changed.";
/** The file in the tarball, and the name it is installed under (agy's own installer's). */
const TAR_ENTRY = "antigravity";
export const ANTIGRAVITY_BIN = "agy";

/** `<base>/<version>-<build>/linux-x64/cli_linux_x64.tar.gz`; arm64 is `linux-arm/…arm64`. */
export function antigravityUrl(pin: AntigravityPin, arch: Arch, base = ANTIGRAVITY_DOWNLOADS): string {
  const folder = arch === "x64" ? "linux-x64" : "linux-arm";
  return `${base.replace(/\/+$/, "")}/${pin.version}-${pin.build}/${folder}/cli_linux_${arch}.tar.gz`;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** The Antigravity CLI, verified against the SHA-256 values pinned for its build and platform. */
export function antigravityRecipe(
  pin: AntigravityPin,
  o: { failure: InstallFailureOf; base?: string },
): AntigravityRecipe {
  const v = pin.version;
  const mismatch = () =>
    o.failure("integrity", `The Antigravity CLI download does not match the checksum pinned for ${v}. ${NOTHING_CHANGED} Try again.`);
  return {
    id: "antigravity",
    plugin: "antigravity",
    name: "Antigravity CLI",
    version: v,
    bin: ANTIGRAVITY_BIN,
    // A ~280 MB binary, plus its tarball while it is unpacked.
    sizeMb: 450,
    // `agy --version` prints the bare version (1.5.17, checked 2026-11-25).
    versionMatches: (out) => out.trim() === v,
    async fetch(dir, step) {
      const tgz = path.join(step.work, "cli.tar.gz");
      step.phase("download");
      const got = await step.download(antigravityUrl(pin, step.arch, o.base), tgz, 200 * MB);
      step.phase("verify");
      if (got.sha256 !== pin.sha256[step.arch]) throw mismatch();
      step.phase("unpack");
      const out = path.join(step.work, "unpacked");
      await mkdir(out, { mode: 0o700 });
      const r = await execCapture(
        "tar",
        ["--no-same-owner", "--no-same-permissions", "-xzf", tgz, "-C", out, TAR_ENTRY],
        { env: { PATH: "/usr/bin:/bin" }, timeoutMs: 300_000 },
      );
      if (!r.ok)
        throw Object.assign(new Error(`tar: ${r.error ?? ""} ${r.stderr}`.trim()), {
          code: /No space/i.test(r.stderr) ? "ENOSPC" : undefined,
        });
      const unpacked = path.join(out, TAR_ENTRY);
      step.phase("verify");
      if ((await sha256File(unpacked)) !== pin.binarySha256[step.arch]) throw mismatch();
      const bin = path.join(dir, ANTIGRAVITY_BIN);
      await rename(unpacked, bin);
      // Runnable only once it is checked.
      await chmod(bin, 0o755);
    },
  };
}
