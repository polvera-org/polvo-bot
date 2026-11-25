// How each harness CLI is fetched and checked (spike S6, "Recipes"), as functions the installer
// runs into an empty folder on the install volume. The pins (version, key, hashes) come from each
// plugin's `pin.ts` through the API; the download hosts are fixed here, and only tests pass others.
//
// Claude Code: `manifest.json` and its detached signature, checked with `gpgv` against the pinned
// key (the image has gpgv, not gnupg), then the binary's SHA-256 and size against the manifest.
// Cursor: no signature exists, so the tarball's SHA-256 is checked against the pinned table.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { execCapture } from "@polvo/kernel/harness";

import { InstallFailure } from "./fetch.js";
import type { HarnessRecipe, RecipeStep } from "./installer.js";

export const CLAUDE_DOWNLOADS = "https://downloads.claude.ai/claude-code-releases";
export const CURSOR_DOWNLOADS = "https://downloads.cursor.com/lab";

export interface ClaudePin {
  version: string;
  fingerprint: string;
  /** The armoured public key (`-----BEGIN PGP PUBLIC KEY BLOCK-----`). */
  publicKey: string;
}

export interface CursorPin {
  build: string;
  sha256: { arm64: string; x64: string };
}

const MB = 1024 * 1024;

/**
 * The binary OpenPGP packets of an armoured block: what `gpg --dearmor` writes. gpgv 2.2 refuses
 * an armoured keyring (spike S6), and the image has no gpg to dearmour with.
 */
export function dearmor(armored: string): Buffer {
  const lines = armored.replace(/\r/g, "").split("\n");
  const begin = lines.findIndex((l) => /^-----BEGIN PGP [A-Z ]+-----$/.test(l.trim()));
  const end = lines.findIndex((l, i) => i > begin && /^-----END PGP [A-Z ]+-----$/.test(l.trim()));
  if (begin < 0 || end < 0) throw new Error("not an armoured OpenPGP block");
  let i = begin + 1;
  // Armour headers ("Comment: ...") end at the first blank line.
  while (i < end && lines[i]!.trim() !== "") i++;
  const body = lines
    .slice(i + 1, end)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("="));
  return Buffer.from(body.join(""), "base64");
}

/**
 * Checks a detached signature with `gpgv`: exit 0 and a VALIDSIG status line whose primary-key
 * fingerprint is the pinned one. The keyring and gpgv's home are throwaway files under `work`.
 */
export async function verifyDetached(o: {
  data: string;
  signature: string;
  publicKey: string;
  fingerprint: string;
  work: string;
  gpgv?: string;
}): Promise<boolean> {
  const home = path.join(o.work, "gnupg");
  await mkdir(home, { recursive: true, mode: 0o700 });
  const keyring = path.join(o.work, "keyring.gpg");
  await writeFile(keyring, dearmor(o.publicKey), { mode: 0o600 });
  const r = await execCapture(
    o.gpgv ?? "gpgv",
    ["--homedir", home, "--status-fd", "1", "--keyring", keyring, o.signature, o.data],
    {
      env: { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", LC_ALL: "C" },
      timeoutMs: 30_000,
    },
  );
  if (r.error === "ENOENT")
    throw new InstallFailure(
      "other",
      "gpgv is not installed on this server, so the download cannot be checked. Nothing was changed.",
    );
  const want = o.fingerprint.replace(/\s/g, "").toUpperCase();
  return (
    r.ok &&
    r.stdout
      .split("\n")
      .some(
        (l) =>
          l.startsWith("[GNUPG:] VALIDSIG ") && l.trim().split(/\s+/).pop()?.toUpperCase() === want,
      )
  );
}

const NOTHING_CHANGED = "Nothing was changed.";

/** Claude Code, verified against Anthropic's signed release manifest. */
export function claudeRecipe(
  pin: ClaudePin,
  o: { base?: string; gpgv?: string } = {},
): HarnessRecipe {
  const base = (o.base ?? CLAUDE_DOWNLOADS).replace(/\/+$/, "");
  const v = pin.version;
  return {
    id: "claude",
    name: "Claude Code",
    version: v,
    bin: "claude",
    sizeMb: 360,
    versionMatches: (out) => out.trim().split(/\s+/)[0] === v,
    async fetch(dir: string, step: RecipeStep) {
      const platform = `linux-${step.arch}`;
      const manifestFile = path.join(step.work, "manifest.json");
      const sigFile = path.join(step.work, "manifest.json.sig");
      step.phase("download");
      const manifestBytes = await step.bytes(`${base}/${v}/manifest.json`, MB);
      await writeFile(manifestFile, manifestBytes, { mode: 0o600 });
      await writeFile(sigFile, await step.bytes(`${base}/${v}/manifest.json.sig`, 64 * 1024), {
        mode: 0o600,
      });
      step.phase("verify");
      const signed = await verifyDetached({
        data: manifestFile,
        signature: sigFile,
        publicKey: pin.publicKey,
        fingerprint: pin.fingerprint,
        work: step.work,
        ...(o.gpgv ? { gpgv: o.gpgv } : {}),
      });
      if (!signed)
        throw new InstallFailure(
          "integrity",
          `The Claude Code ${v} release list is not signed by Anthropic's release key. ${NOTHING_CHANGED}`,
        );
      let entry: { checksum?: unknown; size?: unknown } | undefined;
      try {
        const m = JSON.parse(manifestBytes.toString("utf8")) as {
          version?: unknown;
          platforms?: Record<string, typeof entry>;
        };
        if (m.version !== v) throw new Error("version");
        entry = m.platforms?.[platform];
      } catch (err) {
        throw new InstallFailure(
          "integrity",
          `The Claude Code release list is not for version ${v}. ${NOTHING_CHANGED}`,
          { cause: err },
        );
      }
      if (!entry || typeof entry.checksum !== "string" || !/^[0-9a-f]{64}$/.test(entry.checksum))
        throw new InstallFailure(
          "integrity",
          `Claude Code ${v} has no build for ${platform}. ${NOTHING_CHANGED}`,
        );
      const size = typeof entry.size === "number" ? entry.size : null;
      step.phase("download");
      const got = await step.download(
        `${base}/${v}/${platform}/claude`,
        path.join(dir, "claude"),
        (size ?? 600 * MB) + 1,
      );
      step.phase("verify");
      if (got.sha256 !== entry.checksum || (size !== null && got.bytes !== size))
        throw new InstallFailure(
          "integrity",
          `The Claude Code download does not match its signed checksum. ${NOTHING_CHANGED} Try again.`,
        );
      // One file, downloaded 0600: made runnable only once it is checked.
      await chmod(path.join(dir, "claude"), 0o755);
    },
  };
}

/** The Cursor CLI, verified against the SHA-256 pinned for its build and platform. */
export function cursorRecipe(pin: CursorPin, o: { base?: string } = {}): HarnessRecipe {
  const base = (o.base ?? CURSOR_DOWNLOADS).replace(/\/+$/, "");
  const v = pin.build;
  return {
    id: "cursor",
    name: "Cursor CLI",
    version: v,
    bin: "cursor-agent",
    sizeMb: 720,
    versionMatches: (out) => out.trim() === v,
    async fetch(dir: string, step: RecipeStep) {
      const want = pin.sha256[step.arch];
      const tgz = path.join(step.work, "agent-cli-package.tar.gz");
      step.phase("download");
      const got = await step.download(
        `${base}/${v}/linux/${step.arch}/agent-cli-package.tar.gz`,
        tgz,
        400 * MB,
      );
      step.phase("verify");
      if (got.sha256 !== want)
        throw new InstallFailure(
          "integrity",
          `The Cursor CLI download does not match the checksum pinned for ${v}. ${NOTHING_CHANGED} Try again.`,
        );
      step.phase("unpack");
      const r = await execCapture(
        "tar",
        [
          "--no-same-owner",
          "--no-same-permissions",
          "--strip-components=1",
          "-xzf",
          tgz,
          "-C",
          dir,
        ],
        { env: { PATH: "/usr/bin:/bin" }, timeoutMs: 300_000 },
      );
      if (!r.ok)
        throw Object.assign(new Error(`tar: ${r.error ?? ""} ${r.stderr}`.trim()), {
          code: /No space/i.test(r.stderr) ? "ENOSPC" : undefined,
        });
    },
  };
}
