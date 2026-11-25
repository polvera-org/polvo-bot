// The npm-package recipe kind (ACP design 6.1): an ACP adapter published on npm, installed with
// `npm ci --ignore-scripts` from a committed manifest and lockfile. npm checks every tarball
// against the lockfile's `integrity`; no install script ever runs. The pin is plain data (a
// plugin's `pin.ts`), so a Sandcrab template can bake the same two files.
//
// Layout: `<root>/<id>/<version>/node_modules/<package>/<entry>`, with the installer's atomic
// `current` link as for every recipe. The installer's `openUp` then leaves nothing writable by a
// run user (the design's `chmod -R go-w`).
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { clip, isRecord } from "@polvo/base";
import { execCapture } from "@polvo/kernel/harness";

import { InstallFailure } from "./fetch.js";
import type { HarnessRecipe, RecipeStep } from "./installer.js";

export const NPM_REGISTRY = "https://registry.npmjs.org/";

export interface NpmPin {
  /** Recipe id and folder under the install root: "codex", "claude-acp". */
  id: string;
  /** The plugin that owns it when different from `id` ("claude"). */
  plugin?: string;
  name: string;
  /** "@agentclientprotocol/codex-acp". */
  package: string;
  /** Exact. */
  version: string;
  /** "dist/index.js", relative to the package. */
  entry: string;
  sizeMb: number;
  /**
   * Also `--omit=optional`: the lockfile's optional packages are not installed (Claude's adapter
   * skips its bundled CLI, about 380 MB, when polvo names its own). Absent: installed.
   */
  omitOptional?: boolean;
  /** package.json and package-lock.json of a project with this one dependency, committed. */
  manifest: string;
  lockfile: string;
}

const NOTHING_CHANGED = "Nothing was changed.";
const NETWORK =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b/;

/** The `version` in `<dir>/node_modules/<package>/package.json`; null when it cannot be read. */
async function installedVersion(dir: string, pkg: string): Promise<string | null> {
  try {
    const m: unknown = JSON.parse(
      await readFile(path.join(dir, "node_modules", pkg, "package.json"), "utf8"),
    );
    return isRecord(m) && typeof m.version === "string" ? m.version : null;
  } catch {
    // ignore: a missing or broken package.json is "not installed"; the caller says so
    return null;
  }
}

/** Turns a failed `npm ci` into what the owner reads. */
function npmFailure(name: string, r: { error: string | null; stderr: string }): Error {
  if (r.error === "ENOENT")
    return new InstallFailure(
      "other",
      `npm is not installed on this server, so ${name} cannot be installed. ${NOTHING_CHANGED}`,
    );
  if (/\bEINTEGRITY\b/.test(r.stderr))
    return new InstallFailure(
      "integrity",
      `A ${name} download does not match the checksum in its pinned lockfile. ${NOTHING_CHANGED} Try again.`,
    );
  // The installer's "disk full" message, with the size the recipe needs.
  if (/\b(ENOSPC|EDQUOT)\b/.test(r.stderr))
    return Object.assign(new Error("npm ci: no space left"), { code: "ENOSPC" });
  if (NETWORK.test(r.stderr))
    return new InstallFailure(
      "network",
      `Could not reach the npm registry to download ${name}. ${NOTHING_CHANGED} Try again.`,
    );
  const last = r.stderr.trim().split("\n").pop() ?? "";
  return new InstallFailure(
    "other",
    `npm could not install ${name} (${clip(last || (r.error ?? "unknown error"), 160)}). ${NOTHING_CHANGED}`,
  );
}

/**
 * An npm package pinned by version and lockfile. `registry` and `npm` are for tests (a fake `npm`
 * executable) and a mirror; production uses the public registry and the image's `npm`.
 */
export function npmRecipe(
  pin: NpmPin,
  o: { registry?: string; npm?: string } = {},
): HarnessRecipe {
  const v = pin.version;
  const bin = path.join("node_modules", pin.package, pin.entry);
  return {
    id: pin.id,
    ...(pin.plugin ? { plugin: pin.plugin } : {}),
    name: pin.name,
    version: v,
    bin,
    sizeMb: pin.sizeMb,
    // Never run: `verify` replaces the `--version` check (an adapter documents no `--version`).
    versionMatches: (out) => out.trim() === v,
    async verify(dir) {
      if ((await installedVersion(dir, pin.package)) !== v) return false;
      // ignore: no entry file means the check fails
      return stat(path.join(dir, bin)).then((st) => st.isFile(), () => false);
    },
    async fetch(dir: string, step: RecipeStep) {
      await writeFile(path.join(dir, "package.json"), pin.manifest, { mode: 0o644 });
      await writeFile(path.join(dir, "package-lock.json"), pin.lockfile, { mode: 0o644 });
      step.phase("download");
      const r = await execCapture(
        o.npm ?? "npm",
        [
          "ci",
          "--ignore-scripts",
          "--omit=dev",
          ...(pin.omitOptional ? ["--omit=optional"] : []),
          "--no-audit",
          "--no-fund",
          "--registry",
          o.registry ?? NPM_REGISTRY,
        ],
        {
          env: {
            PATH: "/usr/local/bin:/usr/bin:/bin",
            HOME: step.work,
            npm_config_cache: path.join(step.work, "cache"),
          },
          cwd: dir,
          timeoutMs: 600_000,
        },
      );
      if (!r.ok) throw npmFailure(pin.name, r);
      step.phase("verify");
      const got = await installedVersion(dir, pin.package);
      if (got !== v)
        throw new InstallFailure(
          "integrity",
          `npm installed ${pin.package} ${got ?? "(nothing)"}, not the pinned ${v}. ${NOTHING_CHANGED}`,
        );
    },
  };
}
