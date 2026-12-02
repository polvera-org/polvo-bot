// Build path: what a run's PATH starts with (node, pnpm/npm, git, and the site-kit's `polvo-site`).
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ApiConfig } from "../config.js";

const which = (bin: string, searchPath: string | undefined): string | null => {
  for (const dir of (searchPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const realDir = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    // ignore: a path that cannot be resolved is used as given
    return p;
  }
};

/**
 * The directories of node, pnpm/npm and git, plus what `polvo-site` needs: a `polvo-site`
 * executable (a small wrapper under the data directory), the site-kit package, `@polvo/ui` (with
 * `@polvo/character`, which it imports) and pnpm's package store. The Claude plugin puts these
 * first on every run's PATH and makes them readable inside its sandbox, so an agent can build a
 * page with nothing installed in its folder.
 *
 * `sandcrab` (POLVO_ISOLATION=sandcrab): a run executes in a sandbox of the image's `base` stage,
 * where the app tree and the data folder's `tools/` do not exist. `polvo-site` is then the
 * wrapper of the kit exported to the harness root (`exportSiteKit`), mounted read-only into every
 * sandbox at the same path; its folder holds the kit too, so nothing else is added. Null: no
 * export (the start reports why), so no `polvo-site`. node, pnpm/npm and git stay as found here:
 * `base` installs them, and this image is built on it, so their folders are the same there.
 */
export function harnessBuildPath(
  config: Pick<ApiConfig, "harness" | "hostEnv">,
  dataDir: string,
  sandcrab?: { siteKitBin: string | null },
): string[] {
  const base = config.harness.buildPath ?? [
    path.dirname(process.execPath),
    ...["pnpm", "npm", "git"].flatMap((b) => {
      const found = which(b, config.hostEnv.path ?? undefined);
      return found ? [path.dirname(found)] : [];
    }),
  ];
  if (sandcrab) return [...new Set([...(sandcrab.siteKitBin ? [sandcrab.siteKitBin] : []), ...base])];
  const kit = siteKitPaths(dataDir);
  return [...new Set([...(kit ? [kit.wrapperBin] : []), ...base, ...(kit ? kit.readable : [])])];
}

/**
 * `polvo-site` by name (the package ships `polvo-site.mjs`): a small wrapper under the data
 * directory, in the directory returned. Each run has its own OS user in the workspace container,
 * outside the service's group; the service's umask, or a file an older build left, would shut
 * those users out, so the modes are set on every start. The wrapper holds two paths and no secret.
 */
export function siteKitWrapper(dataDir: string, cli: string): string {
  const wrapperBin = path.join(dataDir, "tools", "polvo-site", "bin");
  mkdirSync(wrapperBin, { recursive: true });
  const file = path.join(wrapperBin, "polvo-site");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`, { mode: 0o755 });
  for (const p of [path.join(dataDir, "tools"), path.dirname(wrapperBin), wrapperBin, file]) chmodSync(p, 0o755);
  return wrapperBin;
}

function siteKitPaths(dataDir: string): { wrapperBin: string; readable: string[] } | null {
  let entry: string;
  try {
    entry = fileURLToPath(import.meta.resolve("@polvo/site-kit"));
  } catch {
    // ignore: site-kit is not installed, so there is no polvo-site to offer
    return null;
  }
  const root = realDir(path.resolve(path.dirname(entry), ".."));
  const cli = path.join(root, "bin", "polvo-site.mjs");
  if (!existsSync(cli)) return null;
  const wrapperBin = siteKitWrapper(dataDir, cli);
  const readable = [path.join(root, "bin")];
  const ui = path.join(root, "node_modules", "@polvo", "ui");
  if (existsSync(ui)) {
    const uiDir = realDir(ui);
    readable.push(uiDir);
    // @polvo/ui draws its characters with @polvo/character, another workspace package.
    const character = path.join(uiDir, "node_modules", "@polvo", "character");
    if (existsSync(character)) readable.push(realDir(character));
  }
  const vite = path.join(root, "node_modules", "vite");
  if (existsSync(vite)) {
    const real = realDir(vite);
    const at = real.lastIndexOf(`${path.sep}.pnpm${path.sep}`);
    if (at > 0) readable.push(real.slice(0, at + "/.pnpm".length));
  }
  return { wrapperBin, readable };
}
