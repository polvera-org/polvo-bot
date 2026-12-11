// Computer runs over ACP (agent's computer design 2, 3.3, 12 G4): what the Claude `cli` transport
// guarantees for one, checked here for every profile. A computer run gets the engine's env as it
// is (PATH with the agent's shims first, the space's HOME with its tool homes, git and broker
// variables), and starts no program from anywhere a run can write. A profile that cannot keep that
// (`AcpProfile.computer` absent) refuses the run before anything is spawned. Pure: paths and
// strings only, nothing read from the disk.
import { isAbsolute, relative, resolve } from "node:path";

import { isAuxiliaryPurpose, type RunRequest } from "@polvo/kernel";

import { AcpError } from "./errors.js";
import type { AcpProfile } from "./profile.js";

/** Where the image installs harness artifacts (deploy/workspace/README.md, "Harness CLIs"). */
export const HARNESS_ROOT = "/opt/polvo-harness";

/** A computer run: the engine's gate set `computer.box`. Never an untrusted or summary run. */
export function acpComputerRun(req: Pick<RunRequest, "computer" | "profile" | "purpose">): boolean {
  return req.computer?.box === true && req.profile !== "untrusted" && !isAuxiliaryPurpose(req.purpose);
}

/** Why a profile without `computer` does not take a computer run. Never retried. */
export const noComputer = (name: string): string =>
  `${name} cannot take a computer run yet: polvo has not checked that it keeps the computer's environment (HOME, PATH and the broker's variables) for the commands it runs, so this run was not started.`;

/** `path` is `dir` or inside it, both resolved (`..` folded). */
const inside = (dir: string, path: string): boolean => {
  const rel = relative(resolve(dir), resolve(path));
  return !rel.startsWith("..") && !isAbsolute(rel);
};

/** Every folder of the run a run user can write in, or make writable. */
function writable(req: RunRequest): string[] {
  return [
    req.workdir,
    req.home,
    req.runDir,
    ...(req.extraDirs ?? []),
    ...(req.memoryDir ? [req.memoryDir] : []),
    ...(req.knowledgeDir ? [req.knowledgeDir] : []),
    ...(req.stateDir ? [req.stateDir] : []),
    ...(req.env.TMPDIR ? [req.env.TMPDIR] : []),
  ];
}

export interface ComputerLaunch {
  req: RunRequest;
  /** Who launches (named in a refusal) and its host tools; a harness outside the ACP base too. */
  profile: Pick<AcpProfile, "name" | "computer">;
  bins: Record<string, string>;
  argv: string[];
  env: Record<string, string>;
  /** `HARNESS_ROOT` unless a test says otherwise. */
  root: string;
}

/**
 * Throws `AcpError` unless the launch keeps a computer run's guarantees, as the `cli` transport
 * does (`computerBin`, its PATH rule):
 * - every pinned artifact resolves under the harness root, except the profile's `hostBins` (node
 *   from the build path), which must lie outside every folder the run can write;
 * - the program started is an absolute path outside those folders;
 * - every variable of the engine's env reaches the agent unchanged: PATH (the agent's shims
 *   first, no build path put in front), HOME, git, proxy and broker variables.
 */
export function checkComputerLaunch(c: ComputerLaunch): void {
  const { req, profile } = c;
  const hostBins = new Set(profile.computer?.hostBins ?? []);
  const folders = writable(req);
  const runWritable = (p: string) => folders.some((d) => inside(d, p));
  for (const [id, path] of Object.entries(c.bins)) {
    const ok = hostBins.has(id)
      ? isAbsolute(path) && !runWritable(path)
      : isAbsolute(path) && resolve(path) !== resolve(c.root) && inside(c.root, path);
    if (!ok)
      throw new AcpError(
        "bad_path",
        `${profile.name}: a computer run starts the pinned ${id} from ${hostBins.has(id) ? "outside the run's folders" : c.root} only, not "${path}".`,
      );
  }
  const program = c.argv[0] ?? "";
  if (!isAbsolute(program) || runWritable(program))
    throw new AcpError("bad_path", `${profile.name}: a computer run starts "${program}", which is not a program polvo installed.`);
  const changed = Object.keys(req.env).filter((k) => c.env[k] !== req.env[k]);
  if (changed.length > 0)
    throw new AcpError(
      "refused_run",
      `${profile.name}: a computer run must get the engine's environment unchanged, and ${changed.join(", ")} would differ, so it was not started.`,
    );
}
