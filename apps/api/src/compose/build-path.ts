// Build path: what a run's PATH starts with (node, pnpm/npm and git).
import { existsSync } from "node:fs";
import path from "node:path";

import type { ApiConfig } from "../config.js";

const which = (bin: string, searchPath: string | undefined): string | null => {
  for (const dir of (searchPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

/**
 * The directories of node, pnpm/npm and git (`POLVO_BUILD_PATH` when set). The harness plugins put
 * these first on every run's PATH and make them readable inside their sandbox. With
 * `POLVO_ISOLATION=sandcrab` a run executes in a sandbox of the image's `base` stage, which
 * installs the same tools at the same paths, since this image is built on it.
 */
export function harnessBuildPath(config: Pick<ApiConfig, "harness" | "hostEnv">): string[] {
  const dirs = config.harness.buildPath ?? [
    path.dirname(process.execPath),
    ...["pnpm", "npm", "git"].flatMap((b) => {
      const found = which(b, config.hostEnv.path ?? undefined);
      return found ? [path.dirname(found)] : [];
    }),
  ];
  return [...new Set(dirs)];
}
